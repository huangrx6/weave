// Run against a local development checkout of the Excalidraw plugin.
// Only the JSON returned by its tool enters the isolated Electron process.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

if (!process.argv[2]) throw Error('Pass the path of the local packages/excalidraw directory');
const extension = resolve(process.argv[2], 'extension');
const { activate } = await import(pathToFileURL(join(extension, 'extension.mjs')));
const out = fileURLToPath(new URL('../../.qa/', import.meta.url));
await mkdir(out, { recursive: true });
const root = await mkdtemp(join(out, 'layout-'));
let app, plugin;
try {
  plugin = activate({ dataDirectory: root });
  const draw = plugin.durableExtension.tools.find(tool => tool.name === 'excalidraw_draw');
  const scenes = [];
  for (const type of ['architecture', 'dependency', 'flow', 'state', 'sequence', 'network', 'mindmap']) {
    const file = join(extension, 'skills/diagram-authoring/examples', type, 'source.diagram.json');
    const spec = JSON.parse(await readFile(file, 'utf8'));
    const reply = await draw.execute({ spec, includeLayoutScene: true }, {}, {});
    const { layoutScene } = JSON.parse(reply.output[0].text);
    assert.equal(layoutScene.type, type);
    assert.equal(layoutScene.nodes.length, spec.nodes.length);
    assert.equal(layoutScene.edges.length, spec.edges.length);
    scenes.push(layoutScene);
  }
  ({ app } = await launchTestDesktop(root, join(root, 'profile'), 1280, 800));
  const boards = await app.evaluate(({ app }, inputs) => {
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const { sceneFromArtifact } = load('./electron/main/domains/team/board-records.cjs');
    return inputs.map(scene => sceneFromArtifact({ kind: 'canvas', bodyText: JSON.stringify(scene) }, { allowMissingImages: true }));
  }, scenes);
  scenes.forEach(({ type, nodes, edges }, index) => {
    const board = boards[index];
    assert.equal(board?.kind, 'canvas', type);
    assert.equal(board.version, 2);
    assert.equal(board.elements.filter(e => e.kind === 'arrow').length, edges.length, type);
    assert.equal(board.elements.filter(e => e.kind === 'box').length, nodes.length, type);
    console.log(type, nodes.length, 'nodes,', edges.length, 'edges');
  });
} finally {
  await app?.close();
  await plugin?.cleanup?.();
  await rm(root, { recursive: true, force: true });
}
