const descriptions = require('../../../../assets/settings/builtin-tool-descriptions.zh-CN.json');

function builtinToolContributions(names) {
  return names.map(name => ({ name, description: descriptions[name] }));
}

function isRoomPlanTool({ extension, tool }) {
  return extension.id === 'builtin:studio-team' && extension.name === 'studio-team' && tool.name === 'team_propose_plan';
}

module.exports = { builtinToolContributions, isRoomPlanTool };
