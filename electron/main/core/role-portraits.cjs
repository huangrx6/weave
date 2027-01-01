'use strict';

const rolePortraits = Object.freeze(require('../../../assets/settings/agent-avatars.json'));
const porcelain = require('../../../assets/settings/porcelain-avatars.json');
const porcelainPresets = porcelain.presets.map(parts => 'porcelain-' + parts.join('-'));
// The renderer chooses a role-specific face for this ID. Keep generated faces
// out of the ordered SVG catalog used to restore historical conversations.
const defaultPortrait = 'weave-00';

function portraitId(id, fallback = defaultPortrait) {
  if (typeof id !== 'string') return fallback;
  if (id === defaultPortrait || Object.hasOwn(rolePortraits, id)) return id;
  const parts = id.split('-', 6);
  if (parts.length < 4 || parts.length > 5 || parts[0] !== 'porcelain') return fallback;
  // Matte is encoded by the original ID, so each face has only one valid spelling.
  if (parts.length === 5 && (parts[4] === 'matte' || !Object.hasOwn(porcelain.materials, parts[4]))) return fallback;
  return Object.hasOwn(porcelain.shapes, parts[1]) && Object.hasOwn(porcelain.eyes, parts[2]) &&
    Object.hasOwn(porcelain.colors, parts[3]) ? id : fallback;
}

module.exports = { rolePortraits, portraitId, defaultPortrait, porcelainPresets };
