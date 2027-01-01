import assert from 'node:assert/strict';
import test from 'node:test';

const {
  applyWindowAppearance,
  DEFAULT_PREFERENCES,
  DEFAULT_TYPOGRAPHY,
  loadPreferences,
  matchTypographyPreset,
  normalizePreferences,
  savePreferences,
} = await import('../../web/src/shared/lib/preferences.ts');
const {
  loadStoredSessionOrder,
  loadStoredWorkspaceOrder,
  normalizeStoredSessionOrder,
} = await import('../../web/src/shared/lib/stored-ui-state.ts');
const { DEFAULT_SHORTCUTS } = await import('../../web/src/shared/lib/shortcuts.ts');

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  const writes = [];
  return {
    values,
    writes,
    getItem(key) {
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      writes.push([key, value]);
      values.set(key, value);
    },
  };
}

test('preferences validate every field and repair malformed storage once', () => {
  const storage = memoryStorage({
    'pi-studio:preferences': JSON.stringify({
      theme: 'sepia',
      palette: 'violet',
      fontSize: '17',
      terminalBackgroundMode: 'wallpaper',
      terminalCustomBackground: 'blue',
      stepDisplay: 'full',
      stepCollapse: 'never',
      showCodeView: 'false',
      gitDiffLayout: 'inline',
      gitDiffWrap: 'off',
      linkOpen: 'embedded',
      radiusStyle: 'pill',
      backgroundMedia: [],
      backgroundOpacity: null,
      backgroundBlur: 500,
      backgroundSurfaceOpacity: false,
      backgroundInsideVisibility: 'lots',
      shortcuts: { toggleLeftSidebar: 'not-a-shortcut' },
      unknown: 'drop',
    }),
  });

  const preferences = loadPreferences(storage);
  assert.deepEqual(preferences, {
    ...DEFAULT_PREFERENCES,
    backgroundBlur: 100,
  });
  assert.deepEqual(preferences.shortcuts, DEFAULT_SHORTCUTS);
  assert.equal(Object.hasOwn(preferences, 'unknown'), false);
  assert.equal(storage.writes.length, 1);

  const repaired = storage.values.get('pi-studio:preferences');
  loadPreferences(storage);
  assert.equal(storage.writes.length, 1);
  assert.equal(storage.values.get('pi-studio:preferences'), repaired);
});

test('wallpaper preserves the stored sidebar mask and projects content visibility independently', () => {
  const storage = memoryStorage();
  const properties = new Map();
  const root = {
    dataset: {},
    style: {
      setProperty: (name, value) => properties.set(name, value),
      removeProperty: (name) => properties.delete(name),
    },
  };
  for (const [mask, inside, expectedMask, expectedInside] of [
    [46, 8, '0.46', '0.08'], [46, 0, '0.46', '0'], [100, 100, '1', '1'], [-5, 200, '0', '1'],
  ]) {
    savePreferences({ ...DEFAULT_PREFERENCES, backgroundSurfaceOpacity: mask, backgroundInsideVisibility: inside }, storage);
    applyWindowAppearance(loadPreferences(storage), root);
    assert.equal(properties.get('--background-surface-opacity'), expectedMask);
    assert.equal(properties.get('--wallpaper-inside'), expectedInside);
  }
});

test('preferences recover invalid JSON and unavailable storage without throwing', () => {
  const malformed = memoryStorage({ 'pi-studio:preferences': '{bad-json' });
  assert.deepEqual(loadPreferences(malformed), DEFAULT_PREFERENCES);
  assert.equal(malformed.writes.length, 1);

  const readFailure = {
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('blocked'); },
  };
  assert.deepEqual(loadPreferences(readFailure), DEFAULT_PREFERENCES);

  const writeFailure = memoryStorage({ 'pi-studio:preferences': '{bad-json' });
  writeFailure.setItem = () => { throw new Error('quota'); };
  assert.deepEqual(loadPreferences(writeFailure), DEFAULT_PREFERENCES);
  assert.equal(writeFailure.values.get('pi-studio:preferences'), '{bad-json');
});

test('all retired accents normalize to Weave without changing other preferences', () => {
  const key = 'pi-studio:preferences';
  for (const saved of ['lime', 'ocean', 'amber', 'berry', 'jade', 'teal', 'gold', 'rose', 'slate', 'weave']) {
    const expected = 'weave';
    const previous = { ...normalizePreferences({ theme: 'dark' }), palette: saved };
    const storage = memoryStorage({ [key]: JSON.stringify(previous) });
    const preferences = loadPreferences(storage);
    assert.deepEqual(preferences, { ...previous, palette: expected });
    assert.deepEqual(JSON.parse(storage.getItem(key)), preferences);
    assert.deepEqual(loadPreferences(storage), preferences);
    assert.equal(storage.writes.length, saved === expected ? 0 : 1);
  }
});

test('saving preferences writes the same canonical object loaded next time', () => {
  const storage = memoryStorage();
  savePreferences({
    ...DEFAULT_PREFERENCES,
    theme: 'dark',
    gitDiffLayout: 'unified',
    gitDiffWrap: true,
    fontSize: 99,
    shortcuts: { ...DEFAULT_SHORTCUTS, togglePanel: 'alt+mod+j' },
  }, storage);

  const saved = JSON.parse(storage.values.get('pi-studio:preferences'));
  assert.equal(saved.theme, 'dark');
  assert.equal(saved.gitDiffLayout, 'unified');
  assert.equal(saved.gitDiffWrap, true);
  assert.equal(saved.fontSize, 20);
  assert.equal(saved.shortcuts.toggleToolWindow, 'Mod+Alt+J');
  assert.deepEqual(loadPreferences(storage), saved);
  assert.equal(storage.writes.length, 1);
});

test('legacy default chat size follows the global body size and explicit sizes survive reload', () => {
  const key = 'pi-studio:preferences';
  for (const [legacy, expected] of [[15, null], [12, 12], [13, 13], [16, 16], [20, 20]]) {
    const storage = memoryStorage({ [key]: JSON.stringify({ fontSize: legacy, terminalFontSize: 17 }) });
    const preferences = loadPreferences(storage);
    assert.equal(preferences.fontSize, expected);
    assert.equal(preferences.terminalFontSize, 17);
    assert.deepEqual(loadPreferences(storage), preferences);
    assert.equal(storage.writes.length, 1);
    savePreferences({ ...preferences, fontSize: 15 }, storage);
    assert.equal(loadPreferences(storage).fontSize, 15);
    savePreferences({ ...preferences, fontSize: 10 }, storage);
    assert.equal(loadPreferences(storage).fontSize, 10);
  }
});

test('stored UI collections reject wrong shapes, duplicates and unsafe keys', () => {
  assert.deepEqual(normalizeStoredSessionOrder({}), {});
  assert.deepEqual(normalizeStoredSessionOrder([]), {});
  assert.deepEqual(normalizeStoredSessionOrder(null), {});
  const normalized = normalizeStoredSessionOrder(Object.fromEntries([
    ['/workspace/a/', ['session-a', 'session-a', 42, 'constructor']],
    ['constructor', ['session-b']],
    ['relative', ['session-c']],
    ['/workspace/b', 'not-an-array'],
  ]));
  assert.deepEqual(normalized, {
    '/workspace/a/': ['session-a'],
  });
  assert.equal(Object.getPrototypeOf(normalized), Object.prototype);
});

test('stored UI loaders repair bad values and leave canonical values untouched', () => {
  const storage = memoryStorage({
    'pi-studio:workspace-order': JSON.stringify([
      '/workspace/a',
      '/workspace/a',
      42,
      '/workspace/b',
    ]),
    'pi-studio:session-order': JSON.stringify({
      '/workspace/a': ['session-a', 'session-a', 'constructor'],
    }),
  });

  assert.deepEqual(loadStoredWorkspaceOrder(storage), ['/workspace/a', '/workspace/b']);
  assert.deepEqual(loadStoredSessionOrder(storage), {
    '/workspace/a': ['session-a'],
  });
  assert.equal(storage.writes.length, 2);

  const writeCount = storage.writes.length;
  loadStoredWorkspaceOrder(storage);
  loadStoredSessionOrder(storage);
  assert.equal(storage.writes.length, writeCount);
});

test('missing UI state returns defaults without creating storage entries', () => {
  const storage = memoryStorage();
  assert.deepEqual(loadStoredWorkspaceOrder(storage), []);
  assert.deepEqual(loadStoredSessionOrder(storage), {});
  assert.equal(storage.writes.length, 0);
  assert.equal(storage.values.size, 0);
});

test('terminal background mode and custom hex color normalize and persist across reloads', () => {
  const storage = memoryStorage();
  savePreferences({
    ...DEFAULT_PREFERENCES,
    terminalTheme: 'tokyo-night',
    terminalBackgroundMode: 'custom',
    terminalCustomBackground: ' #1A2 ',
  }, storage);

  const loaded = loadPreferences(storage);
  assert.equal(loaded.terminalTheme, 'tokyo-night');
  assert.equal(loaded.terminalBackgroundMode, 'custom');
  assert.equal(loaded.terminalCustomBackground, '#11aa22');

  savePreferences({
    ...loaded,
    terminalBackgroundMode: 'system',
  }, storage);
  assert.equal(loadPreferences(storage).terminalBackgroundMode, 'system');
});

test('typography preferences default to 14px body, clamp safely, drop locked roles and sync CSS variables', () => {
  assert.deepEqual(DEFAULT_TYPOGRAPHY, { body: 14, code: 12, description: 11 });
  assert.equal(matchTypographyPreset(DEFAULT_TYPOGRAPHY), 'standard');
  assert.equal(matchTypographyPreset({ body: 13, code: 11, description: 11 }), 'compact');
  assert.equal(matchTypographyPreset({ body: 16, code: 13, description: 12 }), 'comfortable');
  assert.equal(matchTypographyPreset({ body: 15, code: 12, description: 11 }), null);

  const normalized = normalizePreferences({
    typography: {
      body: 30,
      code: 4,
      description: 19,
      label: 28,
      caption: 24,
      title: 40,
    },
  });
  assert.deepEqual(normalized.typography, {
    body: 18,
    code: 11,
    description: 13,
  });

  const applied = new Map();
  const root = {
    dataset: {},
    style: {
      setProperty: (name, value) => applied.set(name, value),
      removeProperty: (name) => applied.delete(name),
    },
  };
  applyWindowAppearance(normalized, root);
  assert.equal(applied.get('--text-body'), '18px');
  assert.equal(applied.get('--text-code'), '11px');
  assert.equal(applied.get('--text-description'), '13px');
  assert.equal(applied.has('--text-label'), false);
  assert.equal(applied.has('--text-caption'), false);
  assert.equal(applied.has('--text-title'), false);

  applyWindowAppearance(DEFAULT_PREFERENCES, root);
  assert.equal(applied.has('--text-body'), false);
  assert.equal(applied.has('--text-code'), false);
  assert.equal(applied.has('--text-description'), false);
  assert.equal(root.dataset.toastPosition, 'bottom-right');
});

test('toastPosition validates supported placements and syncs to root dataset', () => {
  assert.equal(DEFAULT_PREFERENCES.toastPosition, 'bottom-right');
  assert.equal(normalizePreferences({ toastPosition: 'top-right' }).toastPosition, 'top-right');
  assert.equal(normalizePreferences({ toastPosition: 'bottom-center' }).toastPosition, 'bottom-center');
  assert.equal(normalizePreferences({ toastPosition: 'top-center' }).toastPosition, 'top-center');
  assert.equal(normalizePreferences({ toastPosition: 'left-corner' }).toastPosition, 'bottom-right');

  const root = {
    dataset: {},
    style: { setProperty: () => {}, removeProperty: () => {} },
  };
  applyWindowAppearance(normalizePreferences({ toastPosition: 'top-right' }), root);
  assert.equal(root.dataset.toastPosition, 'top-right');
});

test('uiFontFamily, codeFontFamily, and uiZoom normalize safely and sync CSS variables', () => {
  assert.equal(DEFAULT_PREFERENCES.uiFontFamily, '');
  assert.equal(DEFAULT_PREFERENCES.codeFontFamily, '');
  assert.equal(DEFAULT_PREFERENCES.uiZoom, 100);

  const normalized = normalizePreferences({
    uiFontFamily: '  Geist  ',
    codeFontFamily: 'JetBrains Mono',
    uiZoom: 115,
  });
  assert.equal(normalized.uiFontFamily, 'Geist');
  assert.equal(normalized.codeFontFamily, 'JetBrains Mono');
  assert.equal(normalized.uiZoom, 115);

  assert.equal(normalizePreferences({ uiZoom: 40 }).uiZoom, 75);
  assert.equal(normalizePreferences({ uiZoom: 300 }).uiZoom, 150);

  const applied = new Map();
  const root = {
    dataset: {},
    style: {
      setProperty: (name, value) => applied.set(name, value),
      removeProperty: (name) => applied.delete(name),
    },
  };
  applyWindowAppearance(normalized, root);
  assert.match(applied.get('--font') || '', /^"Geist", /);
  assert.match(applied.get('--mono') || '', /^"JetBrains Mono", /);

  applyWindowAppearance(DEFAULT_PREFERENCES, root);
  assert.equal(applied.has('--font'), false);
  assert.equal(applied.has('--mono'), false);
});

test('liveIndicatorStyle defaults to matrix, validates values, and syncs to dataset', () => {
  assert.equal(DEFAULT_PREFERENCES.liveIndicatorStyle, 'matrix');
  for (const style of ['matrix', 'spark', 'orbit', 'bars', 'beam', 'ring']) {
    assert.equal(normalizePreferences({ liveIndicatorStyle: style }).liveIndicatorStyle, style);
  }
  assert.equal(normalizePreferences({ liveIndicatorStyle: 'invalid-style' }).liveIndicatorStyle, 'matrix');

  const root = {
    dataset: {},
    style: { setProperty: () => {}, removeProperty: () => {} },
  };
  applyWindowAppearance(normalizePreferences({ liveIndicatorStyle: 'orbit' }), root);
  assert.equal(root.dataset.liveIndicatorStyle, 'orbit');
});

test('visualStyle defaults to sculpture, validates values, and syncs to dataset', () => {
  assert.equal(DEFAULT_PREFERENCES.visualStyle, 'sculpture');
  assert.equal(normalizePreferences({ visualStyle: 'sculpture' }).visualStyle, 'sculpture');
  assert.equal(normalizePreferences({ visualStyle: 'pop3d' }).visualStyle, 'pop3d');
  assert.equal(normalizePreferences({ visualStyle: 'anime' }).visualStyle, 'sculpture');

  const root = {
    dataset: {},
    style: { setProperty: () => {}, removeProperty: () => {} },
  };
  applyWindowAppearance(normalizePreferences({ visualStyle: 'pop3d' }), root);
  assert.equal(root.dataset.visualStyle, 'pop3d');
  applyWindowAppearance(DEFAULT_PREFERENCES, root);
  assert.equal(root.dataset.visualStyle, 'sculpture');
});

test('motion suites round-trip as one preference and preserve all custom effects when switching back', () => {
  const custom = { liveIndicatorStyle: 'orbit', celebrationStyle: 'none', composerAtmosphere: 'snow',
    thinkingSliderStyle: 'drops', reducedMotion: true };
  const storage = memoryStorage({ 'pi-studio:preferences': JSON.stringify(custom) });
  let current = loadPreferences(storage);
  assert.equal(current.motionSuite, 'custom');
  assert.equal(normalizePreferences({ motionSuite: 'unrecognized' }).motionSuite, 'custom');
  const root = { dataset: {}, style: { setProperty() {}, removeProperty() {} } };
  for (const motionSuite of ['sakura', 'pikachu', 'gojo', 'custom']) {
    assert.ok(savePreferences({ ...current, motionSuite }, storage));
    current = loadPreferences(storage);
    applyWindowAppearance(current, root);
    assert.equal(current.motionSuite, motionSuite);
    assert.equal(root.dataset.motionSuite, motionSuite);
    for (const [key, value] of Object.entries(custom)) assert.equal(current[key], value);
  }
});

test('confirmation effects preserve existing celebrations, including opt-out across restart', () => {
  assert.equal(DEFAULT_PREFERENCES.celebrationStyle, 'confetti');
  assert.equal(normalizePreferences({ celebrationStyle: 'invalid' }).celebrationStyle, 'confetti');
  let raw;
  const storage = { setItem: (_, value) => { raw = value; }, getItem: () => raw };
  assert.equal(normalizePreferences({ celebrationStyle: 'ripple' }).celebrationStyle, 'comets');
  for (const celebrationStyle of ['none', 'confetti', 'sparkles', 'comets', 'petals', 'pixels']) {
    const prefs = normalizePreferences({ celebrationStyle, reducedMotion: true, liveIndicatorStyle: 'orbit',
      thinkingSliderStyle: 'drops', composerAtmosphere: 'leaves' });
    assert.equal(savePreferences(prefs, storage), true);
    const saved = loadPreferences(storage);
    assert.equal(saved.celebrationStyle, celebrationStyle);
    assert.equal(saved.composerAtmosphere, 'leaves');
    assert.equal(saved.thinkingSliderStyle, 'drops');
    assert.equal(saved.liveIndicatorStyle, 'orbit');
    assert.equal(saved.reducedMotion, true);
  }
});

test('composerAtmosphere defaults to off, validates styles, and syncs to dataset', () => {
  assert.equal(DEFAULT_PREFERENCES.composerAtmosphere, 'off');
  for (const style of ['off', 'silk', 'stars', 'snow', 'sakura', 'rain', 'leaves', 'meteors']) {
    assert.equal(normalizePreferences({ composerAtmosphere: style }).composerAtmosphere, style);
  }
  for (const retired of ['unknown', 'aurora', 'fireflies']) {
    assert.equal(normalizePreferences({ composerAtmosphere: retired }).composerAtmosphere, 'off');
  }

  const root = {
    dataset: {},
    style: { setProperty: () => {}, removeProperty: () => {} },
  };
  applyWindowAppearance(normalizePreferences({ composerAtmosphere: 'sakura' }), root);
  assert.equal(root.dataset.composerAtmosphere, 'sakura');
  applyWindowAppearance(normalizePreferences({ composerAtmosphere: 'off' }), root);
  assert.equal(root.dataset.composerAtmosphere, 'off');
});

test('reducedMotion defaults cleanly, validates, and syncs to dataset', () => {
  assert.equal(DEFAULT_PREFERENCES.reducedMotion, false);
  assert.equal(normalizePreferences({ reducedMotion: true }).reducedMotion, true);
  assert.equal(normalizePreferences({ reducedMotion: 'yes' }).reducedMotion, false);

  const root = {
    dataset: {},
    style: { setProperty: () => {}, removeProperty: () => {} },
  };
  applyWindowAppearance(normalizePreferences({ reducedMotion: true }), root);
  assert.equal(root.dataset.reducedMotion, 'true');
  applyWindowAppearance(DEFAULT_PREFERENCES, root);
  assert.equal(root.dataset.reducedMotion, 'false');
});

test('retired inspector settings do not affect conversation display preferences', () => {
  const recovered = normalizePreferences({ inspectorDefaultMode: 'expanded', stepDisplay: 'detailed', stepCollapse: 'manual' });
  assert.equal(Object.hasOwn(recovered, 'inspectorDefaultMode'), false);
  assert.equal(recovered.stepDisplay, 'detailed');
  assert.equal(recovered.stepCollapse, 'manual');
});
