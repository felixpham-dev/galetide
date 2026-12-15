import assert from 'node:assert/strict';
import { mulberry32, hashSeed, dailySeed } from '../src/sim/rng.ts';
import {
  makeWaveSet,
  makeOneWaveSet,
  makeDuelWaveSet,
  sampleWave,
  WAVE_COUNT,
  G,
  type WaveSet,
} from '../src/sim/waves.ts';
import { makeSurf, stepSurf, SURF_FIXED_DT } from '../src/sim/surf.ts';
import {
  makeDuel,
  stepDuel,
  solveBallistic,
  pickFireSide,
  bearingTo,
  DUEL_FIXED_DT,
  ARENA_RADIUS,
  BROADSIDE_RELOAD,
  SHELL_SPEED,
  SHIP_SPEED_MAX,
  SINK_TIME,
  wrapAngle,
  type DuelState,
} from '../src/sim/duel.ts';
import { makeCourse, gateTest, gateCrossing, stormTargetFor, GATE_COUNT } from '../src/sim/course.ts';
import { createBoat, stepBoat, FIXED_DT, type BoatState } from '../src/sim/boat.ts';
import {
  packGhost,
  unpackGhost,
  ghostAt,
  ghostGateSplits,
  encodeGhost,
  decodeGhost,
  GHOST_HZ,
  type GhostSample,
} from '../src/sim/ghost.ts';
import { makeParGhost } from '../src/sim/par.ts';
import { checkRocks } from '../src/sim/hazards.ts';

let checks = 0;
function ok(cond: boolean, msg: string): void {
  assert.ok(cond, msg);
  checks++;
}
function approx(a: number, b: number, eps: number, msg: string): void {
  assert.ok(Math.abs(a - b) <= eps, `${msg} (${a} vs ${b}, eps ${eps})`);
  checks++;
}

// --- rng ---
{
  const a = mulberry32(42);
  const b = mulberry32(42);
  const seqA = [a(), a(), a()];
  const seqB = [b(), b(), b()];
  assert.deepEqual(seqA, seqB);
  ok(seqA.every((v) => v >= 0 && v < 1), 'mulberry32 in [0,1)');
  ok(hashSeed('galetide') !== hashSeed('galetide!'), 'hashSeed differs');
  const d = dailySeed(new Date(Date.UTC(2026, 11, 15, 23, 59)));
  ok(d === 20261215, `dailySeed UTC (${d})`);
}

// --- waves ---
{
  const set: WaveSet = makeWaveSet(20261215);
  ok(set.dx.length === WAVE_COUNT && set.q.length === WAVE_COUNT, 'wave arrays sized');
  const dirLen = Math.hypot(set.dx[0], set.dz[0]);
  approx(dirLen, 1, 1e-5, 'wave direction unit');
  let chop = 0;
  for (let i = 0; i < WAVE_COUNT; i++) {
    chop += set.q[i] * set.wl[i] * 0 + set.q[i] * ((2 * Math.PI) / set.wl[i]) * set.amp[i];
    ok(set.wl[i] > 0 && set.amp[i] > 0 && set.q[i] > 0, 'wave params positive');
  }
  ok(chop < 1, `sum Q*k*A < 1 (${chop.toFixed(3)})`);

  let maxAmp = 0;
  for (let i = 0; i < WAVE_COUNT; i++) maxAmp += set.amp[i];
  const s1 = sampleWave(set, 12.5, -40.2, 3.7, 1.0);
  const s2 = sampleWave(set, 12.5, -40.2, 3.7, 1.0);
  approx(s1.y, s2.y, 1e-9, 'wave sample deterministic');
  ok(Number.isFinite(s1.y) && Number.isFinite(s1.nx) && Number.isFinite(s1.nz), 'sample finite');
  approx(Math.hypot(s1.nx, s1.ny, s1.nz), 1, 1e-6, 'normal unit length');
  ok(s1.ny > 0.5, 'normal points up');
  ok(Math.abs(s1.y) <= maxAmp + 0.01, 'wave height bounded by amplitude sum');
  const sScaled = sampleWave(set, 12.5, -40.2, 3.7, 2.0);
  ok(Number.isFinite(sScaled.y) && Math.abs(sScaled.y) <= maxAmp * 2 + 0.01, 'scaled wave bounded');
  ok(Math.abs(sScaled.y - s1.y) > 0.05, 'storm scale changes height');
  const sTime = sampleWave(set, 12.5, -40.2, 4.7, 1.0);
  ok(Math.abs(sTime.y - s1.y) > 1e-4, 'wave evolves with time');
  // Continuity: small step should not jump the surface.
  const sNear = sampleWave(set, 12.6, -40.2, 3.7, 1.0);
  ok(Math.abs(sNear.y - s1.y) < 1.5, 'wave surface continuous');
  ok(G > 9 && G < 10, 'gravity sane');
}

// --- course ---
{
  const c1 = makeCourse(20261215);
  const c2 = makeCourse(20261215);
  ok(c1.gates.length === GATE_COUNT, 'gate count');
  ok(c1.gates.every((g, i) => g.index === i), 'gate indices');
  ok(
    c1.gates.every((g, i) => g.x === c2.gates[i].x && g.z === c2.gates[i].z && g.yaw === c2.gates[i].yaw),
    'course deterministic from seed',
  );
  const c3 = makeCourse(20261216);
  ok(c1.gates[0].x !== c3.gates[0].x || c1.gates[0].z !== c3.gates[0].z, 'course varies by seed');
  const g = c1.gates[0];
  const fx = Math.sin(g.yaw);
  const fz = Math.cos(g.yaw);
  const behind = { x: g.x - fx * 10, z: g.z - fz * 10 };
  const through = { x: g.x + fx * 10, z: g.z + fz * 10 };
  ok(gateTest(g, behind, through) === 'pass', 'gate pass through center');
  const offsetX = -fz * 12;
  const offsetZ = fx * 12;
  ok(
    gateTest(g, { x: behind.x + offsetX, z: behind.z + offsetZ }, { x: through.x + offsetX, z: through.z + offsetZ }) ===
      'miss',
    'gate miss when far off-center',
  );
  ok(gateTest(g, through, behind) === null, 'gate ignores reverse crossing');
  const nearX = -fz * 5.2;
  const nearZ = fx * 5.2;
  const near = gateCrossing(
    g,
    { x: behind.x + nearX, z: behind.z + nearZ },
    { x: through.x + nearX, z: through.z + nearZ },
  );
  ok(near !== null && near.result === 'pass', 'near-miss crossing passes');
  if (near) approx(near.lateral, 5.2, 0.01, 'crossing reports lateral offset');

  ok(c1.gates[3].kind === 'crest' && c1.gates[7].kind === 'crest', 'crest gates placed');
  ok(c1.gates[1].kind === 'narrow' && c1.gates[1].radius < g.radius, 'narrow gates placed');
  ok(c1.gates[3].y > g.y, 'crest gate sits higher');
  const crest = c1.gates[3];
  const cfx = Math.sin(crest.yaw);
  const cfz = Math.cos(crest.yaw);
  const cb = { x: crest.x - cfx * 8, z: crest.z - cfz * 8 };
  const ca = { x: crest.x + cfx * 8, z: crest.z + cfz * 8 };
  ok(gateTest(crest, cb, ca, 0) === 'miss', 'crest gate rejects low crossing');
  ok(gateTest(crest, cb, ca, 20) === 'pass', 'crest gate accepts high crossing');

  ok(stormTargetFor(0, 12) === 0, 'storm starts calm');
  ok(stormTargetFor(3, 12) >= 0.5, 'squall beat at gate 3');
  ok(stormTargetFor(6, 12) >= 0.8, 'rogue beat at gate 6');
  ok(stormTargetFor(9, 12) === 1, 'tempest beat at gate 9');

  // Hazards: deterministic rocks clear of gates and the start line.
  ok(c1.rocks.length >= 8, `rocks placed (${c1.rocks.length})`);
  ok(
    c1.rocks.every((r, i) => r.x === c2.rocks[i].x && r.z === c2.rocks[i].z && r.radius === c2.rocks[i].radius),
    'rocks deterministic from seed',
  );
  for (const r of c1.rocks) {
    ok(Math.hypot(r.x, r.z) > 28, 'rock not on start line');
    ok(r.radius >= 2 && r.height >= 3, 'rock sizes sane');
    for (const gate of c1.gates) {
      ok(Math.hypot(r.x - gate.x, r.z - gate.z) > gate.radius + r.radius + 3, 'rock clear of gate');
    }
  }
}

// --- hazard collisions ---
{
  const rocks = [{ x: 100, z: 0, radius: 2.5, height: 4 }];
  const cleared = [false];
  const b = createBoat(100, 0, 1, 0);
  const hitEv = checkRocks(b, rocks, cleared);
  ok(hitEv.hit === 0, 'rock collision reported');
  ok(b.wipeout > 0 && b.airTime === 0, 'rock collision wipes out');

  const bHigh = createBoat(100, 0, 6, 0);
  const highEv = checkRocks(bHigh, rocks, [false]);
  ok(highEv.hit === undefined, 'jumping above rock clears it');
  ok(bHigh.wipeout === 0, 'airborne boat not wiped out');

  const bNear = createBoat(100 + 2.5 + 1.2 + 1.5, 0, 1, 0);
  const nearEv = checkRocks(bNear, rocks, cleared);
  ok(nearEv.closeCalls.includes(0), 'close call awarded');
  ok(cleared[0] === true, 'close call marked cleared');
  const again = checkRocks(bNear, rocks, cleared);
  ok(again.closeCalls.length === 0, 'close call awarded once per rock');

  const bInv = createBoat(100, 0, 1, 0);
  bInv.invuln = 1;
  const invEv = checkRocks(bInv, rocks, [false]);
  ok(invEv.hit === undefined && bInv.wipeout === 0, 'invulnerable boat ignores rocks');
}

// --- par ghost ---
{
  const waves = makeWaveSet(20261215);
  const course = makeCourse(20261215);
  const par = makeParGhost(waves, course);
  ok(par.duration > 30 && par.duration < 90, `par ghost finishes in range (${par.duration.toFixed(1)}s)`);
  ok(par.samples.length > 30 * GHOST_HZ, 'par ghost has samples');
  const splits = ghostGateSplits(par, course.gates);
  ok(splits.every((s) => s !== null), 'par ghost crosses all gates');
  for (let i = 1; i < splits.length; i++) {
    ok((splits[i] as number) > (splits[i - 1] as number), 'par splits increase');
  }
}

// --- boat ---
{
  const waves = makeWaveSet(20261215);
  const b: BoatState = createBoat(0, 0, 0.45, Math.PI);
  let wiped = false;
  let landed = false;
  let maxSpeed = 0;
  for (let i = 0; i < 600; i++) {
    const ev = stepBoat(b, { steer: 0, boost: false }, waves, i * FIXED_DT, 0.62, FIXED_DT);
    if (ev.wipedOut) wiped = true;
    if (ev.landed) landed = true;
    maxSpeed = Math.max(maxSpeed, b.speed);
    assert.ok(Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.z), 'boat finite');
  }
  ok(b.speed > 8, `boat accelerates (${b.speed.toFixed(1)} m/s)`);
  ok(Math.abs(b.z) > 30, 'boat moves forward');
  ok(Number.isFinite(b.pitch) && Math.abs(b.pitch) < 1.2, 'boat pitch bounded');

  // Boost drains meter and reaches higher speed.
  const b2 = createBoat(0, 0, 0.45, Math.PI);
  const before = b2.boostMeter;
  for (let i = 0; i < 300; i++) {
    stepBoat(b2, { steer: 0, boost: true }, waves, i * FIXED_DT, 0.62, FIXED_DT);
  }
  ok(b2.boostMeter < before, 'boost drains meter');
  ok(b2.speed > b.speed, `boost is faster (${b2.speed.toFixed(1)} vs ${b.speed.toFixed(1)})`);

  // Steering rotates heading.
  const b3 = createBoat(0, 0, 0.45, Math.PI);
  for (let i = 0; i < 120; i++) {
    stepBoat(b3, { steer: 1, boost: false }, waves, i * FIXED_DT, 0.62, FIXED_DT);
  }
  ok(b3.yaw < Math.PI - 0.2, 'positive steer turns right (yaw decreases)');

  // Wipeout locks input and recovers.
  const b4 = createBoat(0, 0, 0.45, Math.PI);
  b4.wipeout = 0.05;
  let sawRecover = false;
  for (let i = 0; i < 120; i++) {
    const ev = stepBoat(b4, { steer: 1, boost: true }, waves, i * FIXED_DT, 0.62, FIXED_DT);
    if (ev.recovered) sawRecover = true;
  }
  ok(sawRecover, 'wipeout recovers');
  ok(b4.wipeout === 0 && b4.invuln >= 0, 'boat active after recovery');
  ok(!b4.airborne && Number.isFinite(b4.y), 'boat floating after recovery');
  void wiped;
  void landed;
  void maxSpeed;

  // Landing events expose slope + perfect flag.
  let sawLanding = false;
  for (const seed of [12345, 999, 20261215]) {
    const w2 = makeWaveSet(seed);
    const b5 = createBoat(0, 0, 0.45, Math.PI);
    for (let i = 0; i < 900 && !sawLanding; i++) {
      const ev = stepBoat(b5, { steer: 0, boost: true }, w2, i * FIXED_DT, 1.1, FIXED_DT);
      if (ev.landed) {
        ok(typeof ev.landed.perfect === 'boolean', 'landing perfect flag');
        ok(Number.isFinite(ev.landed.slope), 'landing slope finite');
        sawLanding = true;
      }
    }
    if (sawLanding) break;
  }
  ok(sawLanding, 'sim produces a landing');

  // Manual throttle: no throttle means no acceleration; brake sheds speed.
  const b6 = createBoat(0, 0, 0.45, Math.PI);
  for (let i = 0; i < 120; i++) {
    stepBoat(b6, { steer: 0, boost: false, throttle: 0 }, waves, i * FIXED_DT, 0.62, FIXED_DT);
  }
  ok(Math.abs(b6.speed) < 0.5, `zero throttle coasts (${b6.speed.toFixed(2)})`);
  const b7 = createBoat(0, 0, 0.45, Math.PI);
  for (let i = 0; i < 240; i++) {
    stepBoat(b7, { steer: 0, boost: false }, waves, i * FIXED_DT, 0.62, FIXED_DT);
  }
  const preBrake = b7.speed;
  for (let i = 0; i < 45; i++) {
    stepBoat(b7, { steer: 0, boost: false, brake: true }, waves, (240 + i) * FIXED_DT, 0.62, FIXED_DT);
  }
  ok(b7.speed < preBrake * 0.5, `brake sheds speed (${preBrake.toFixed(1)} → ${b7.speed.toFixed(1)})`);

  // Extreme boost triggers from a full surge meter and outruns normal throttle.
  const b8 = createBoat(0, 0, 0.45, Math.PI);
  const b9 = createBoat(0, 0, 0.45, Math.PI);
  b8.surge = 100;
  const exEv = stepBoat(b8, { steer: 0, boost: false, extreme: true }, waves, 0, 0.62, FIXED_DT);
  ok(exEv.extremeStarted === true, 'extreme boost starts when surge full');
  ok(b8.surge === 0 && b8.surgeTimer > 0, 'extreme consumes surge and runs timer');
  for (let i = 0; i < 90; i++) {
    stepBoat(b8, { steer: 0, boost: false }, waves, i * FIXED_DT, 0.62, FIXED_DT);
    stepBoat(b9, { steer: 0, boost: false }, waves, i * FIXED_DT, 0.62, FIXED_DT);
  }
  ok(b8.speed > b9.speed * 1.15, `extreme boost is faster (${b8.speed.toFixed(1)} vs ${b9.speed.toFixed(1)})`);
  const b10 = createBoat(0, 0, 0.45, Math.PI);
  b10.surge = 60;
  const noEx = stepBoat(b10, { steer: 0, boost: false, extreme: true }, waves, 0, 0.62, FIXED_DT);
  ok(noEx.extremeStarted === undefined && b10.surge >= 60, 'extreme needs full meter');

  // Perfect launch: boost press shortly after leaving the water pops the boat.
  const b11 = createBoat(0, 0, 10, Math.PI);
  b11.airborne = true;
  b11.speed = 14;
  const surgeBefore = b11.surge;
  const popEv = stepBoat(
    b11,
    { steer: 0, boost: false, boostPressed: true, throttle: 1 },
    waves,
    0,
    0.62,
    FIXED_DT,
  );
  ok(popEv.perfectLaunch === true, 'perfect launch fires on early air boost press');
  ok(b11.surge > surgeBefore, 'perfect launch charges surge');
  ok(b11.airPopped === true, 'perfect launch only fires once per jump');
  const popAgain = stepBoat(
    b11,
    { steer: 0, boost: false, boostPressed: true, throttle: 1 },
    waves,
    0,
    0.62,
    FIXED_DT,
  );
  ok(popAgain.perfectLaunch === undefined, 'perfect launch cannot repeat in same jump');
}

// --- ghost ---
{
  const samples: GhostSample[] = [];
  for (let i = 0; i < 60; i++) {
    samples.push({
      x: i * 3.25 - 87.6,
      y: 1.2 + Math.sin(i) * 2,
      z: -i * 4.1 + 33.3,
      yaw: -Math.PI + i * 0.05,
      pitch: 0.12 * Math.sin(i * 0.4),
      roll: 0.2 * Math.cos(i * 0.3),
    });
  }
  const packed = packGhost(samples);
  ok(packed.length === samples.length * 9, 'ghost packed length');
  const back = unpackGhost(packed);
  ok(back.length === samples.length, 'ghost unpacked length');
  for (let i = 0; i < samples.length; i++) {
    approx(back[i].x, samples[i].x, 0.3, 'ghost x precision');
    approx(back[i].y, samples[i].y, 0.021, 'ghost y precision');
    approx(back[i].z, samples[i].z, 0.3, 'ghost z precision');
    approx(back[i].yaw, samples[i].yaw, 0.02, 'ghost yaw precision');
  }

  const duration = (samples.length - 1) / GHOST_HZ;
  const ghost = { samples: back, duration };
  const mid = ghostAt(ghost, 0.1);
  ok(mid !== null, 'ghostAt returns sample');
  if (mid) approx(mid.x, (back[0].x + back[1].x) / 2, 0.11, 'ghost interpolation midpoint');
  ok(ghostAt(ghost, duration + 1) === null, 'ghost hidden after finish');

  const code = await encodeGhost(samples, duration);
  ok(code.startsWith('v2'), 'ghost code versioned');
  const decoded = await decodeGhost(code);
  ok(decoded !== null, 'ghost code decodes');
  if (decoded) {
    approx(decoded.duration, duration, 0.011, 'ghost duration round-trip');
    ok(decoded.samples.length === samples.length, 'ghost sample count preserved');
    approx(decoded.samples[10].x, samples[10].x, 0.3, 'ghost x round-trip');
    approx(decoded.samples[10].yaw, samples[10].yaw, 0.02, 'ghost yaw round-trip');
  }
  ok((await decodeGhost('v2z.bad.!!!')) === null, 'rejects malformed code');
  ok((await decodeGhost('hello')) === null, 'rejects garbage');

  // A full-length run should stay compact enough for a URL fragment.
  const long: GhostSample[] = [];
  for (let i = 0; i < 90 * GHOST_HZ; i++) {
    const t = i / GHOST_HZ;
    long.push({
      x: Math.sin(t * 0.25) * 40,
      y: 1.5 + Math.sin(t * 1.2) * 2,
      z: -t * 9,
      yaw: Math.PI + Math.sin(t * 0.35) * 0.5,
      pitch: Math.sin(t * 1.0) * 0.2,
      roll: Math.cos(t * 1.0) * 0.2,
    });
  }
  const longCode = await encodeGhost(long, 90);
  ok(longCode.length < 4000, `90 s ghost code compact (${longCode.length} chars)`);
}

// --- ONE WAVE surf mode ---
{
  const waves = makeOneWaveSet(20261215);
  let chop = 0;
  for (let i = 0; i < WAVE_COUNT; i++) {
    chop += setChop(waves.q[i], waves.wl[i], waves.amp[i]);
    ok(waves.wl[i] > 0 && waves.amp[i] > 0 && waves.q[i] > 0, 'surf wave params positive');
  }
  ok(chop < 1, `surf chop sum < 1 (${chop.toFixed(3)})`);
  ok(waves.dz[0] < -0.9, 'surf dominant swell rolls in from ahead');
  const sv = sampleWave(waves, 0, 12, 3, 0.9);
  ok(Number.isFinite(sv.y) && Math.abs(sv.ny) > 0.3, 'surf wave sample finite');

  function setChop(q: number, wl: number, amp: number): number {
    return q * ((2 * Math.PI) / wl) * amp;
  }

  // Idle run gets swallowed by the closeout.
  const idle = makeSurf(waves, 20261215);
  for (let i = 0; i < 60 * 60 && !idle.dead; i++) stepSurf(idle, false, waves, SURF_FIXED_DT);
  ok(idle.dead && idle.deadReason === 'closeout', 'idle surfer swallowed by closeout');
  ok(idle.z > 50 && idle.z < 400, `idle run distance reasonable (${idle.z.toFixed(0)}m)`);

  // Pump bot (tuck downhill, release at the crest) outruns coasting and pops.
  let hold = false;
  let pops = 0;
  let maxMult = 1;
  const pump = makeSurf(waves, 20261215);
  for (let i = 0; i < 60 * 80 && !pump.dead; i++) {
    const c = sampleWave(waves, pump.x, pump.z, pump.t, pump.ampScale);
    const dhdz = -c.nz / Math.max(c.ny, 0.25);
    const downhill = -dhdz;
    if (!pump.airborne) {
      if (hold) {
        if (downhill < -0.02 && pump.charge > 0.25) hold = false;
      } else if (downhill > 0.02) {
        hold = true;
      }
    } else {
      hold = pump.vy > 0 && pump.charge > 0.1;
    }
    const ev = stepSurf(pump, hold, waves, SURF_FIXED_DT);
    if (ev.pop !== undefined) {
      pops++;
      hold = false;
    }
    maxMult = Math.max(maxMult, pump.mult);
    ok(Number.isFinite(pump.y) && Number.isFinite(pump.speed), 'surf state finite');
  }
  ok(pops >= 3, `pumping triggers pops (${pops})`);
  ok(pump.z > idle.z * 1.5, `pumping outruns coasting (${pump.z.toFixed(0)} vs ${idle.z.toFixed(0)})`);
  ok(pump.score > idle.score * 1.5, 'pumping scores higher');
  ok(pump.pocketTime > 1, 'pocket time accrues');
  ok(maxMult > 1, 'multiplier grows');

  // Hold charges, release pops upward.
  const popState = makeSurf(waves, 20261215);
  popState.speed = 16;
  let sawPop = false;
  for (let i = 0; i < 45; i++) {
    const ev = stepSurf(popState, true, waves, SURF_FIXED_DT);
    if (ev.pop !== undefined) sawPop = true;
  }
  ok(popState.charge > 0.3 && !popState.airborne, 'holding builds charge');
  const relEv = stepSurf(popState, false, waves, SURF_FIXED_DT);
  ok(relEv.pop !== undefined && relEv.pop > 0.3, 'releasing pops off the face');
  let sawAir = false;
  for (let i = 0; i < 30; i++) {
    stepSurf(popState, false, waves, SURF_FIXED_DT);
    if (popState.airborne) sawAir = true;
  }
  ok(sawAir, 'pop lifts the boat into the air');
  void sawPop;

  // Low buoy collects on the surface; high ring needs height.
  const lowScope = makeSurf(waves, 20261215);
  lowScope.wallZ = -1000;
  const firstLow = lowScope.marks.find((m) => m.kind === 'low')!;
  lowScope.z = firstLow.z - 1;
  lowScope.y = sampleWave(waves, 0, lowScope.z, lowScope.t, lowScope.ampScale).y + 0.45;
  lowScope.airborne = false;
  const lowEv = stepSurf(lowScope, false, waves, SURF_FIXED_DT);
  ok(lowEv.buoy === 'low' && firstLow.collected, 'low buoy collected on the surface');

  const highScope = makeSurf(waves, 20261215);
  highScope.wallZ = -1000;
  const firstHigh = highScope.marks.find((m) => m.kind === 'high')!;
  highScope.z = firstHigh.z - 1;
  highScope.y = 1.0;
  highScope.airborne = true;
  highScope.vy = 0;
  const lowPass = stepSurf(highScope, false, waves, SURF_FIXED_DT);
  ok(lowPass.buoy === undefined && !firstHigh.collected, 'high ring missed from low height');
  highScope.y = 4.0;
  highScope.airborne = true;
  highScope.vy = 0;
  const highPass = stepSurf(highScope, false, waves, SURF_FIXED_DT);
  ok(highPass.buoy === 'high' && firstHigh.collected, 'high ring collected when airborne high');

  // Hard landing wipes out.
  const crash = makeSurf(waves, 20261215);
  crash.wallZ = -1000;
  crash.airborne = true;
  crash.y = 12;
  crash.vy = -16;
  crash.speed = 16;
  crash.pitch = 0;
  let crashed = false;
  for (let i = 0; i < 120 && !crashed; i++) {
    const ev = stepSurf(crash, false, waves, SURF_FIXED_DT);
    if (ev.landed && !ev.landed.clean) crashed = true;
  }
  ok(crashed && crash.dead && crash.deadReason === 'wipeout', 'hard landing wipes out');

  // Determinism: same seed + same inputs => same state.
  const a = makeSurf(waves, 777);
  const b = makeSurf(waves, 777);
  for (let i = 0; i < 120; i++) {
    const h = i % 40 < 18;
    stepSurf(a, h, waves, SURF_FIXED_DT);
    stepSurf(b, h, waves, SURF_FIXED_DT);
  }
  approx(a.z, b.z, 1e-9, 'surf deterministic z');
  approx(a.score, b.score, 1e-9, 'surf deterministic score');
  approx(a.y, b.y, 1e-9, 'surf deterministic y');
}

// --- duel waves ---
{
  const dw = makeDuelWaveSet(20261215);
  const dw2 = makeDuelWaveSet(20261215);
  let chop = 0;
  for (let i = 0; i < WAVE_COUNT; i++) {
    chop += dw.q[i] * ((2 * Math.PI) / dw.wl[i]) * dw.amp[i];
    ok(
      dw.wl[i] === dw2.wl[i] && dw.amp[i] === dw2.amp[i] && dw.phase[i] === dw2.phase[i],
      'duel wave set deterministic',
    );
  }
  ok(chop < 1, `duel sum Q*k*A < 1 (${chop.toFixed(3)})`);
  ok(dw.wl[0] > 110 && dw.wl[0] < 130, `duel dominant wavelength ~120m (${dw.wl[0].toFixed(1)})`);
  const period = (2 * Math.PI) / Math.sqrt((G * 2 * Math.PI) / dw.wl[0]);
  ok(period > 8, `duel dominant period > 8s (${period.toFixed(2)})`);
  let maxAmp = 0;
  for (let i = 0; i < WAVE_COUNT; i++) maxAmp += dw.amp[i];
  const s = sampleWave(dw, 10, -20, 1.5, 0.9);
  ok(Number.isFinite(s.y) && Math.abs(s.y) <= maxAmp * 0.9 + 0.01, 'duel wave sample bounded');
}

// --- duel sim ---
{
  const dw = makeDuelWaveSet(20261215);
  const dt = DUEL_FIXED_DT;
  const place = (d: DuelState, px: number, pz: number, pyaw: number, ex: number, ez: number, eyaw: number) => {
    d.player.x = px;
    d.player.z = pz;
    d.player.yaw = pyaw;
    d.player.speed = 0;
    d.player.throttle = 0;
    d.player.reloadPort = 0;
    d.player.reloadStar = 0;
    d.enemy.x = ex;
    d.enemy.z = ez;
    d.enemy.yaw = eyaw;
    d.enemy.speed = 0;
    d.enemy.throttle = 0;
    d.enemy.reloadPort = 0;
    d.enemy.reloadStar = 0;
  };

  // Initial layout: 110 m apart, bow-on, full hull, both batteries loaded.
  const init = makeDuel(dw, 1);
  approx(Math.hypot(init.enemy.x - init.player.x, init.enemy.z - init.player.z), 110, 0.01, 'duel starts 110m apart');
  ok(init.player.hull === 100 && init.enemy.hull === 100, 'duel starts at full hull');
  ok(init.player.reloadPort === 0 && init.enemy.reloadPort === 0, 'duel starts loaded');
  approx(bearingTo(init.player, init.enemy.x, init.enemy.z), 0, 1e-6, 'duel starts bow-on');

  // Broadside arc + range gating (port = +x at yaw 0).
  {
    const d = makeDuel(dw, 2);
    place(d, 0, 0, 0, 80, 0, 0);
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z) === 1, 'port broadside bears at +90 deg / 80m');
    d.enemy.x = -80;
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z) === -1, 'starboard broadside bears at -90 deg');
    d.enemy.x = 0;
    d.enemy.z = 80;
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z) === 0, 'bow-on target is outside broadside arc');
    d.enemy.x = 0;
    d.enemy.z = -80;
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z) === 0, 'stern-on target is outside broadside arc');
    const r = 80;
    d.enemy.x = r * Math.sin((60 * Math.PI) / 180);
    d.enemy.z = r * Math.cos((60 * Math.PI) / 180);
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z) === 1, 'arc includes 60 deg edge');
    d.enemy.x = r * Math.sin((50 * Math.PI) / 180);
    d.enemy.z = r * Math.cos((50 * Math.PI) / 180);
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z) === 0, 'arc rejects 50 deg');
    d.enemy.x = r * Math.sin((130 * Math.PI) / 180);
    d.enemy.z = r * Math.cos((130 * Math.PI) / 180);
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z) === 0, 'arc rejects 130 deg');
    d.enemy.x = 10;
    d.enemy.z = 0;
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z) === 0, 'range rejects target closer than 25m');
    d.enemy.x = 200;
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z) === 0, 'range rejects target beyond 150m');
    d.enemy.x = 140;
    ok(pickFireSide(d.player, d.enemy.x, d.enemy.z) === 1, 'range accepts 140m');
  }

  // Player fire: 4 guns, port reload 5s, starboard stays loaded.
  {
    const d = makeDuel(dw, 3);
    place(d, 0, 0, 0, 80, 0, 0);
    d.ai.tick = 1e9;
    d.enemy.reloadPort = 999;
    d.enemy.reloadStar = 999;
    const ev = stepDuel(d, { throttle: 0, rudder: 0, fire: true }, dt);
    ok(ev.fired.length === 1 && ev.fired[0].owner === 'player' && ev.fired[0].side === 1, 'player fires port broadside');
    ok(d.shells.length === 4, 'broadside spawns 4 shells');
    approx(d.player.reloadPort, BROADSIDE_RELOAD, 1e-9, 'port reload starts at 5s');
    ok(d.player.reloadStar === 0, 'starboard reload independent');
    const ev2 = stepDuel(d, { throttle: 0, rudder: 0, fire: true }, dt);
    ok(ev2.fired.length === 0, 'port cannot fire again while reloading');
    // Rotate target to starboard; the other battery fires immediately.
    d.enemy.x = -80;
    d.enemy.z = 0;
    const ev3 = stepDuel(d, { throttle: 0, rudder: 0, fire: true }, dt);
    ok(ev3.fired.length === 1 && ev3.fired[0].side === -1, 'starboard fires while port reloads');
    approx(d.player.reloadStar, BROADSIDE_RELOAD, 1e-6, 'starboard reload starts at 5s');
    ok(d.player.reloadPort > 0 && d.player.reloadPort < BROADSIDE_RELOAD, 'port reload ticking down');
  }

  // Reload returns after 5.0s.
  {
    const d = makeDuel(dw, 4);
    place(d, 0, 0, 0, 80, 0, 0);
    d.ai.tick = 1e9;
    d.enemy.reloadPort = 999;
    d.enemy.reloadStar = 999;
    stepDuel(d, { throttle: 0, rudder: 0, fire: true }, dt);
    for (let i = 0; i < 294; i++) stepDuel(d, { throttle: 0, rudder: 0, fire: false }, dt);
    ok(d.player.reloadPort > 0, 'reload not finished before 5s');
    for (let i = 0; i < 10; i++) stepDuel(d, { throttle: 0, rudder: 0, fire: false }, dt);
    ok(d.player.reloadPort === 0, 'reload finishes after 5s');
  }

  // Ballistic solution with gravity.
  {
    const sol = solveBallistic(0, 2, 0, 80, 2, 0, SHELL_SPEED);
    ok(sol !== null, 'ballistic solution exists');
    if (sol) {
      approx(Math.hypot(sol.vx, sol.vy, sol.vz), SHELL_SPEED, 1e-6, 'shell speed preserved');
      const x = sol.vx * sol.time;
      const y = 2 + sol.vy * sol.time - 0.5 * G * sol.time * sol.time;
      approx(x, 80, 1e-4, 'ballistic lands at aim x');
      approx(y, 2, 1e-4, 'ballistic lands at aim height');
    }
    const high = solveBallistic(0, 2, 0, 70, 12, 30, SHELL_SPEED);
    ok(high !== null, 'elevated ballistic solution exists');
    if (high) {
      const t = high.time ?? 0;
      const x = high.vx * t;
      const y = 2 + high.vy * t - 0.5 * G * t * t;
      const z = high.vz * t;
      approx(x, 70, 1e-4, 'elevated ballistic x');
      approx(y, 12, 1e-4, 'elevated ballistic y');
      approx(z, 30, 1e-4, 'elevated ballistic z');
      void t;
    }
    ok(solveBallistic(0, 2, 0, 0.1, 2, 0, SHELL_SPEED) === null, 'ballistic rejects near-zero range');
  }

  // Lead: moving target pulls shell velocity ahead along its motion.
  {
    const makeLead = (moving: boolean) => {
      const d = makeDuel(dw, 555);
      place(d, 0, 0, 0, 80, 0, 0);
      d.ai.tick = 1e9;
      d.enemy.reloadPort = 999;
      d.enemy.reloadStar = 999;
      d.enemy.speed = moving ? 5 : 0;
      d.enemy.throttle = moving ? 5 / SHIP_SPEED_MAX : 0;
      stepDuel(d, { throttle: 0, rudder: 0, fire: true }, dt);
      let sum = 0;
      for (const sh of d.shells) sum += sh.vz;
      return sum / Math.max(1, d.shells.length);
    };
    const stat = makeLead(false);
    const move = makeLead(true);
    ok(move - stat > 2, `lead adds forward velocity (${stat.toFixed(2)} -> ${move.toFixed(2)})`);
  }

  // Damage per hit, sinking, win.
  {
    const d = makeDuel(dw, 20261215);
    place(d, 0, 0, 0, 80, 0, 0);
    d.ai.tick = 1e9;
    d.enemy.reloadPort = 999;
    d.enemy.reloadStar = 999;
    let totalHits = 0;
    let salvos = 0;
    for (let s = 0; s < 40 && !d.enemy.dead; s++) {
      d.player.reloadPort = 0;
      d.player.reloadStar = 0;
      const ev0 = stepDuel(d, { throttle: 0, rudder: 0, fire: true }, dt);
      if (ev0.fired.length > 0) salvos++;
      totalHits += ev0.hits.length;
      for (let k = 0; k < 180 && !d.enemy.dead; k++) {
        const ev = stepDuel(d, { throttle: 0, rudder: 0, fire: false }, dt);
        totalHits += ev.hits.length;
      }
    }
    ok(salvos > 0, 'player salvos fired in damage test');
    ok(totalHits > 0, 'shells hit the broadside target');
    ok(totalHits <= 17, `enemy sunk within 17 hits (${totalHits})`);
    ok(d.enemy.dead && d.outcome === 'win', 'enemy sinks and player wins');
    ok(d.enemy.hull === Math.max(0, 100 - totalHits * 6), `each hit deals 6 damage (hull ${d.enemy.hull})`);
    ok(d.player.hull === 100, 'enemy stayed silent while disabled');
    const after = stepDuel(d, { throttle: 0, rudder: 0, fire: false }, dt);
    ok(after.fired.length === 0, 'no firing after outcome');
    for (let i = 0; i < Math.ceil((SINK_TIME + 0.2) / dt); i++) {
      stepDuel(d, { throttle: 0, rudder: 0, fire: false }, dt);
    }
    ok(d.enemy.sinkT > 0.95, 'sinking completes in SINK_TIME');
  }

  // AI: approaches, presents broadside, fires; stays in arena; crosses while reloading.
  {
    const d = makeDuel(dw, 42);
    let enemyFired = false;
    let sawBroadside = false;
    let maxR = 0;
    for (let i = 0; i < 60 * 25; i++) {
      const ev = stepDuel(d, { throttle: 0.3, rudder: 0, fire: false }, dt);
      if (ev.fired.some((f) => f.owner === 'enemy')) enemyFired = true;
      if (d.ai.state === 'broadside') sawBroadside = true;
      maxR = Math.max(maxR, Math.hypot(d.enemy.x, d.enemy.z));
    }
    ok(enemyFired, 'AI fires within 25s');
    ok(sawBroadside, 'AI presents broadside');
    ok(maxR <= ARENA_RADIUS + 1e-6, `AI stays inside arena (${maxR.toFixed(1)})`);
  }

  // AI reload-window: both batteries empty -> cross, reload done -> broadside.
  {
    const d = makeDuel(dw, 43);
    place(d, 0, 0, 0, 80, 0, 0);
    d.ai.state = 'broadside';
    d.ai.tick = 0;
    d.enemy.reloadPort = 3;
    d.enemy.reloadStar = 3;
    const dirToPlayer = Math.atan2(d.player.x - d.enemy.x, d.player.z - d.enemy.z);
    const yawBefore = d.enemy.yaw;
    stepDuel(d, { throttle: 0, rudder: 0, fire: false }, dt);
    ok((d.ai.state as string) === 'cross', 'AI enters cross when both batteries reload');
    ok(
      Math.abs(wrapAngle(dirToPlayer - d.enemy.yaw)) < Math.abs(wrapAngle(dirToPlayer - yawBefore)),
      'AI turns bow toward player while crossing',
    );
    d.enemy.reloadPort = 0;
    d.ai.tick = 0;
    stepDuel(d, { throttle: 0, rudder: 0, fire: false }, dt);
    ok((d.ai.state as string) === 'broadside', 'AI returns to broadside when a battery is ready');
  }

  // Arena clamp + boundary steer-in.
  {
    const d = makeDuel(dw, 44);
    place(d, 0, 300, 0, 500, 0, Math.PI / 2);
    d.ai.tick = 1e9;
    d.enemy.speed = 11;
    d.enemy.throttle = 1;
    stepDuel(d, { throttle: 0, rudder: 0, fire: false }, dt);
    ok(Math.hypot(d.enemy.x, d.enemy.z) <= ARENA_RADIUS + 1e-6, 'arena clamps ships at radius');

    const b = makeDuel(dw, 45);
    place(b, 0, 315, 0, 315, 0, Math.PI / 2);
    b.ai.tick = 0;
    b.enemy.speed = 11;
    b.enemy.throttle = 1;
    let maxDotCenter = -1;
    let maxR = 0;
    for (let i = 0; i < 60 * 15; i++) {
      stepDuel(b, { throttle: 0, rudder: 0, fire: false }, dt);
      const r = Math.hypot(b.enemy.x, b.enemy.z);
      maxR = Math.max(maxR, r);
      const fx = Math.sin(b.enemy.yaw);
      const fz = Math.cos(b.enemy.yaw);
      if (r > 290) {
        const dot = (fx * -b.enemy.x + fz * -b.enemy.z) / r;
        if (dot > maxDotCenter) maxDotCenter = dot;
      }
    }
    ok(maxR <= ARENA_RADIUS + 1e-6, 'AI stays inside arena wall');
    ok(maxDotCenter > 0.8, `AI steers back toward center near boundary (${maxDotCenter.toFixed(2)})`);
  }

  // Buoyancy stays clamped and finite.
  {
    const d = makeDuel(dw, 46);
    for (let i = 0; i < 600; i++) stepDuel(d, { throttle: 0.7, rudder: i < 300 ? 1 : -1, fire: false }, dt);
    ok(Number.isFinite(d.player.y) && Number.isFinite(d.player.pitch) && Number.isFinite(d.player.roll), 'ship state finite');
    ok(Math.abs(d.player.pitch) <= (10 * Math.PI) / 180 + 1e-9, 'pitch clamped to 10 deg');
    ok(Math.abs(d.player.roll) <= (8 * Math.PI) / 180 + 1e-9, 'roll clamped to 8 deg');
    ok(Math.hypot(d.player.x, d.player.z) <= ARENA_RADIUS + 1e-6, 'player clamped to arena');
  }

  // Determinism: same seed + same inputs => same state.
  {
    const run = () => {
      const d = makeDuel(dw, 777);
      for (let i = 0; i < 360; i++) {
        stepDuel(
          d,
          { throttle: i < 180 ? 0.8 : 0.4, rudder: i < 100 ? 1 : i < 220 ? -1 : 0, fire: i === 30 || i === 250 },
          dt,
        );
      }
      return d;
    };
    const a = run();
    const b = run();
    approx(a.player.x, b.player.x, 1e-9, 'duel deterministic player x');
    approx(a.player.z, b.player.z, 1e-9, 'duel deterministic player z');
    approx(a.enemy.x, b.enemy.x, 1e-9, 'duel deterministic enemy x');
    approx(a.enemy.hull, b.enemy.hull, 1e-9, 'duel deterministic hull');
    ok(a.shells.length === b.shells.length, 'duel deterministic shells count');
    approx(a.player.hull, b.player.hull, 1e-9, 'duel deterministic player hull');
  }
}

console.log(`selfcheck: ${checks} assertions passed`);
