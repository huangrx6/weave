export type LayoutRound = { id: string; parentId?: string; sources?: string[] };
export type RoundPosition = { x: number; y: number; width: number; height: number };
export type RoundDirection = 'down' | 'right';

// A parent owns a contiguous interval across the tree. Heights come from the
// actual DOM, so opening a plan / file list never overlaps the next generation.
export function layoutRoundTree(
  rounds: readonly LayoutRound[], heights: ReadonlyMap<string, number>,
  width: number, direction: RoundDirection,
) {
  const vertical = direction === 'down';
  const gap = 32;
  const stride = vertical ? 50 : 68;
  const children = new Map<string, string[]>();
  const spans = new Map<string, number>();
  const roots: string[] = [];
  const positions = new Map<string, RoundPosition>();
  const links: { from: string; to: string; path: string; reference: boolean }[] = [];
  function connect(from: string, to: string, offset = 0) {
    const source = positions.get(from)!;
    const target = positions.get(to)!;
    const x = source.x + (vertical ? source.width / 2 : source.width);
    const y = source.y + (vertical ? source.height : source.height / 2);
    const endX = target.x + (vertical ? target.width / 2 + offset : 0);
    const endY = target.y + (vertical ? 0 : target.height / 2 + offset);
    links.push({from, to, reference: offset !== 0, path: vertical
      ? `M${x} ${y} C${x} ${y + 32} ${endX} ${endY - 32} ${endX} ${endY}`
      : `M${x} ${y} C${x + 48} ${y} ${endX - 48} ${endY} ${endX} ${endY}`});
  }
  for (const { id, parentId } of rounds) {
    const siblings = parentId && children.get(parentId);
    if (siblings) siblings.push(id);
    else roots.push(id);
    children.set(id, []);
  }
  const height = (id: string) => heights.get(id) || 260;
  const groupSize = (ids: string[]) => ids.reduce((total, id) => total + spans.get(id)! + gap, -gap);
  for (let i = rounds.length - 1; i >= 0; i--) {
    const id = rounds[i].id;
    spans.set(id, Math.max(vertical ? width : height(id), groupSize(children.get(id)!)));
  }
  let far = 0;
  const queue = [{ ids: roots, origin: 0, depth: 0, parent: '' }];
  for (let i = 0; i < queue.length; i++) {
    const { ids, depth, origin, parent } = queue[i];
    let cursor = origin;
    for (const id of ids) {
      const span = spans.get(id)!;
      const mid = cursor + span / 2;
      const x = vertical ? mid - width / 2 : depth;
      const y = vertical ? depth : mid - height(id) / 2;
      const box = { x, y, width, height: height(id) };
      positions.set(id, box);
      if (parent) connect(parent, id);
      const next = children.get(id)!;
      const end = depth + (vertical ? box.height : width);
      far = Math.max(far, end);
      if (next.length) queue.push({ ids: next, origin: mid - groupSize(next) / 2, depth: end + stride, parent: id });
      cursor += span + gap;
    }
  }
  // A reference is not a second parent. Route it in the shared gutter only
  // when the two source cards are aligned neighbours. More distant references
  // stay in the question's source list, avoiding lines through other cards.
  for (const {id, parentId, sources} of rounds) {
    if (!sources?.length || !parentId) continue;
    const parent = positions.get(parentId);
    const target = positions.get(id);
    if (!parent || !target) continue;
    for (const from of sources) {
      const source = positions.get(from);
      if (!source || from === parentId) continue;
      const sign = vertical ? Math.sign(source.x - parent.x) : Math.sign(source.y - parent.y);
      if (!sign) continue;
      if (vertical) {
        if (source.y + source.height !== parent.y + parent.height ||
            Math.abs(source.x - parent.x) !== width + gap) continue;
      } else if (source.x !== parent.x ||
        Math.max(source.y, parent.y) - Math.min(source.y + source.height, parent.y + parent.height) !== gap) continue;
      connect(from, id, sign * 24);
    }
  }
  const across = Math.max(0, groupSize(roots));
  return { positions, links, width: vertical ? across : far, height: vertical ? far : across };
}
