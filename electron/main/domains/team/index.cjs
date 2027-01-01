'use strict';

const manifests = require('./manifest.cjs');
const { createStudioTeamExtension } = require('./extension.cjs');
const { inspectParallelOptions, performParallelAction } = require('./team-parallel-options.cjs');

function create({ durable }) {
  return new Map([
    ['builtin:studio-team', createStudioTeamExtension(durable)],
  ]);
}

module.exports = {
  createBoardSourcePort: require('./team-board-sources.cjs').createBoardSourcePort,
  inspectParallelOptions,
  performParallelAction,
  groupWorktreePolicy: require('./team-group-state.cjs').groupWorktreePolicy,
  ...require('./team-store.cjs'),
  personalChatBot: id => require('./chat-bots.cjs').personalChatBot(id),
  groupChatIdentities: () => require('./chat-bots.cjs').groupChatIdentities(),
  cleanAssistant: require('./team-output.cjs').cleanAssistant,
  invalidToolAnswer: require('./team-output.cjs').invalidToolAnswer,
  teamMemoryPolicy: require('./team-memory-policy.cjs'),
  ...require('./team-thread-store.cjs'),
  ...require('./team-worktree.cjs'),
  ...require('./team-group-acceptance.cjs'),
  ...require('./team-thread-terminal.cjs'),
  ...require('./team-thread-orchestrator.cjs'),
  ...require('./review-annotations.cjs'),
  ...require('./engines/index.cjs'),
  create,
  createStudioTeamExtension,
  manifests,
};
