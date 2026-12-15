import type { Rock } from './course.ts';
import { triggerWipeout, type BoatState } from './boat.ts';

export interface RockEvents {
  /** Index of the rock that wiped the boat out this step. */
  hit?: number;
  /** Indices of rocks passed closely (bonus) for the first time. */
  closeCalls: number[];
}

const HULL_RADIUS = 1.2;
const CLOSE_MARGIN = 3.2;

export function checkRocks(boat: BoatState, rocks: Rock[], cleared: boolean[]): RockEvents {
  const out: RockEvents = { closeCalls: [] };
  if (boat.wipeout > 0) return out;
  for (let i = 0; i < rocks.length; i++) {
    const r = rocks[i];
    const dist = Math.hypot(boat.x - r.x, boat.z - r.z);
    const hitDist = r.radius + HULL_RADIUS;
    if (dist < hitDist && boat.y < r.height) {
      if (boat.invuln <= 0) {
        triggerWipeout(boat);
        out.hit = i;
        return out;
      }
      continue;
    }
    if (!cleared[i] && dist < hitDist + CLOSE_MARGIN) {
      cleared[i] = true;
      out.closeCalls.push(i);
    }
  }
  return out;
}
