import assert from 'node:assert/strict';
import test from 'node:test';
import { appendThreadReference, subscribeThreadReferences } from '../../web/src/features/team/thread-references.ts';

test('member references queue while hidden or sending and only append to the destination draft', t => {
  let lead = '项目经理草稿';
  let member = '成员草稿';
  const update = change => { member = change(member); };
  t.after(subscribeThreadReferences('room', change => { lead = change(lead); }));
  assert.equal(subscribeThreadReferences(undefined, update), undefined);
  appendThreadReference('member', '引用一');
  appendThreadReference('member', '引用二');
  assert.equal(member, '成员草稿');
  const unsubscribe = subscribeThreadReferences('member', update);
  assert.equal(member, '成员草稿\n\n引用一\n\n引用二');
  appendThreadReference('member', '引用三');
  assert.equal(member, '成员草稿\n\n引用一\n\n引用二\n\n引用三');
  unsubscribe();
  appendThreadReference('member', '发送时到达的引用');
  member = '';
  t.after(subscribeThreadReferences('member', update));
  assert.equal(member, '发送时到达的引用');
  assert.equal(lead, '项目经理草稿');
});

test('late cleanup of a previous member composer cannot detach its replacement or replay references', t => {
  let old = '';
  let current = '';
  const previous = subscribeThreadReferences('sibling', change => { old = change(old); });
  appendThreadReference('sibling', '先前引用');
  t.after(subscribeThreadReferences('sibling', change => { current = change(current); }));
  previous();
  appendThreadReference('sibling', '新引用');
  assert.equal(old, '先前引用');
  assert.equal(current, '新引用');
});
