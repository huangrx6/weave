export type SplitArea = { width: number; height: number; tree: boolean; inspector: boolean };
export type PaneName = 'tree' | 'inspector' | 'output';
export type StudioSizes = Record<PaneName, number> & { lastSide: 'tree' | 'inspector' };
export const defaultSizes: StudioSizes = { tree: 220, inspector: 310, output: 150, lastSide: 'tree' };
const treeMin = 180, treeMax = 420, inspectorMin = 240, inspectorMax = 520, sourceMin = 400;

export function parseStudioSizes(raw: string | null): StudioSizes {
  try {
    const data = JSON.parse(raw ?? 'null');
    const read = (name: PaneName, min: number, max: number) => {
      const value = data?.[name];
      return Number.isSafeInteger(value) && value >= min && value <= max ? value : defaultSizes[name];
    };
    return {
      tree: read('tree', treeMin, treeMax),
      inspector: read('inspector', inspectorMin, inspectorMax),
      output: read('output', 96, Number.MAX_SAFE_INTEGER),
      lastSide: data?.lastSide === 'inspector' ? 'inspector' : 'tree',
    };
  } catch { return defaultSizes; }
}

export function withSize(saved: StudioSizes, name: PaneName, value: number): StudioSizes {
  return { ...saved, [name]: value, lastSide: name === 'output' ? saved.lastSide : name };
}

function range(preferred: number, min: number, max: number, floating = false) {
  return { size: Math.min(max, Math.max(min, preferred)), min, max, floating };
}

// Layout is a projection of user preferences. Resizing the window, opening
// another pane or collapsing the navigation rail must never rewrite them.
export function studioSplits(area: SplitArea, preferred = defaultSizes) {
  const width = Math.max(0, Math.floor(area.width));
  const height = Math.max(0, Math.floor(area.height));
  const room = width - sourceMin;
  const treeFloats = room < treeMin + (area.inspector ? inspectorMin : 0);
  const inspectorFloats = room < inspectorMin;
  const both = area.tree && !treeFloats && area.inspector;
  const tree = range(preferred.tree, Math.min(treeMin, width), Math.min(treeMax,
    treeFloats ? width : room - (both ? inspectorMin : 0)), treeFloats);
  const inspector = range(preferred.inspector, Math.min(inspectorMin, width), Math.min(inspectorMax,
    inspectorFloats ? width : room - (both ? treeMin : 0)), inspectorFloats);
  // A constrained layout gives the pane being dragged priority. The other
  // pane can yield space down to its minimum without losing its saved width.
  if (both && tree.size + inspector.size > room) {
    if (preferred.lastSide === 'inspector') tree.size = room - inspector.size;
    else inspector.size = room - tree.size;
  }
  const min = Math.min(96, Math.floor(height / 2));
  const output = range(preferred.output, min, Math.max(min, Math.min(Math.floor(height * 7 / 10), height - 180)));
  return { tree, inspector, output };
}
