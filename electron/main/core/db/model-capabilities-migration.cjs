'use strict';

const { suggestCapabilities } = require('../settings/model-capabilities.cjs');

// Fold provider-only media IDs and per-model transcription into the same catalog.
function migrateModelCapabilities(db) {
  const columns = db.prepare('PRAGMA table_info(weave_model_catalog)').all().map(row => row.name);
  if (!columns.includes('capabilities_json')) {
    db.exec("ALTER TABLE weave_model_catalog ADD COLUMN capabilities_json TEXT NOT NULL DEFAULT '{}'");
    const update = db.prepare('UPDATE weave_model_catalog SET capabilities_json = ? WHERE provider_id = ? AND model_id = ?');
    for (const row of db.prepare('SELECT * FROM weave_model_catalog').all()) {
      const capabilities = suggestCapabilities(row.model_id);
      if (row.transcription_mode === 'none') delete capabilities.transcription;
      if (['file', 'realtime'].includes(row.transcription_mode)) capabilities.transcription = row.transcription_mode;
      update.run(JSON.stringify(capabilities), row.provider_id, row.model_id);
    }
  }
  if (db.prepare('PRAGMA table_info(weave_model_providers)').all().some(row => row.name === 'media_models')) {
    const find = db.prepare('SELECT capabilities_json FROM weave_model_catalog WHERE provider_id = ? AND model_id = ?');
    const save = db.prepare(`INSERT INTO weave_model_catalog
      (provider_id, model_id, name, api, capabilities_json, source, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'custom', ?, ?)
      ON CONFLICT(provider_id, model_id) DO UPDATE SET capabilities_json = excluded.capabilities_json`);
    for (const provider of db.prepare("SELECT id, api, media_models FROM weave_model_providers WHERE media_models IS NOT NULL AND media_models != ''").all()) {
      const media = JSON.parse(provider.media_models);
      for (const key of ['image', 'speech']) {
        for (const id of media[key] || []) {
          const existing = find.get(provider.id, id);
          const capabilities = existing ? JSON.parse(existing.capabilities_json) : {};
          capabilities[key] = true;
          save.run(provider.id, id, id, provider.api, JSON.stringify(capabilities), Date.now(), Date.now());
        }
      }
    }
    db.exec('ALTER TABLE weave_model_providers DROP COLUMN media_models');
  }
  if (columns.includes('transcription_mode')) db.exec('ALTER TABLE weave_model_catalog DROP COLUMN transcription_mode');
}

module.exports = { migrateModelCapabilities };
