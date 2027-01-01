import assert from 'node:assert/strict';
import test from 'node:test';
import { createTemporaryGuide, visibleFields } from '../../web/src/features/temporary-chat/conversation-guide.ts';
import {
  guideFieldText, guideTarget,
} from '../../web/src/features/conversation/outline/guide-model.ts';

const scope = 'temporary:one';
const text = value => ({ type: 'text', text: value });
const ask = (timestamp, question = '回执？') => ({ role: 'user', timestamp, content: [text(question)] });
const answer = (timestamp, value, extras) => ({ role: 'assistant', timestamp, content: [text(value)], ...extras });
const state = (messages, extras) => ({ messages, error: '', busy: false, run: 1, ...extras });

test('group guide identifies actual speakers by id while preserving historical attribution', () => {
  const author = { id: 'a', name: '原主笔', avatarId: 'PRIVATE_AVATAR' };
  const renamed = { id: 'a', name: '编辑' };
  const reviewer = { id: 'b', name: '编辑', unavailable: 'PRIVATE_ARCHIVE' };
  const first = { ...ask(1, '进度汇总'), chatRecipients: [author, reviewer] };
  const second = { ...ask(4, '继续'), chatRecipients: [renamed] };
  const { rows } = createTemporaryGuide(scope)(state([
    first, answer(2, '**进度**正常', { chatSpeaker: author }), answer(3, '进度待确认', { chatSpeaker: reviewer }),
    second, answer(5, '进度已确认', { chatSpeaker: renamed }),
  ]));
  const speakers = rows.flatMap(row => row.fields).filter(field => field.speaker).map(field => field.speaker);
  assert.deepEqual(speakers, [{ id: 'a', name: '原主笔' }, { id: 'b', name: '编辑' }, { id: 'a', name: '编辑' }]);
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
});

test('unanswered recipients, hidden reasoning and empty assistant slots have no public speaker', () => {
  const project = createTemporaryGuide(scope);
  const hidden = { id: 'hidden', name: 'PRIVATE_HIDDEN' };
  const editor = { id: 'editor', name: '编辑' };
  const other = { id: 'other', name: 'PRIVATE_PENDING' };
  const prompt = { ...ask(1), chatRecipients: [hidden, editor, other], chatRequestId: 'r' };
  const draft = answer(2, '<think>PRIVATE_REASONING</think>', { chatSpeaker: hidden, chatRequestId: 'r' });
  const visible = answer(2, '本周共 9 条', { chatSpeaker: editor, chatRequestId: 'r' });
  const { rows, locate } = project(state([prompt, draft, visible]));
  assert.deepEqual(rows[0].fields.flatMap(field => field.speaker ?? []), [editor]);
  assert.deepEqual(rows[0].fields.map(field => field.text), ['回执？', '', '本周共 9 条']);
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
  const target = guideTarget(scope, { row: rows[0], field: rows[0].fields[2] });
  const content = { textContent: '本周共 9 条' };
  const body = { querySelectorAll: () => [content] };
  const turn = (node, nextElementSibling) => ({ matches: () => true, querySelector: () => node, nextElementSibling });
  const feed = { querySelector: () => ({ nextElementSibling: turn({}, turn(body)) }) };
  assert.equal(locate(feed, target), body);
  assert.equal(locate(feed, { ...target, range: { start: 4, end: 7, text: '9 条' } }), content);
  const updated = project(state([prompt, draft, { ...visible, content: [text('本周共 9 条建议')] }])).rows;
  assert.equal(updated[0].fields[2].eventId, target.eventId);
  assert.equal(locate(feed, target), body);
  project(state([prompt, draft]));
  assert.equal(locate(feed, target), null);
});

test('a reply reference uses the rendered Markdown phrase but never a hidden link destination', () => {
  const chatSpeaker = { id: 'a', name: '编辑' };
  const prompt = { ...ask(1), chatRequestId: 'r', chatRecipients: [chatSpeaker] };
  const source = '本周已采纳 **16** 条建议，见[详情](https://example.com/hidden_(id))。剩余 \x608\x60 条。';
  const reply = answer(2, source, { chatRequestId: 'r', chatSpeaker });
  const project = createTemporaryGuide(scope);
  const { rows, locate } = project(state([prompt, reply]));
  const plain = '本周已采纳 16 条建议，见详情。剩余 8 条。';
  const field = rows[0].fields[1];
  assert.equal(guideFieldText(field), plain);
  assert.equal(field.text, source);
  const target = guideTarget(scope, { row: rows[0], field, range: { start: 2, end: plain.length - 1, text: plain.slice(2, -1) } });
  const paragraph = { textContent: plain };
  const body = { querySelectorAll: () => [paragraph] };
  const feed = { querySelector: () => ({ nextElementSibling: { matches: () => true, querySelector: () => body } }) };
  assert.equal(locate(feed, target), paragraph);
  project(state([prompt, { ...reply, content: [text(source.replace('16', '17'))] }]));
  assert.equal(locate(feed, target), null);
});

test('a temporary guide exposes only displayed questions, the final prose and visible task titles', () => {
  const project = createTemporaryGuide(scope);
  const prompt = ask(1, '<skill name="demo" location="/PRIVATE">PRIVATE_BODY</skill> 回执？ password=PRIVATE_KEY');
  const call = answer(2, '', {
    content: [
      { type: 'thinking', thinking: 'PRIVATE_THOUGHT' },
      text('PRIVATE_NARRATION'),
      { type: 'toolCall', name: 'todo', id: 'todo-1', arguments: { note: 'PRIVATE_ARGS' } },
    ],
  });
  const result = {
    role: 'toolResult', toolCallId: 'todo-1', content: [text('PRIVATE_TOOL')], details: {
      tasks: [
        { id: 1, subject: '确认回执', description: 'PRIVATE_DESCRIPTION', status: 'completed' },
        { id: 2, subject: 'PRIVATE_ARCHIVED', archivedAt: 2, status: 'pending' },
        { id: 3, subject: 'PRIVATE_DELETED', status: 'deleted' },
      ],
    },
  };
  const last = answer(3, '不能重发。成功写入后再补发回执。Bearer PRIVATE_BEARER');
  const guide = project(state([prompt, call, result, last]));
  assert.deepEqual(guide.rows.flatMap(row => row.fields).filter(field => field.speaker), []);
  assert.equal(guide.rows.length, 1);
  const [row] = guide.rows;
  assert.match(row.question, /^\/skill:demo 回执？/);
  assert.match(row.excerpt, /^不能重发。成功写入后再补发回执。/);
  assert.equal(row.status, '已回答');
  assert.doesNotMatch(JSON.stringify(guide.rows), /PRIVATE/);
  assert.equal(guide.results.get('todo-1'), result);
  assert.deepEqual(guide.rows.flatMap(row => row.fields).filter(field => field.text.includes('回执')).map(field => field.kind), ['question', 'answer', 'task']);
  assert.equal(project(state([prompt, call, { ...result, isError: true }, last])).rows[0].fields.length, 2);
});

test('live prefixes, split reasoning and older attempts never enter the current excerpt', () => {
  const project = createTemporaryGuide(scope);
  const prompt = ask(1);
  const busy = { busy: true };
  for (const tag of ['think', 'THINKING']) {
    const hidden = '<' + tag + '>PRIVATE</' + tag + '>';
    for (let i = 1; i <= hidden.length; i++) {
      const row = project(state([prompt, answer(2, hidden.slice(0, i))], busy)).rows[0];
      assert.equal(row.excerpt, '');
      assert.equal(row.status, '进行中');
      assert.doesNotMatch(JSON.stringify(row), /PRIVATE/);
    }
  }
  const failed = answer(2, '<think>PRIVATE</think>第一次失败', { stopReason: 'error', errorMessage: 'PRIVATE_ERROR' });
  const second = answer(3, '', {
    content: [text('<thi'), text('nking>PRIVATE'), { type: 'toolCall', id: 'c', name: 'read', arguments: {} }],
  });
  const last = answer(4, 'PRIVATE</thinking>补发成功');
  const { rows } = project(state([prompt, failed, second, last]));
  assert.equal(rows[0].excerpt, '补发成功');
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
  const old = guideTarget(scope, { row: rows[0], field: rows[0].fields.find(field => field.text.includes('第一次')) });
  const current = guideTarget(scope, { row: rows[0], field: rows[0].fields.find(field => field.text.includes('补发')) });
  assert.notEqual(old.eventId, current.eventId);
  assert.equal(current.rowId, old.rowId);
});

test('optimistic admission and repeated stream patches retain identity, plus the actual reply state', () => {
  const project = createTemporaryGuide(scope);
  const busy = { busy: true };
  const prompt = ask(80);
  const first = project(state([ask(-76)], busy)).rows[0];
  assert.equal(first.status, '等待回复');
  assert.equal(first.timestamp, 76);
  const generating = project(state([prompt, answer(81, '回')], busy)).rows[0];
  assert.equal(first.id, generating.id);
  assert.equal(generating.timestamp, 80);
  const approval = project(state([prompt, answer(81, '回执')], busy), true).rows[0];
  assert.equal(approval.status, '待授权');
  assert.equal(generating.fields[1].eventId, approval.fields[1].eventId);
  const stopped = project(state([prompt, answer(81, '', { stopReason: 'aborted' })])).rows[0];
  assert.equal(stopped.status, '已停止');
  assert.equal(stopped.excerpt, '');
  assert.equal(project(state([prompt, answer(81, '', { stopReason: 'error' })])).rows[0].status, '失败');
  assert.equal(project(state([prompt], { error: '回复失败' })).rows[0].status, '失败');
  assert.equal(project(state([prompt, answer(81, '完成')], { error: '图片格式有误' })).rows[0].status, '已回答');
});

test('stopping before the first speaker or between members is distinct from a failed group request', () => {
  const project = createTemporaryGuide(scope);
  const chatRecipients = [{ id: 'a', name: '主笔' }, { id: 'b', name: '读者' }];
  const prompt = { ...ask(1), chatRequestId: 'discussion', chatRecipients };
  const first = answer(2, '原稿', { chatSpeaker: chatRecipients[0], chatRequestId: prompt.chatRequestId });
  const stopped = { error: '本轮已停止。读者 尚未完成回复，可点名继续提问。' };
  const failed = { error: '模型未能完成回复。读者 尚未完成回复，可点名继续提问。' };
  assert.equal(project(state([prompt], { busy: true })).rows[0].status, '等待回复');
  assert.equal(project(state([prompt], stopped)).rows[0].status, '已停止');
  assert.equal(project(state([prompt], failed)).rows[0].status, '失败');
  const partial = project(state([prompt, first], stopped)).rows[0];
  assert.equal(partial.status, '已停止');
  assert.equal(partial.excerpt, '原稿');
  const second = answer(3, '意见', { chatSpeaker: chatRecipients[1], chatRequestId: prompt.chatRequestId });
  assert.equal(project(state([prompt, first, second], stopped)).rows[0].status, '已回答');
  const connection = { ...second, stopReason: 'error', errorMessage: 'Upstream connection aborted by host' };
  assert.equal(project(state([prompt, first, connection])).rows[0].status, '失败');
  for (const stopReason of ['length', 'toolUse', 'error', 'aborted']) {
    const rows = project(state([prompt, first, { ...second, stopReason }, ask(4)], { busy: true })).rows;
    assert.deepEqual(rows.map(row => row.status), [stopReason === 'aborted' ? '已停止' : '失败', '等待回复']);
  }
});

test('reopened group history counts the original recipients and keeps anchors when prompt timestamps collide', () => {
  const project = createTemporaryGuide(scope);
  const a = { id: 'a', name: '主笔' };
  const b = { id: 'b', name: '读者' };
  const prompt = { ...ask(7), chatRequestId: 'initial', chatRecipients: [a, b] };
  const first = answer(8, '原稿', { chatSpeaker: a, chatRequestId: prompt.chatRequestId });
  const next = { ...ask(7), chatRequestId: 'follow-up', chatRecipients: [b] };
  const reply = answer(9, '读者确认', { chatSpeaker: b, chatRequestId: next.chatRequestId });
  const messages = [prompt, first, next, { ...ask(7), chatRequestId: 'last', chatRecipients: [a, b] }];
  const before = project(state(messages)).rows;
  assert.deepEqual(before.map(row => row.status), ['部分回复', '未回复', '未回复']);
  const after = project(state(structuredClone([prompt, first, next, reply]))).rows;
  assert.deepEqual(after.map(row => row.status), ['部分回复', '已回答']);
  assert.deepEqual(after.map(row => row.id), before.slice(0, 2).map(row => row.id));
  const streaming = { ...reply, streaming: true };
  assert.equal(project(state([next, streaming, ask(8)])).rows[0].status, '未回复');
  assert.equal(project(state([prompt, first, { ...first }, next])).rows[0].status, '部分回复');
});

test('attachments expose their display names only and anonymous images have a readable fallback', () => {
  const named = { ...ask(1, ''), attachments: [{ name: '清单.md', path: '/PRIVATE/清单.md' }] };
  const image = { ...ask(2, ''), content: [{ type: 'image', data: 'PRIVATE', mimeType: 'image/png' }] };
  const { rows } = createTemporaryGuide(scope)(state([named, image]));
  assert.deepEqual(rows.map(row => row.question), ['清单.md', '图片']);
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
});

test('repeat prompts and missing timestamps use stable identity after deletion and clear', () => {
  const project = createTemporaryGuide(scope);
  const messages = [ask(10), ask(10), ask(), ask(), ask(11), answer(12, '原答')];
  const original = project(state(messages));
  assert.equal(new Set(original.rows.map(row => row.id)).size, 5);
  const removed = guideTarget(scope, { row: original.rows[0], field: original.rows[0].fields[0] });
  const kept = guideTarget(scope, { row: original.rows[1], field: original.rows[1].fields[0] });
  const reply = guideTarget(scope, { row: original.rows[4], field: original.rows[4].fields[1], range: { start: 0, end: 2, text: '原答' } });
  const latest = project(state(messages.slice(1)));
  assert.deepEqual(latest.rows.map(row => row.id), original.rows.slice(1).map(row => row.id));
  const node = { dataset: { tempOutlineId: kept.rowId } };
  const feed = { querySelector: selector => selector === `[data-temp-outline-id="${node.dataset.tempOutlineId}"]` ? node : null };
  assert.equal(original.locate(feed, removed), null);
  assert.equal(original.locate(feed, kept), node);
  assert.equal(latest.locate(feed, { ...kept, scopeKey: 'temporary:two' }), null);
  node.dataset.tempOutlineId = removed.rowId;
  assert.equal(latest.locate(feed, kept), null);
  project(state([ask(11), answer(12, '改答')]));
  assert.equal(latest.locate(feed, reply), null);
  assert.deepEqual(project(state([])).rows, []);
  assert.equal(latest.anchor(feed, kept.eventId), null);
});

test('a matching retry opens its own draft, even if a previous hidden draft is still mounted', () => {
  const project = createTemporaryGuide(scope);
  const messages = [
    ask(1), answer(2, '<think>PRIVATE</think>', { stopReason: 'error' }),
    answer(3, '旧的回执', { stopReason: 'aborted' }), answer(4, '新的回执'),
  ];
  const { rows, locate } = project(state(messages));
  const drafts = [{}, {}];
  const current = { textContent: '新的回执' };
  const main = {
    matches: selector => selector === '.assistant-turn-main',
    querySelectorAll: selector => selector === '.assistant-response:not(.is-narration)' ? [current] : [],
  };
  const wrapper = {
    nextElementSibling: {
      matches: selector => selector === '.assistant-turn',
      querySelector: selector => selector === '.assistant-turn-main' ? main : null,
      querySelectorAll: selector => selector === '.assistant-superseded-text' ? drafts : [],
    },
  };
  const feed = { querySelector: selector => selector === `[data-temp-outline-id="${rows[0].id}"]` ? wrapper : null };
  const [prior, latest] = rows[0].fields.filter(field => field.kind === 'answer').map(field => {
    const start = field.text.indexOf('回执');
    return guideTarget(scope, { row: rows[0], field, range: { start, end: start + 2, text: '回执' } });
  });
  assert.equal(locate(feed, prior), drafts[1]);
  assert.equal(locate(feed, latest), current);
  assert.equal(locate(feed, { ...latest, range: undefined }), main);
  project(state([messages[0], messages[3]]));
  assert.equal(locate(feed, prior), null);
  assert.equal(locate(feed, latest), current);
});

test('only changed turns rebuild their summaries as a 500-turn guide streams', () => {
  const project = createTemporaryGuide(scope);
  const messages = Array.from({ length: 500 }, (_, i) => [ask(i + 1), answer(i + 1, String(i))]).flat();
  const before = project(state(messages, { busy: true })).rows;
  const after = project(state([...messages.slice(0, -1), answer(500, '新到的正文')])).rows;
  assert.equal(after.length, 500);
  assert.ok(after.slice(0, -1).every((row, index) => row === before[index]));
  assert.equal(after.at(-1).id, before.at(-1).id);
  assert.equal(after.at(-1).excerpt, '新到的正文');
  assert.equal(after[126].number, 127);
});

test('quoting keeps only visible answers and preserves each room speaker', () => {
  const question = { kind: 'question', text: '问题' };
  const old = { kind: 'answer', text: '旧稿' };
  const answer = { kind: 'answer', text: '正式回答' };
  const fields = [question, old, answer, { kind: 'task', text: '内部任务' }];
  assert.deepEqual(visibleFields({ fields }), [question, answer]);
  assert.deepEqual(visibleFields({ fields: [...fields, { ...answer, text: '' }] }), [question]);
  const replies = ['editor', 'reader'].map(id => ({ ...answer, speaker: { id } }));
  assert.deepEqual(visibleFields({ fields: [question, ...replies] }), [question, ...replies]);
});
