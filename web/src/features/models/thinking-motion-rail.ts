import type { ConcreteThinkingLevel } from '../../types/model-types';

// Match the 10% margins of the illustrated rail. They also leave room for the actor at both ends.
const inset = 0.1;
const grabRadius = 0.055;

export function motionStops(levels: readonly ConcreteThinkingLevel[]) {
  return levels.map((level, index) => levels.length === 1
    ? (level === 'off' ? 0 : 1)
    : index / (levels.length - 1));
}

function railPosition(stageRatio: number) {
  return Math.min(1, Math.max(0, (stageRatio - inset) / (1 - 2 * inset)));
}

export function motionGrabOffset(stageRatio: number, position: number) {
  const delta = railPosition(stageRatio) - position;
  return Math.abs(delta) < grabRadius ? delta : 0;
}

/** The actor follows the finger continuously. Only the nearest supported level is committed. */
export function seekMotionRail(stageRatio: number, stops: readonly number[], grab: number) {
  const intervals = stops.length - 1;
  if (intervals <= 0) return { index: 0, ratio: stops[0] ?? 0 };

  const point = railPosition(stageRatio);
  // Gradually drop the grab offset at the edges so both end stops remain reachable.
  const ratio = point - grab * Math.min(1, point / grabRadius, (1 - point) / grabRadius);
  const index = Math.round(ratio * intervals);
  const distance = ratio - stops[index];
  // A light magnetic pull near each tick avoids abrupt jumps while crossing it.
  const pull = 0.19 * Math.exp(-((distance * intervals * 5.6) ** 2));
  return { index, ratio: ratio - distance * pull };
}
