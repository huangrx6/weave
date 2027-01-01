import { useCallback, useEffect, useRef, useState } from 'react';
import type { TeamGroupSnapshot, TeamThread, TeamThreadDetail } from '../../types/team';
import { errorText } from '../../shared/lib/error-text';
import { canAcceptGroupResult, revisionRequest, sameConfirmation, sameGroupResult, type ResultDecision } from './group-review';

type Action = Exclude<TeamGroupSnapshot['busy'], ''>;
type Job = { action: Action; jobId: string };

// Both the group reader and the separate member page can accept a text result.
// A newer answer or a newly built candidate invalidates the old confirmation.
export async function checkGroupResult(id: string, seen: TeamThreadDetail) {
  const [group, current] = await Promise.all([
    window.piApi.teamGroupInspect(id), window.piApi.teamThreadGet(seen.thread.id),
  ]);
  const item = group.members.find(m => m.id === seen.thread.id);
  if (group.threadId !== id || !item || !current || !sameGroupResult(seen, current) ||
    !canAcceptGroupResult(group, item, current.thread)) {
    throw new Error('确认期间成员结果或验收状态已变化，请重新核对。');
  }
}

export function useGroupReview(thread: TeamThread, members: TeamThread[], onChanged: () => void) {
  const id = thread.id;
  const [snapshot, setSnapshot] = useState<TeamGroupSnapshot>();
  const [checking, setChecking] = useState(true);
  const [reportVersion, setReportVersion] = useState(0);
  const [failure, setFailure] = useState('');
  const [local, setLocal] = useState<Job>();
  const [deciding, setDeciding] = useState(false);
  const [stoppingId, setStoppingId] = useState('');
  const stoppedElsewhere = useRef<Job | undefined>(undefined);
  const busy: TeamGroupSnapshot['busy'] = local?.action || snapshot?.busy || '';
  const jobId = local?.jobId ?? snapshot?.busyId;
  const canStop = !!jobId && (busy === 'verify' || busy === 'review');
  const stopping = !!jobId && stoppingId === jobId;
  const active = useRef(false);
  const inFlight = useRef(false);
  const sequence = useRef(0);
  const memberVersion = members.map(m => m.id + ':' + m.updatedAt + ':' + m.displayState).join();

  const refresh = useCallback(async () => {
    if (inFlight.current || !active.current) return;
    const request = ++sequence.current;
    setChecking(true);
    try {
      const result = await window.piApi.teamGroupInspect(id);
      if (sequence.current !== request) return;
      if (result.threadId !== id) throw new Error('任务已切换，请重新打开整组验收。');
      setSnapshot(result);
      // After re-entry the original request's rejection belongs to an unmounted view.
      const stopped = stoppedElsewhere.current;
      if (stopped && result.busyId !== stopped.jobId) stoppedElsewhere.current = undefined;
      setFailure(stopped && !result.busy && result.status === 'candidate'
        ? stopped.action === 'verify' ? '整组验证已停止，请重新验证。' : '整组初审已停止，请重新初审。'
        : '');
    } catch (cause) {
      if (sequence.current !== request) return;
      setSnapshot(undefined);
      setFailure(errorText(cause));
    } finally {
      if (sequence.current === request) setChecking(false);
    }
  }, [id]);

  // Reading a report loads the whole thread. Other workers' status updates
  // should refresh the group without fetching the open thread again.
  const refreshAll = useCallback(async () => {
    if (inFlight.current || !active.current) return;
    setReportVersion(value => value + 1);
    await refresh();
  }, [refresh]);

  useEffect(() => {
    active.current = true;
    window.addEventListener('focus', refreshAll);
    const unsubscribe = window.piApi.onTeamStateChanged?.(event => {
      if (event.kind === 'settings' && (!event.workspace || event.workspace === thread.workspace)) void refresh();
    });
    return () => {
      active.current = false;
      sequence.current++;
      window.removeEventListener('focus', refreshAll);
      unsubscribe?.();
    };
  }, [refresh, refreshAll, thread.workspace]);

  useEffect(() => { void refresh(); }, [refresh, memberVersion, thread.updatedAt]);

  // Opening the view during an operation started elsewhere should recover its
  // result, even if that operation does not alter any member's updatedAt.
  useEffect(() => {
    if (!snapshot?.busy || local) return;
    const timer = window.setTimeout(() => void refresh(), 1250);
    return () => window.clearTimeout(timer);
  }, [snapshot, local, refresh]);

  async function stop() {
    if (!canStop || !jobId || stopping) return;
    const request = sequence.current;
    setStoppingId(jobId);
    try {
      const accepted = await window.piApi.teamGroupStop(id, jobId);
      if (!active.current) return;
      if (!accepted) setStoppingId(value => value === jobId ? '' : value);
      if (!local && !inFlight.current) {
        if (accepted) stoppedElsewhere.current = { action: busy, jobId };
        await refresh();
      }
    } catch (cause) {
      if (!active.current) return;
      setStoppingId(value => value === jobId ? '' : value);
      if (sequence.current === request) setFailure(errorText(cause));
    }
  }

  async function decideResult(seen: TeamThreadDetail, decision: ResultDecision, confirm: () => Promise<boolean>) {
    if (!snapshot || checking || inFlight.current || snapshot.busy) return false;
    if (decision.kind === 'return' && !decision.feedback.trim()) return false;
    inFlight.current = true;
    const request = ++sequence.current;
    setDeciding(true);
    setFailure('');
    let error = '';
    try {
      if (decision.kind === 'accept' && !await confirm()) return false;
      if (sequence.current !== request) return false;
      await checkGroupResult(id, seen);
      if (sequence.current !== request) return false;
      if (decision.kind === 'accept') await window.piApi.teamThreadArchive(seen.thread.id, { acceptResult: true });
      else await window.piApi.teamThreadSend(seen.thread.id, revisionRequest(decision.feedback));
      return true;
    } catch (cause) {
      error = errorText(cause);
      return false;
    } finally {
      inFlight.current = false;
      if (sequence.current === request) {
        setDeciding(false);
        onChanged();
        await refreshAll();
        if (active.current && error) setFailure(error);
      }
    }
  }

  async function run(action: Action, confirm?: () => Promise<boolean>) {
    if (!snapshot || checking || inFlight.current || snapshot.busy) return;
    const jobId = action === 'verify' || action === 'review' ? crypto.randomUUID() : '';
    inFlight.current = true;
    const request = ++sequence.current;
    setFailure('');
    setLocal({ action, jobId });
    const revision = snapshot.revision;
    try {
      let next: TeamGroupSnapshot;
      if (action === 'merge') {
        if (!confirm || !await confirm() || !active.current) return;
        const current = await window.piApi.teamGroupInspect(id);
        if (sequence.current !== request) return;
        if (!sameConfirmation(snapshot, current)) {
          setSnapshot(current);
          setFailure('确认期间代码或验收结果已变化，请重新核对。');
          return;
        }
        next = await window.piApi.teamGroupMerge(id, revision, true, snapshot.evidenceId);
      } else if (action === 'build') next = await window.piApi.teamGroupBuild(id);
      else if (action === 'verify') next = await window.piApi.teamGroupVerify(id, revision, jobId);
      else next = await window.piApi.teamGroupReview(id, revision, jobId);
      if (sequence.current !== request) return;
      if (next.threadId !== id) throw new Error('任务已切换，请重新打开整组验收。');
      setSnapshot(next);
      onChanged();
    } catch (cause) {
      if (sequence.current !== request) return;
      // On a stale candidate or a lost response, read the authoritative status
      // again. Never resubmit a merge or retain an obsolete enabled button.
      const current = await window.piApi.teamGroupInspect(id).catch(() => null);
      if (sequence.current !== request) return;
      setSnapshot(current?.threadId === id ? current : undefined);
      setFailure(errorText(cause));
    } finally {
      inFlight.current = false;
      if (sequence.current === request) setLocal(undefined);
    }
  }

  return { snapshot, failure, checking, busy, deciding, decideResult, reportVersion,
    canStop, stopping, stop, refresh: refreshAll, run };
}
