import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { SubagentChild, SubagentTranscript } from '../../types/subagent-types';
import { errorText } from '../../shared/lib/error-text';
import { getActivePreferences, subscribeActivePreferences } from '../../shared/lib/preferences';
import { useSurfaceActive } from '../../shared/lib/surface-visibility';
import { SubagentTranscriptView } from '../subagents/SubagentViews';
import { resolveRosterAvatars } from '../subagents/porcelain-avatars';
import { hasEnded, STATUS_LABEL } from '../subagents/subagent-display';
import { mergeSubagentChild, mergeSubagentChildren } from '../subagents/subagent-state';
import { directSessionIds, directSubagentRows, refreshChildTranscript } from './direct-subagents';

export function useDirectSubagents(conversationIds: string[], turnActive = false) {
  const visible = useSurfaceActive();
  const key = JSON.stringify(directSessionIds(conversationIds));
  const ids = useMemo<string[]>(() => JSON.parse(key), [key]);
  const [sessions, setSessions] = useState(new Map<string, SubagentChild[]>());

  useEffect(() => {
    if (!visible || !ids.length) return;
    let cancelled = false;
    const timers = new Map<string, number>();
    const read = async (id: string, retry = true) => {
      let live = turnActive && id === ids[0];
      try {
        const children = await window.piApi.sessionSubagents(id);
        if (cancelled) return;
        setSessions(previous => {
          const next = new Map(previous);
          for (const other of next.keys()) if (!ids.includes(other)) next.delete(other);
          next.set(id, mergeSubagentChildren(previous.get(id) || [], children));
          return next;
        });
        live ||= children.some(child => !hasEnded(child.status));
        retry = true;
      } catch {
        // A transient read failure should not drop the selected child.
        if (cancelled || (!live && !retry)) return;
        live = true;
        retry = false;
      }
      if (live) timers.set(id, window.setTimeout(() => void read(id, retry), 1800));
    };
    for (const id of ids) void read(id);
    return () => {
      cancelled = true;
      timers.forEach(timer => window.clearTimeout(timer));
    };
  }, [ids, turnActive, visible]);

  const items = useMemo(() => {
    const rows = directSubagentRows(ids, sessions);
    const avatars = resolveRosterAvatars(rows.map(({ name, child }) => ({ name, avatarId: child.avatarId })));
    return rows.map((item, index) => {
      const avatarId = avatars[index];
      // The activity feed and transcript read the projected child directly.
      return { ...item, substate: item.child.status, label: STATUS_LABEL[item.child.status], avatarId, child: { ...item.child, avatarId } };
    });
  }, [ids, sessions]);
  return { items };
}

type Props = {
  item: ReturnType<typeof useDirectSubagents>['items'][number];
  onBack: () => void;
  onOpenFile?: (path: string, cwd?: string) => void;
};

// A new selection gets fresh transcript/scroll state before the first paint.
export function DirectSubagentView(props: Props) {
  return <DirectTranscript key={props.item.id + ':' + props.item.child.runId} {...props} />;
}

function DirectTranscript({ item, onBack, onOpenFile }: Props) {
  const { sessionId, child } = item;
  const visible = useSurfaceActive();
  const preferences = useSyncExternalStore(subscribeActivePreferences, getActivePreferences);
  const [transcript, setTranscript] = useState<SubagentTranscript | null>(null);
  const [loading, setLoading] = useState(child.hasTranscript);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [olderError, setOlderError] = useState('');
  const [readingOlder, setReadingOlder] = useState(false);
  const historyRequest = useRef(0);
  const preserveHistory = useRef(false);
  const following = useRef(true);

  const fetchPage = useCallback(async (cursor?: string) => {
    const page = await window.piApi.subagentTranscript({ sessionId, childKey: child.key, cursor });
    if (page.child.key !== child.key || page.child.runId !== child.runId) {
      throw new Error('子智能体运行已变化，请重新读取。');
    }
    if (cursor && page.nextCursor === cursor) throw new Error('未能定位更早的记录，请重试。');
    return page;
  }, [sessionId, child.key, child.runId]);

  async function readOlder() {
    const cursor = transcript?.nextCursor;
    if (!cursor || readingOlder || loading || !visible) return;
    const request = ++historyRequest.current;
    // A poll can move the tail before the older page returns. Keep the old
    // boundary from the moment we request it, including during the first read.
    preserveHistory.current = true;
    setReadingOlder(true);
    setOlderError('');
    try {
      const page = await fetchPage(cursor);
      if (request !== historyRequest.current) return;
      setTranscript(current => current?.nextCursor === cursor ? {
        ...current, messages: [...page.messages, ...current.messages],
        messageStart: page.messageStart, hasMore: page.hasMore, nextCursor: page.nextCursor,
      } : current);
    } catch (cause) {
      if (request === historyRequest.current) setOlderError(errorText(cause));
    } finally {
      if (request === historyRequest.current) setReadingOlder(false);
    }
  }

  // A run finishing refreshes the tail but doesn't invalidate its history.
  // DirectTranscript is keyed by child and run, so a new selection unmounts it.
  useEffect(() => {
    if (!visible) setReadingOlder(false);
    return () => { historyRequest.current++; };
  }, [visible]);

  useEffect(() => {
    if (!visible || !child.hasTranscript) return;
    let cancelled = false;
    let timer: number | undefined;
    let retried = false;
    const read = async () => {
      try {
        const result = await fetchPage();
        if (cancelled) return;
        retried = false;
        // Don't remove the first visible turn while the reader looks back,
        // even if they haven't requested the preceding page yet.
        setTranscript(preserveHistory.current || !following.current
          ? current => refreshChildTranscript(current, result)
          : result);
        setError(null);
        if (!hasEnded(result.child.status)) timer = window.setTimeout(read, 1800);
      } catch (cause) {
        if (cancelled) return;
        setError(errorText(cause));
        if (!hasEnded(child.status) && !retried) {
          retried = true;
          timer = window.setTimeout(read, 1800);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    setLoading(true);
    void read();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [visible, fetchPage, child.hasTranscript, child.status, attempt]);

  const current = mergeSubagentChild(transcript?.child, child);
  const openFile = useCallback((path: string) => onOpenFile?.(path, current.cwd), [onOpenFile, current.cwd]);
  return <SubagentTranscriptView child={current} name={item.name} transcript={transcript} loading={loading} error={error}
    history={{ reading: readingOlder, error: olderError, load: readOlder, following }}
    stepDisplay={preferences.stepDisplay} stepCollapse={preferences.stepCollapse} showCodeView={preferences.showCodeView}
    onRetry={() => setAttempt(value => value + 1)} onBackMain={onBack}
    onOpenFile={onOpenFile ? openFile : undefined} />;
}
