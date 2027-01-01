import test from 'node:test';
import assert from 'node:assert/strict';
import { projectRounds } from '../../web/src/features/team/thread-rounds.ts';
import { threadSources } from '../../web/src/features/team/thread-sources.ts';

const user = (id, content, payload = {}) => ({ id, kind: 'user_message', content, payload });
const file = { kind: 'workspace', path: 'src/index.ts', name: 'index.ts' };
const image = { assetId: 'asset_1', alt: '布局.png' };

test('a first question with files and images has sources before an answer arrives', () => {
  const question = user('u1', '请看 @src/index.ts 和 @"/project/src/index.ts"、@"docs/UI notes.md"、@docs/', {
    referencedFiles: [file, { kind: 'attachment', path: '/private/local/需求.pdf', name: '需求.pdf' }],
    imageAssets: [image, image, { assetId: 'asset_2', alt: '' }],
  });
  assert.deepEqual(threadSources(projectRounds([question]), '/project/'), [
    { eventId: 'u1', round: 1, kind: 'image', label: '布局.png', image: { assetId: 'asset_1', eventId: 'u1' } },
    { eventId: 'u1', round: 1, kind: 'image', label: '图片 2', image: { assetId: 'asset_2', eventId: 'u1' } },
    { eventId: 'u1', round: 1, kind: 'file', label: 'index.ts', directory: 'src' },
    { eventId: 'u1', round: 1, kind: 'attachment', label: '需求.pdf' },
    { eventId: 'u1', round: 1, kind: 'file', label: 'UI notes.md', directory: 'docs' },
    { eventId: 'u1', round: 1, kind: 'folder', label: 'docs' },
  ]);
});

test('keep references in separate turns and locate a supplement by its own message id', () => {
  const transcript = projectRounds([
    user('u1', '@src/index.ts'),
    { id: 'a1', kind: 'agent_turn', content: '回答', payload: { userEventId: 'u1' } },
    user('u2', '补充', { steeredIntoAnswerEventId: 'a1', imageAssets: [image] }),
    user('u3', '再检查', { referencedFiles: [file] }),
  ]);
  assert.deepEqual(threadSources(transcript, '').map(s => [s.round, s.eventId, s.label]), [
    [2, 'u3', 'index.ts'], [1, 'u2', '布局.png'], [1, 'u1', 'index.ts'],
  ]);
});

test('explicit quotes appear, while an ordinary branch and context selection stay separate', () => {
  const anchor = { roundId: 'u1', answerEventId: 'a1' };
  const transcript = projectRounds([
    user('u1', '原问题'),
    { id: 'a1', kind: 'agent_turn', content: '回答', payload: { userEventId: 'u1' } },
    user('u2', '问题', { from: anchor, parentAnswerEventId: 'a1' }),
    user('u3', '问题', { quoted: anchor }),
    user('u4', '问题', { from: anchor, focus: '这里的布局' }),
    user('u5', '问题', { contextAnswerIds: ['a1'] }),
    user('u6', '问题', { quoted: { answerEventId: 'missing' } }),
  ]);
  assert.deepEqual(threadSources(transcript, ''), [
    { eventId: 'u4', round: 4, kind: 'quote', label: '这里的布局' },
    { eventId: 'u3', round: 3, kind: 'quote', label: '引用第 1 轮回答' },
  ]);
});

test('no sources for assistant output, changed files, tool traces, invalid metadata or non-file mentions', () => {
  const payload = { imageAssets: [image], referencedFiles: [file], files: [file] };
  const transcript = projectRounds([
    user('u1', 'test@example.com @babel/core @../out.md @/other/foo.ts /skill:name', {
      steps: [{ kind: 'write', path: 'src/index.ts' }], files: [file],
      imageAssets: [null, {}], referencedFiles: [{}, null, { kind: 'change', path: 'a.ts' }],
    }),
    { id: 'a1', kind: 'agent_turn', content: '@src/index.ts', payload: { ...payload, userEventId: 'u1' } },
    { id: 'tool', kind: 'permission_request', content: '@src/index.ts', payload },
  ]);
  assert.deepEqual(threadSources(transcript, '/project'), []);
});
