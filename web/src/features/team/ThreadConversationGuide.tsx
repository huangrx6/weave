import { memo, useMemo } from 'react';
import { flushSync } from 'react-dom';
import { ConversationGuide, type ConversationGuideProps } from '../conversation/outline/ConversationGuide';
import { locateGuideTarget } from '../conversation/outline/guide-reading';
import { createTeamGuide, memberGuideAnchor, teamGuideScope, threadGuideAnchor } from './conversation-guide';

type Props = Parameters<ReturnType<typeof createTeamGuide>>[0] &
  Pick<ConversationGuideProps, 'feedRef' | 'active'> & {
    setPinned: (pinned: boolean) => void;
    browseAll?: boolean;
    setBrowseAll?: (all: boolean) => void;
  };

// The reading filter can change temporarily without branching, changing the
// draft destination or mounting the old single-thread map.
export const ThreadConversationGuide = memo(function ThreadConversationGuide({
  thread, cwd, events, visibleEvents, transcript, roomBoard, people, member,
  active, feedRef, setPinned, browseAll, setBrowseAll,
}: Props) {
  const scopeKey = teamGuideScope(thread);
  const project = useMemo(createTeamGuide, [scopeKey]);
  const rows = useMemo(() => project({ thread, cwd, events, visibleEvents, transcript, roomBoard, people, member }),
    [project, thread, cwd, events, visibleEvents, transcript, roomBoard, people, member]);
  const anchor = member ? memberGuideAnchor : threadGuideAnchor;
  const locate: ConversationGuideProps['onLocate'] = async (target, signal) => {
    const feed = feedRef.current;
    if (!active || target.scopeKey !== scopeKey || signal.aborted || !feed?.clientHeight) return 'failed';
    const event = events.find(event => event.id === target.eventId && event.threadId === thread.id);
    if (!event) return 'missing';
    const next = browseAll || !visibleEvents?.includes(event);
    const change = setBrowseAll && next !== browseAll;
    setPinned(false);
    // Commit the filter first, so the target is resolved against the new DOM.
    if (change) flushSync(() => setBrowseAll(next));
    if (signal.aborted || feedRef.current !== feed) return 'failed';
    const node = anchor(feed, event.id);
    const result = node ? await locateGuideTarget(feed, node, target, signal) : 'failed';
    if (change && !signal.aborted && result !== 'located') setBrowseAll(!!browseAll);
    return result;
  };

  return <ConversationGuide scopeKey={scopeKey} feedRef={feedRef} rows={rows} active={active}
    anchor={anchor} onLocate={locate} />;
}, (prev, next) => !prev.active && !next.active && teamGuideScope(prev.thread) === teamGuideScope(next.thread));
