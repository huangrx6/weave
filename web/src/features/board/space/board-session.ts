import { editsSince, inverseEdit, mergeBoard, newId } from './board-operations.ts';
import { materialKey, previewIssue } from './materials.ts';
import { sameVersion } from './source-index.ts';
import type {
  BoardClient, BoardDocument, BoardEvent, BoardPreview, BoardRequestEvent, BoardSnapshot, BoardScope, BoardCard,
  BoardExplanation, BoardTarget, ExplanationPayload, SourceRef, SourceStatus,
} from './board-contract.ts';

function message(error: unknown) {
  return error instanceof Error ? error.message : '无法同步画板，请重试';
}
export const inProgress = (card: BoardCard) => ['running', 'queued', 'stopping', 'unknown'].includes(card.source?.status ?? '');
export function canResume(card: BoardCard) {
  const { source } = card;
  const last = card.versions?.at(-1);
  return card.kind === 'answer' && !card.hidden && !card.invalidated && !card.needsReview && !!card.requestId &&
    source?.status === 'paused' && (!source.latestVersionId || source.latestVersionId === source.versionId) &&
    (!last || sameVersion(last, source));
}
type RequestAction = 'stop' | 'pause' | 'inspect';
type ReservationPlan = { input: BoardTarget & { resumeFrom: string }; previous: SourceRef; anchor?: SourceRef };
function ticketKey({ input, previous, anchor }: ReservationPlan, preview: BoardPreview) {
  return JSON.stringify([input, materialKey(previous), anchor && materialKey(anchor), preview.previewId]);
}
const eventKey = ({requestId, targetId, versionId}: BoardRequestEvent) => JSON.stringify([requestId, targetId, versionId]);

type SessionView = {
  doc: BoardDocument; sourceRevision: number; accessRevision: number; readOnly: boolean; error?: string; canUndo: boolean; submitting?: string;
  explanations: BoardExplanation[];
};

// The host supplies the store. There is no renderer persistence of source bodies, credentials,
// request handles or previews. Each workspace mount owns its queue and undo history.
export class BoardSession {
  readonly client: BoardClient;
  readonly scope: BoardScope;
  private saved: BoardSnapshot;
  private state: SessionView;
  private history: ReturnType<typeof inverseEdit>[] = [];
  private listeners = new Set<() => void>();
  private timer?: ReturnType<typeof setTimeout>;
  private queue: Promise<void> = Promise.resolve();
  private queuedRefresh?: Promise<void>;
  private events = new Map<string, BoardRequestEvent>();
  private cursors = new Map<string, number>();
  private inspecting?: string;
  private invalidated = false;
  private reservations = new Map<string, { revision: number; requestId: string; payload: string }>();
  private explanationTickets = new Map<string, BoardTarget & ExplanationPayload>();

  constructor(client: BoardClient, initial: BoardSnapshot) {
    this.client = client;
    this.saved = initial;
    const { roomId, boardId, sourceRevision, readOnly } = initial;
    this.scope = { roomId, boardId };
    this.state = { doc: initial, explanations: initial.explanations ?? [], sourceRevision, accessRevision: 0, readOnly: !!readOnly, canUndo: false };
  }
  snapshot = () => this.state;
  revision() { return this.saved.revision; }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private publish(patch: Partial<SessionView>) {
    this.state = { ...this.state, ...patch, canUndo: this.history.length > 0 };
    this.listeners.forEach(listener => listener());
  }
  private serial<T>(job: () => Promise<T>): Promise<T> {
    const result = this.queue.then(job);
    this.queue = result.then(() => {}, () => {});
    return result;
  }
  private receive(remote: BoardSnapshot, base: BoardDocument = this.saved) {
    if (remote.roomId !== this.scope.roomId || remote.boardId !== this.scope.boardId) throw Error('画板不属于当前工作空间');
    if (remote.revision < this.saved.revision || remote.sourceRevision < this.saved.sourceRevision) return;
    // submit/stop/inspect may include an event emitted before their own
    // acknowledgements. Don't query the provider twice for that observation.
    if (remote.request) {
      const key = eventKey(remote.request);
      const pending = this.events.get(key);
      if (pending && pending.seq <= remote.request.seq) this.events.delete(key);
      this.cursors.set(key, Math.max(this.cursors.get(key) ?? -1, remote.request.seq));
      const { request, ...snapshot } = remote;
      remote = snapshot;
    }
    const accessChanged = !!remote.reset || !!remote.changes?.some(c => ['access', 'invalidate'].includes(c.kind));
    if (accessChanged || remote.readOnly) this.explanationTickets.clear();
    if (accessChanged || remote.sourceRevision !== this.saved.sourceRevision || remote.readOnly) {
      this.reservations.clear();
      // Never restore a deleted excerpt by undoing an older material change.
      if (remote.readOnly || accessChanged
          || remote.cards.some(c => c.invalidated || c.needsReview ||
            [c.source, ...c.materials, ...c.attachments, ...(c.versions ?? [])].some(m => m?.status === 'unavailable'))) {
        this.history = [];
      }
    }
    const doc = mergeBoard(base, this.state.doc, remote);
    this.saved = remote;
    this.publish({ doc, explanations: remote.explanations ?? [], sourceRevision: remote.sourceRevision, readOnly: !!remote.readOnly, error: undefined,
      accessRevision: this.state.accessRevision + Number(accessChanged) });
  }
  change(doc: BoardDocument, undoable = false) {
    if (this.state.readOnly) return this.publish({ doc: { ...this.state.doc, view: doc.view } });
    if (undoable) {
      this.history.push(inverseEdit(this.state.doc, doc));
      if (this.history.length > 50) this.history.shift();
    }
    this.publish({ doc });
    clearTimeout(this.timer);
    this.timer = setTimeout(this.flush, 160);
  }
  undo() {
    const apply = this.history.pop();
    if (apply) this.change(apply(this.state.doc));
  }
  private async save() {
    clearTimeout(this.timer);
    for (let retries = 0; retries < 3; retries++) {
      const local = this.state.doc;
      const edit = editsSince(this.saved, local);
      if (!edit) return;
      try {
        this.receive(await this.client.edit(edit), local);
        return;
      } catch (error) {
        if ((error as {code?: string})?.code !== 'conflict') throw error;
        this.receive(await this.client.open({ roomId: this.scope.roomId }));
      }
    }
    throw Error('另一个窗口正在编辑，已保留本地修改，请重试保存');
  }
  flush = () => this.serial(() => this.save()).catch(e => this.publish({ error: message(e) }));
  private clearAccess(error: string) {
    clearTimeout(this.timer);
    this.history = [];
    this.reservations.clear();
    this.explanationTickets.clear();
    this.events.clear();
    this.cursors.clear();
    this.saved = { ...this.scope, revision: 0, sourceRevision: 0, cards: [], groups: [], links: [],
      view: { x: 0, y: 0, zoom: 1, selected: [], direction: 'down' }, readOnly: true };
    this.publish({ doc: this.saved, explanations: [], readOnly: true, sourceRevision: 0, accessRevision: this.state.accessRevision + 1, error });
  }
  refresh = (event?: BoardEvent): Promise<void> => {
    if (event) {
      if (event.roomId !== this.scope.roomId || event.boardId !== this.scope.boardId) return Promise.resolve();
      if ('requestId' in event) {
        const key = eventKey(event);
        if (!Number.isSafeInteger(event.seq) || event.seq <= (this.cursors.get(key) ?? -1)) return Promise.resolve();
        this.cursors.set(key, event.seq);
        // An inspection may publish a newer observation synchronously.
        // Allow that wakeup, but never recursively inspect its own event.
        if (this.inspecting !== event.requestId) this.events.set(key, event);
      } else if (event.kind === 'deleted') {
        return this.serial(async () => this.clearAccess('工作空间已删除'));
      } else if (event.kind === 'invalidate') {
        this.history = [];
        this.reservations.clear();
        this.explanationTickets.clear();
        this.invalidated = true;
        // A preview or a picked passage might have no card in either snapshot.
        this.publish({ accessRevision: this.state.accessRevision + 1, explanations: [] });
      }
    }
    if (this.queuedRefresh) return this.queuedRefresh;
    this.queuedRefresh = this.serial(async () => {
      // Coalesce only until the read starts. A notification that arrives
      // during the await must queue another read behind any pending save.
      this.queuedRefresh = undefined;
      const events = this.events;
      this.events = new Map();
      const invalidate = this.invalidated;
      this.invalidated = false;
      const { revision, sourceRevision } = this.saved;
      try {
        const update = await this.client.changes({ ...this.scope, revision, sourceRevision });
        if (update) this.receive(update);
        else if (invalidate) this.receive(await this.client.open({ roomId: this.scope.roomId }));
        else for (const event of events.values()) {
          const { targetId, requestId, versionId } = event;
          const card = this.saved.cards.find(c => c.id === targetId);
          const annotation = this.state.explanations.find(row => eventKey(row) === eventKey(event));
          if (!annotation && (!card || card.requestId !== requestId || card.source?.versionId !== versionId || !inProgress(card))) continue;
          this.inspecting = requestId;
          try {
            this.receive(await this.client.inspect({ ...this.scope, targetId, requestId }));
          } finally {
            this.inspecting = undefined;
          }
        }
      } catch (error) {
        const code = (error as { code?: string })?.code;
        if (invalidate || code === 'scope' || code === 'forbidden') this.clearAccess(message(error));
        else this.publish({ error: message(error) });
      }
    });
    return this.queuedRefresh;
  };
  connect() {
    const detach = this.client.subscribe?.(this.scope, this.refresh);
    const timer = setInterval(this.refresh, detach ? 15000 : 2000);
    window.addEventListener('pagehide', this.flush);
    this.refresh();
    return () => {
      window.removeEventListener('pagehide', this.flush);
      detach?.();
      clearInterval(timer);
      clearTimeout(this.timer);
      void this.flush();
    };
  }
  private explanation(requestId: string) {
    const row = this.state.explanations.find(item => item.requestId === requestId);
    if (!row || row.roomId !== this.scope.roomId || row.boardId !== this.scope.boardId ||
        row.source.roomId !== this.scope.roomId || row.anchor.roomId !== this.scope.roomId || row.source.versionId !== row.versionId ||
        row.state === 'unavailable' || this.state.readOnly) throw Error('讲解已不可用');
    return row;
  }
  private async act(targetId: string, requestId: string, status: SourceStatus, action: RequestAction) {
    const input = { ...this.scope, targetId, requestId };
    if (action !== 'inspect' && (this.state.readOnly || this.invalidated || !['running', 'queued'].includes(status))) return;
    const result = action === 'inspect' ? await this.client.inspect(input)
      : await this.client.stop({ ...input, ...(action === 'pause' && { pause: true }) });
    if (result.request && (result.request.requestId !== requestId || result.request.targetId !== targetId)) {
      throw Error('回执与当前请求不一致，请刷新画板');
    }
    this.receive(result);
  }
  async previewExplanation(payload: ExplanationPayload, retryTarget?: string) {
    const { accessRevision } = this.state;
    if (this.state.readOnly || [payload.anchor, ...payload.extras].some(ref => ref.roomId !== this.scope.roomId)) {
      throw Error('当前材料不可讲解');
    }
    // Retries of the same passage use one target and a fresh request/version.
    const previous = this.state.explanations.find(row => row.latest && row.targetId === retryTarget &&
      row.mode === payload.mode && materialKey(row.anchor) === materialKey(payload.anchor));
    if (retryTarget && !previous) throw Error('讲解已变化，请重新选择');
    const input = { ...this.scope, revision: this.revision(), targetId: previous?.targetId ?? newId(), ...payload };
    const preview = await this.client.preview(input);
    if (accessRevision !== this.state.accessRevision || this.state.readOnly) throw Error('材料权限已变化，请重新预览');
    if (preview.previewId && !preview.issue && !preview.items.some(item => item.issue)) {
      if (this.explanationTickets.size >= 64) this.explanationTickets.delete(this.explanationTickets.keys().next().value!);
      this.explanationTickets.set(preview.previewId, input);
    }
    return preview;
  }
  submitExplanation(previewId: string, payload: ExplanationPayload) {
    return this.serial(async () => {
      const input = this.explanationTickets.get(previewId);
      if (!input || this.state.readOnly || JSON.stringify(input) !== JSON.stringify({ ...input, ...payload })) {
        throw Error('讲解范围已变化，请重新预览');
      }
      this.explanationTickets.delete(previewId);
      return this.dispatch({ ...input, previewId, requestId: newId() }, input.anchor);
    });
  }
  private async dispatch(input: Parameters<BoardClient['submit']>[0], anchor?: SourceRef, previous?: SourceRef) {
    const { targetId, requestId, roomId, boardId } = input;
    const matches = (snapshot: BoardSnapshot) => {
      if (snapshot.roomId !== roomId || snapshot.boardId !== boardId) return false;
      const row = anchor ? snapshot.explanations?.find(row => row.requestId === requestId && row.targetId === targetId &&
        row.roomId === roomId && row.boardId === boardId && row.versionId === row.source.versionId &&
        materialKey(row.anchor) === materialKey(anchor))
        : snapshot.cards.find(card => card.id === targetId && card.requestId === requestId);
      if (!row) return false;
      const { source } = row;
      if (!source) return false;
      if (source.roomId !== roomId ||
          (previous && (previous.sourceId !== source.sourceId || previous.versionId === source.versionId))) return false;
      const receipt = snapshot.request;
      return !receipt || (receipt.roomId === roomId && receipt.boardId === boardId && receipt.targetId === targetId &&
        receipt.requestId === requestId && receipt.versionId === source.versionId);
    };
    let result: BoardSnapshot;
    try {
      result = await this.client.submit(input);
    } catch (error) {
      // A missing acknowledgement is not proof of rejection. Only inspect the same request.
      const existing = await this.client.inspect({ ...this.scope, targetId, requestId }).catch(() => null);
      if (!existing || !matches(existing)) throw error;
      result = existing;
    }
    if (!matches(result)) throw Error('结果待核对，请勿重复提交');
    this.receive(result);
    return requestId;
  }
  private resumePlan(requestId: string): ReservationPlan {
    if (this.state.readOnly || this.invalidated) throw Error('当前画板不可续写');
    const card = this.state.doc.cards.find(card => card.requestId === requestId && card.source?.kind !== 'explanation');
    const base = { ...this.scope, revision: this.revision(), resumeFrom: requestId };
    if (card) {
      if (!canResume(card) || card.source?.roomId !== this.scope.roomId) throw Error('只能继续最近暂停的版本');
      return { input: { ...base, targetId: card.id }, previous: card.source };
    }
    const row = this.explanation(requestId);
    if (row.state !== 'paused' || !row.latest) throw Error('只能继续最近暂停的讲解');
    return { input: { ...base, targetId: row.targetId }, previous: row.source, anchor: row.anchor };
  }
  previewResume(requestId: string) {
    const { accessRevision } = this.state;
    const checkAccess = () => {
      if (accessRevision !== this.state.accessRevision || this.state.readOnly || this.invalidated) {
        throw Error('材料权限已变化，请重新预览');
      }
    };
    return this.serial(async () => {
      await this.save();
      checkAccess();
      const plan = this.resumePlan(requestId);
      const { input } = plan;
      const preview = await this.client.preview(input);
      // An invalidation may arrive while preview() is awaiting its reply.
      // Never let a late response recreate the discarded submit ticket.
      checkAccess();
      if (preview.items.some(item => item.ref.roomId !== this.scope.roomId)) throw Error('材料来自其他工作空间');
      if (!preview.issue) {
        const owner = this.state.doc.cards.find(card => card.id === input.targetId);
        const matches = plan.anchor
          ? preview.items[0] && materialKey(preview.items[0].ref) === materialKey(plan.anchor)
          : owner && !previewIssue(owner, preview);
        if (!matches || typeof preview.resumeText !== 'string') throw Error('预览与当前请求不一致');
      }
      this.reservations.set(input.targetId, { revision: input.revision, requestId: newId(), payload: ticketKey(plan, preview) });
      return preview;
    });
  }
  async resume(pausedRequestId: string, preview: BoardPreview, confirmOverlap = false) {
    if (this.state.submitting) throw Error('正在提交，请稍候');
    const { targetId: id } = this.resumePlan(pausedRequestId).input;
    this.publish({ submitting: id });
    try {
      return await this.serial(async () => {
        const plan = this.resumePlan(pausedRequestId);
        const { input } = plan;
        const ticket = this.reservations.get(id);
        if (!ticket || !preview.previewId || ticket.revision !== input.revision || ticket.payload !== ticketKey(plan, preview) ||
            preview.issue || preview.items.some(item => item.issue)) throw Error('请求或材料有变化，请重新预览');
        if (preview.overlaps?.length && !confirmOverlap) throw Error('请确认重叠的材料');
        const requestId = ticket.requestId;
        this.reservations.delete(id);
        await this.dispatch({ ...input, requestId, confirmOverlap, previewId: preview.previewId }, plan.anchor, plan.previous);
        return requestId;
      });
    } finally {
      this.publish({ submitting: undefined });
    }
  }
  controlDiagram(requestId: string, action: RequestAction) {
    return this.serial(async () => {
      const row = this.explanation(requestId);
      if (row.mode !== 'iui' || !row.latest) throw Error('图解版本已变化');
      await this.act(row.targetId, requestId, row.state, action);
    });
  }
  request(card: BoardCard, action: RequestAction) {
    const { requestId, id: targetId } = card;
    return this.serial(async () => {
      const current = this.state.doc.cards.find(c => c.id === targetId && !c.hidden && !c.invalidated);
      if (!requestId || !card.source || current?.requestId !== requestId || current.source?.roomId !== this.scope.roomId ||
          !sameVersion(current.source, card.source)) throw Error('版本已变化，请重新选择');
      await this.act(targetId, requestId, current.source.status, action);
    });
  }
}
