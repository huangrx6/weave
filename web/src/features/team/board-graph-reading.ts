import type { AnswerGraph } from './board-answer-graph.ts';
import type { CharacterDrawing } from './board-character-drawing.ts';

export type GraphSelection = { prefix: string; key?: string; expanded?: boolean; wide?: boolean };
export type GraphRegion = {
  key: string; label: string; x: number; y: number; width: number; height: number;
};
type NodePlacement = { x: number; y: number; width: number; height: number };

// Keep a source address, never a screen index. The first caption can
// become part of a box when its bottom rule arrives a few lines later.
export function graphRegions(data: AnswerGraph | CharacterDrawing, placed: NodePlacement[]): GraphRegion[] {
  if (data.kind !== 'character') return data.nodes.map(({ id, label }, i) => {
    const { x, y, width, height } = placed[i];
    return { key: id, label, x: x - width / 2, y: y - height / 2, width, height };
  });
  const regions: GraphRegion[] = [];
  const grouped = new Map<CharacterDrawing['frames'][number], GraphRegion>();
  for (const { x, row, span, text } of data.captions) {
    const key = row + '/' + x;
    const box = data.frames.find(f => f.row < row && row < f.bottom && f.x < x && x + span <= f.right);
    if (!box) {
      regions.push({ key, label: text, x: 10 + x*10, y: 6 + row*24, width: span*10, height: 20 });
      continue;
    }
    const prior = grouped.get(box);
    if (prior) prior.label += '\n' + text;
    else {
      const region = { key, label: text, x: 15 + box.x*10, y: 16 + box.row*24,
        width: (box.right - box.x)*10, height: (box.bottom - box.row)*24 };
      grouped.set(box, region);
      regions.push(region);
    }
  }
  return regions;
}
