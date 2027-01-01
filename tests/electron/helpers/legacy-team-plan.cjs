// Reconstruct pre-room plans from their persisted root and opening question.
// Existing individual trees and approvals keep the original acceptance rules.
const team = require('../../../electron/main/domains/team/index.cjs');
module.exports = function legacyTeamPlan(workspace, input) {
  const root = team.createThread(workspace, {
    ...input, description: input.prompt, kind: 'orchestrator', isolation: 'workspace',
    displayState: 'pending', internalSubstate: 'queued',
  });
  team.appendThreadEvent(root.id, {
    kind: 'user_message', content: input.prompt, resolved: true,
    payload: { launchMode: 'plan', parentAnswerEventId: null },
  });
  team.dispatchThread(root.id, { trigger: 'initial' });
  return team.getThread(root.id);
};
