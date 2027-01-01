// Track identities, not counts. Replacing one question with another can leave
// the badge unchanged. Never retain prompts, permissions or file contents here.
function subscribeTeamAttention({ subscribe, read, dispatch, includeWorkspace, isQuitting }) {
  let previous;
  let scheduled = false;
  let stopped = false;

  function update() {
    const { needsYou, readyForReview } = read();
    const current = new Set();
    const visibility = new Map();
    const decisions = [];
    const reviews = [];
    function collect(key, item, added) {
      if (current.has(key)) return;
      current.add(key);
      if (!previous || previous.has(key)) return;
      const cwd = item.workspace;
      if (!visibility.has(cwd)) visibility.set(cwd, includeWorkspace(cwd));
      if (visibility.get(cwd)) added.push(item);
    }
    for (const item of needsYou) collect(item.kind + ':' + item.id, item, decisions);
    for (const item of readyForReview) collect('review:' + item.threadId, item, reviews);
    previous = current;
    if (!decisions.length && !reviews.length) return;

    // A burst of related transitions produces one reminder. Let the dispatcher
    // enforce both focus policy and quiet hours. No project name goes to the OS.
    const urgent = decisions.length > 0;
    const items = [...decisions, ...reviews];
    const owners = new Set(items.map(item => item.threadId));
    dispatch({
      category: 'team',
      urgent,
      conversationId: owners.size === 1 ? 'thread:' + items[0].threadId : undefined,
      dedupeKey: urgent ? 'team:needs-decision' : 'team:in-review',
      title: urgent ? '团队有新事项等你处理' : '团队有新变更待验收',
      body: '打开收件箱查看详情。',
      route: { kind: 'team', view: 'inbox' },
    });
  }

  function refresh() {
    scheduled = false;
    if (stopped || isQuitting()) return;
    try { update(); } catch { /* Keep the last good snapshot on read failure. */ }
  }

  // Seed synchronously. Automatic delivery can propose and approve a plan in
  // one call stack. Only notify for what still needs attention when it returns.
  refresh();
  const unsubscribe = subscribe(change => {
    if (scheduled || change?.streaming || change?.reviewProgress) return;
    scheduled = true;
    queueMicrotask(refresh);
  });
  return () => {
    stopped = true;
    unsubscribe();
  };
}

module.exports = { subscribeTeamAttention };
