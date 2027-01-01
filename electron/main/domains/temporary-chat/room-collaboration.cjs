'use strict';

// Cap both public work and independent, metered decisions. A directed pair may
// hand off once in each direction; a response is not a new user mandate.
const POST_LIMIT = 8;
const DECISION_LIMIT = 6;
const PER_MEMBER = 3;

function mentions(text, roster, author) {
  const names = roster.map(member => ({ member, key: member.name.toLowerCase() }))
    .sort((a, b) => b.key.length - a.key.length);
  const found = new Set();
  let fence;
  for (const line of text.split(/\r?\n/u)) {
    const marker = line.trimStart().match(/^(`{3,}|~{3,})/u)?.[0];
    if (fence) {
      if (marker?.startsWith(fence) && marker === line.trim()) fence = undefined;
      continue;
    }
    if (marker) { fence = marker; continue; }
    if (/^(?:\s*>| {4}|\t)/u.test(line)) continue;
    const prose = line.replace(/`+[^`]*`+|\[[^\]]*\]\([^)]*\)|https?:\/\/\S+|“[^”]*(?:”|$)|「[^」]*(?:」|$)|『[^』]*(?:』|$)|"[^"]*(?:"|$)/gu, ' ').toLowerCase();
    for (const at of prose.matchAll(/(?<![\w.\\-])[@＠]/gu)) {
      const rest = prose.slice(at.index + 1);
      const hit = names.find(({ key }) => key && rest.startsWith(key));
      if (!hit || hit.member.id === author.id || names.some(n => n !== hit && n.key === hit.key)
        || /^[\w-]/u.test(rest.slice(hit.key.length)) || ['all', '所有人'].includes(hit.key)) continue;
      found.add(hit.member);
      if (found.size >= 2) return [...found];
    }
  }
  return [...found];
}

// In a one-pass conversation the next speaker may answer just one of two
// addressees. Keep the other link until that member speaks. A newer direct
// question takes priority, without inviting anyone outside the agreed set.
function addressedTurns(group, remaining) {
  const waiting = new Set(remaining);
  const turns = [];
  for (let i = group.replies.length - 1; i >= 0 && waiting.size; i--) {
    const from = group.speakers[i];
    for (const member of mentions(group.replies[i].text, group.candidates, from)) {
      if (waiting.delete(member)) turns.push({ member, from, replyToIndex: i });
    }
  }
  return turns;
}

function autonomous(text) {
  return !/(?:只(?:让|请|要|由|需|限|允许|能)|仅(?:让|请|由|限|需)|独自|单独回答|不用其他|无需其他|(?:不要|不用|禁止|别)(?:再)?(?:@|艾特|点名|叫|找|委派|转交|转给|协作|让其他)|其他人.{0,4}(?:别|不)|每人.{0,5}(?:一次|一句)|\b(?:only|alone|nobody else)\b)/iu.test(text);
}

function eligible(group, member) {
  return group.speakers.at(-1)?.id !== member.id &&
    group.speakers.filter(bot => bot.id === member.id).length < PER_MEMBER;
}

// Only skip standalone acknowledgements. A thank-you followed by a question
// or a report still needs the regular handoff rules.
function acknowledgement(text, targets) {
  if (targets.length !== 1) return false;
  const address = '@' + targets[0].name.toLowerCase();
  const line = text.trim().replaceAll('＠', '@').toLowerCase();
  const words = line.replace(address, '').replace(/[\s,，。！!.、~～]/gu, '');
  return /^(?:谢谢|多谢|感谢(?:此前帮助|帮忙)?|辛苦了|收到|好的|明白了|thanks|thankyou)$/u.test(words);
}

// Resolve in parallel and consume in roster order. No in-flight decision
// owns the Durable conversation or creates a public recipient.
async function parallelDecisions(entry, candidates, peer, decide) {
  const { group, requestId } = entry.turn;
  const controller = group.selection = new AbortController();
  const { signal } = controller;
  const deciding = new Set(candidates.map(bot => bot.id));
  function progress() {
    if (!deciding.size || entry.cancelled || signal.aborted) return;
    entry.send({ type: 'choosing', requestId, index: group.replies.length + 1,
      ...(peer === 'review' && { reviewing: true }), peerIds: [...deciding],
      waitingIds: (group.queue || []).slice(0, POST_LIMIT - group.replies.length).map(item => item.member.id) });
  }
  try {
    progress();
    if (entry.cancelled || signal.aborted) throw new Error('本轮已停止');
    const choices = await Promise.allSettled(candidates.map(async member => {
      try { return await decide(member, signal); }
      finally {
        deciding.delete(member.id);
        progress();
      }
    }));
    if (entry.cancelled || signal.aborted) throw new Error('本轮已停止');
    return choices;
  } finally {
    group.selection = undefined;
  }
}

// Run independent decisions on each addressee's own binding. Give them only
// filtered public excerpts. A decision can volunteer its author, never others.
async function peerTurn(entry, execution, open = false) {
  const { chooseNext } = require('./discussion-router.cjs');
  const { group, requestId, chatId, text } = entry.turn;
  const roster = group.candidates || group.peers;
  const latest = group.replies.at(-1);
  if ((!open && !latest) || !roster || !group.canAsk) return;
  const author = group.speakers.at(-1);
  const queue = group.queue ??= [];
  const contacts = group.contacts ??= new Set();
  const task = group.handoff;
  const sourceIndex = group.replies.length - 1;
  const addressed = open || task?.peer === 'return' ? [] : mentions(latest.text, roster, author);
  const targets = open ? roster : acknowledgement(latest.text, addressed) ? [] : addressed;
  // Let queued contributors finish before asking for a conclusion.
  const pending = group.requesters ??= new Map();
  if (author) pending.delete(author.id);
  for (const member of targets) {
    const waiting = queue.find(item => item.member.id === member.id);
    // A volunteer owns their original work. Being addressed while waiting
    // adds context, not a second assignment or an obligation to report back.
    if (waiting?.peer === 'open' && author) {
      waiting.addressedBy = author;
      waiting.replyToIndex = sourceIndex;
    }
  }
  // An addressed report closes an accepted handoff. It is not an invitation
  // to classify or perform the same work again. Wait for other contributors
  // before bringing the requester back for one tool-free conclusion.
  const requester = task?.title && task.from;
  const report = requester && targets.includes(requester);
  if (requester && (report || !pending.get(requester.id)?.report)) {
    pending.set(requester.id, { member: requester, replyToIndex: sourceIndex, report });
  }
  await consider(report ? targets.filter(member => member !== requester) : targets, open ? 'open' : 'mention');
  if (!queue.length && pending.size) {
    // Work delegated by a queued speaker can itself produce more work.
    // Drain the whole queue before returning, innermost requester first.
    const returns = [...pending.values()].reverse();
    for (const { member, replyToIndex, report } of returns) {
      if (report && eligible(group, member)) {
        queue.push({ member, from: group.speakers[replyToIndex], peer: 'return', replyToIndex });
      }
    }
    await consider(returns.filter(row => !row.report).map(row => row.member), 'return');
    pending.clear();
  }
  return queue.shift();

  async function consider(members, peer) {
    // A report can wait behind unrelated posts. Use its actual author for
    // both the directional budget and the eventual reply, even after a delay.
    const sourceOf = member => peer === 'return' ? pending.get(member.id).replyToIndex : sourceIndex;
    const contact = member => JSON.stringify([group.speakers[sourceOf(member)]?.id, member.id]);
    const candidates = members.filter(member => eligible(group, member)
      && !contacts.has(contact(member))
      && !queue.some(item => item.member.id === member.id))
      .slice(0, Math.max(0, DECISION_LIMIT - contacts.size));
    if (!candidates.length) return;
    group.engaged = true;
    const choices = await parallelDecisions(entry, candidates, peer, decide);
    async function decide(member, signal) {
      if (!open) contacts.add(contact(member));
      const binding = execution.speakers.get(member.id) ?? await execution.bindPeer(member);
      binding.assertCurrent();
      const previousWork = group.recipients.filter(row => row.id === member.id && row.work).map(row => row.work.title);
      const replyToIndex = sourceOf(member);
      const original = group.recipients[replyToIndex]?.replyToIndex;
      const exchange = group.recipients[original]?.id === member.id
        ? { original, response: replyToIndex } : undefined;
      const result = await chooseNext({ ...binding, chatId, signal, peer, members: [member],
        exchange, noAssignment: group.noAssignment,
        previousWork: previousWork.length ? previousWork : undefined,
        teammates: open ? roster.filter(other => other.id !== member.id) : undefined,
        question: text, quote: group.quote, replies: group.replies, history: group.history });
      binding.assertCurrent();
      if (!result) return;
      // Correcting one's previous answer is a text reply. It must not
      // create duplicate work, re-enable tools or trigger another recap.
      const revision = peer === 'mention' && (exchange || previousWork.length > 0) &&
        (!result.title || previousWork.includes(result.title) || result.title === '协作任务');
      return { member, from: group.speakers[replyToIndex], replyToIndex, title: revision || peer === 'return' || group.noAssignment ? undefined : result.title,
        peer: revision ? 'revision' : peer };
    }
    for (const choice of choices) {
      if (choice.status !== 'fulfilled' || !choice.value) continue;
      const item = choice.value;
      if (item.title && item.title !== '协作任务' && (queue.some(row => row.title === item.title) ||
        group.recipients.some(row => row.work?.title === item.title))) {
        if (peer !== 'mention') continue;
        // Matching labels alone do not invalidate a direct question. Let
        // the second addressee contribute without another work grant.
        delete item.title;
        item.peer = 'supplement';
      }
      queue.push(item);
    }
    const failed = choices.findIndex(choice => choice.status === 'rejected');
    if (failed >= 0) {
      const code = choices[failed].reason?.code;
      const reason = code === 'DECISION_TRUNCATED' ? '的接话判断已达到输出上限'
        : code === 'DECISION_INVALID' ? '没有返回明确的接话决定' : '未能判断是否接话';
      entry.send({ type: 'discussionNotice', requestId,
        message: candidates[failed].name + reason + '，可以直接 @ 这位成员。' });
    }
  }
}

module.exports = { POST_LIMIT, mentions, addressedTurns, autonomous, peerTurn, parallelDecisions };
