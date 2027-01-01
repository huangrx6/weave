import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { projectCoverCatalog } from '../../web/src/shell/spatial/project-cover-catalog.ts';

test('project cover styles offer equally sized themes with unique, individually addressable artwork', () => {
  const directory = new URL('../../web/src/shell/spatial/assets/covers/', import.meta.url);
  const files = readdirSync(directory).filter(file => file.endsWith('.webp'));
  const ids = [];
  assert.equal(projectCoverCatalog.length, 5);
  assert.equal(new Set(projectCoverCatalog.map(style => style.name)).size, projectCoverCatalog.length);
  for (const { name, themes } of projectCoverCatalog) {
    assert.equal(themes.length, 4, name);
    assert.equal(new Set(themes.map(theme => theme.title)).size, themes.length);
    for (const { title, covers } of themes) {
      const labels = Object.values(covers);
      assert.equal(labels.length, 12, title);
      assert.equal(new Set(labels).size, labels.length, title);
      assert.ok(labels.every(label => label.trim()), title);
      ids.push(...Object.keys(covers));
    }
  }
  assert.deepEqual(ids.map(id => id + '.webp').sort(), files.sort());
  for (const file of files) {
    const bytes = readFileSync(new URL(file, directory));
    assert.equal(bytes.toString('ascii', 8, 16), 'WEBPVP8X', file);
    assert.ok(bytes[20] & 0x10, file + ' needs an alpha channel for light and dark surfaces');
  }
});
