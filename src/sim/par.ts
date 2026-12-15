import { sampleWave, type WaveSet } from './waves.ts';
import { createBoat, stepBoat, FIXED_DT } from './boat.ts';
import { gateTest, stormTargetFor, type Course } from './course.ts';
import { GHOST_HZ, type Ghost, type GhostSample } from './ghost.ts';

/**
 * Deterministic autopilot run used as the default pace rival when the player has no
 * saved/friend ghost yet. Same sim and wave sampler as gameplay, so it lines up with
 * the course and finishes in a realistic time.
 */
export function makeParGhost(waves: WaveSet, course: Course): Ghost {
  const startWave = sampleWave(waves, 0, 0, 0, 0.62);
  const b = createBoat(0, 0, startWave.y + 0.45, Math.PI);
  const samples: GhostSample[] = [
    { x: b.x, y: b.y, z: b.z, yaw: b.yaw, pitch: b.pitch, roll: b.roll },
  ];
  let gi = 0;
  let t = 0;
  let storm = 0;
  let sampleTimer = 0;
  const maxT = 150;

  while (gi < course.gates.length && t < maxT) {
    const g = course.gates[gi];
    let tx = g.x - b.x;
    let tz = g.z - b.z;
    for (const rock of course.rocks) {
      const rx = rock.x - b.x;
      const rz = rock.z - b.z;
      const dist = Math.hypot(rx, rz);
      if (dist > 18 || dist < 0.01) continue;
      if (tx * rx + tz * rz < 0) continue; // rock is behind the heading
      const cross = tx * rz - tz * rx;
      const side = cross >= 0 ? 1 : -1;
      const avoid = ((18 - dist) / 18) * 0.9 * side;
      const c = Math.cos(avoid);
      const s = Math.sin(avoid);
      const nx = tx * c + tz * s;
      const nz = tz * c - tx * s;
      tx = nx;
      tz = nz;
    }
    const desired = Math.atan2(tx, tz);
    let diff = desired - b.yaw;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    const steer = Math.max(-1, Math.min(1, -diff * 2.2));
    const boost = Math.abs(diff) < 0.3 && b.boostMeter > 15;

    const target = stormTargetFor(gi, course.gates.length);
    storm += (target - storm) * Math.min(1, FIXED_DT * 2.2);
    const prev = { x: b.x, z: b.z };
    stepBoat(b, { steer, boost }, waves, t, 0.62 + 0.73 * storm, FIXED_DT);
    t += FIXED_DT;

    if (gateTest(g, prev, b, b.y)) gi++;

    sampleTimer += FIXED_DT;
    if (sampleTimer >= 1 / GHOST_HZ) {
      sampleTimer -= 1 / GHOST_HZ;
      samples.push({ x: b.x, y: b.y, z: b.z, yaw: b.yaw, pitch: b.pitch, roll: b.roll });
    }
  }
  samples.push({ x: b.x, y: b.y, z: b.z, yaw: b.yaw, pitch: b.pitch, roll: b.roll });
  return { samples, duration: t };
}
