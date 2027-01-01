const { randomInt } = require('node:crypto');

const { rolePortraits: avatarCatalog, portraitId, porcelainPresets } = require('../../core/role-portraits.cjs');
const avatarIds = Object.keys(avatarCatalog);
// The ink pebble is reserved for the lead. Protocol v1 replays still use the original SVG order.
const childPresets = porcelainPresets.slice(1);

function conversationAvatar(conversationId) {
  return avatarIds[Number(conversationId) % avatarIds.length];
}

function allocate(ids, agents, conversationId, chooseIndex) {
  const counts = new Map(ids.map(id => [id, 0]));
  for (const agent of Object.values(agents)) {
    const id = portraitId(agent.avatarId, conversationAvatar(agent.conversationId));
    if (agent.conversationId === conversationId) return id;
    if (counts.has(id)) counts.set(id, counts.get(id) + 1);
  }
  const minimum = Math.min(...counts.values());
  const choices = ids.filter(id => counts.get(id) === minimum);
  return choices[chooseIndex(choices.length)];
}

function assignAvatar(agents, conversationId, chooseIndex = randomInt) {
  return allocate(avatarIds, agents, conversationId, chooseIndex);
}

function assignChildAvatar(agents, conversationId, chooseIndex = randomInt) {
  return allocate(childPresets, agents, conversationId, chooseIndex);
}

module.exports = { assignAvatar, assignChildAvatar, avatarCatalog, conversationAvatar };
