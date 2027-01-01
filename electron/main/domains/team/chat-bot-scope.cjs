'use strict';

const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { KEYS } = require('../../core/settings/store.cjs');
function chatSettings() {
  return getStudioDatabase().getSetting(KEYS.chatBots, {});
}

function setChatSettings(id, patch) {
  const prefs = chatSettings();
  if (patch) prefs[id] = { ...prefs[id], ...patch };
  else delete prefs[id];
  getStudioDatabase().setSetting(KEYS.chatBots, prefs);
}

module.exports = {
  chatSettings, setChatSettings,
  dropChatSettings: id => setChatSettings(id, null),
};
