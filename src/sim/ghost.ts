export const GHOST_HZ = 5;

export interface GhostSample {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
}

export interface Ghost {
  samples: GhostSample[];
  duration: number;
}

export function ghostGateSplits(ghost: Ghost, gates: { x: number; z: number; yaw: number }[]): (number | null)[] {
  const splits: (number | null)[] = gates.map(() => null);
  let gi = 0;
  for (let i = 0; i < ghost.samples.length - 1 && gi < gates.length; i++) {
    const a = ghost.samples[i];
    const b = ghost.samples[i + 1];
    const g = gates[gi];
    const fx = Math.sin(g.yaw);
    const fz = Math.cos(g.yaw);
    const s0 = (a.x - g.x) * fx + (a.z - g.z) * fz;
    const s1 = (b.x - g.x) * fx + (b.z - g.z) * fz;
    if (s0 < 0 && s1 >= 0) {
      const frac = s0 / (s0 - s1 || 1);
      splits[gi] = (i + Math.max(0, Math.min(1, frac))) / GHOST_HZ;
      gi++;
    }
  }
  return splits;
}

// Binary layout per sample (9 bytes, little-endian):
//   int16 dx (0.01 m), int16 dz (0.01 m), int8 y (0.04 m),
//   int16 dyaw (0.0005 rad), int8 pitch (0.005 rad), int8 roll (0.005 rad)
export const SAMPLE_BYTES = 9;
const DXZ_SCALE = 0.01;
const Y_SCALE = 0.04;
const DYAW_SCALE = 0.0005;
const ANG_SCALE = 0.005;
const MAX_CODE_LENGTH = 200_000;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function packGhost(samples: GhostSample[]): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(samples.length * SAMPLE_BYTES);
  const view = new DataView(bytes.buffer);
  let prevX = 0;
  let prevZ = 0;
  let prevYaw = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const o = i * SAMPLE_BYTES;
    const dx = clamp(Math.round((s.x - prevX) / DXZ_SCALE), -32768, 32767);
    const dz = clamp(Math.round((s.z - prevZ) / DXZ_SCALE), -32768, 32767);
    const dyaw = clamp(
      Math.round(wrapAngle(s.yaw - prevYaw) / DYAW_SCALE),
      -32768,
      32767,
    );
    prevX += dx * DXZ_SCALE;
    prevZ += dz * DXZ_SCALE;
    prevYaw += dyaw * DYAW_SCALE;
    view.setInt16(o, dx, true);
    view.setInt16(o + 2, dz, true);
    view.setInt8(o + 4, clamp(Math.round(s.y / Y_SCALE), -128, 127));
    view.setInt16(o + 5, dyaw, true);
    view.setInt8(o + 7, clamp(Math.round(s.pitch / ANG_SCALE), -128, 127));
    view.setInt8(o + 8, clamp(Math.round(s.roll / ANG_SCALE), -128, 127));
  }
  return bytes;
}

export function unpackGhost(bytes: Uint8Array): GhostSample[] {
  const count = Math.floor(bytes.length / SAMPLE_BYTES);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: GhostSample[] = [];
  let x = 0;
  let z = 0;
  let yaw = 0;
  for (let i = 0; i < count; i++) {
    const o = i * SAMPLE_BYTES;
    x += view.getInt16(o, true) * DXZ_SCALE;
    z += view.getInt16(o + 2, true) * DXZ_SCALE;
    yaw = wrapAngle(yaw + view.getInt16(o + 5, true) * DYAW_SCALE);
    out.push({
      x,
      y: view.getInt8(o + 4) * Y_SCALE,
      z,
      yaw,
      pitch: view.getInt8(o + 7) * ANG_SCALE,
      roll: view.getInt8(o + 8) * ANG_SCALE,
    });
  }
  return out;
}

export function ghostAt(ghost: Ghost, t: number): GhostSample | null {
  const { samples } = ghost;
  if (samples.length === 0 || t > ghost.duration + 0.2) return null;
  const f = t * GHOST_HZ;
  const i = Math.floor(f);
  if (i >= samples.length - 1) return samples[samples.length - 1];
  const a = samples[i];
  const b = samples[i + 1];
  const k = f - i;
  let dyaw = b.yaw - a.yaw;
  if (dyaw > Math.PI) dyaw -= Math.PI * 2;
  else if (dyaw < -Math.PI) dyaw += Math.PI * 2;
  return {
    x: a.x + (b.x - a.x) * k,
    y: a.y + (b.y - a.y) * k,
    z: a.z + (b.z - a.z) * k,
    yaw: a.yaw + dyaw * k,
    pitch: a.pitch + (b.pitch - a.pitch) * k,
    roll: a.roll + (b.roll - a.roll) * k,
  };
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function pumpBytes(
  bytes: Uint8Array<ArrayBuffer>,
  stream: CompressionStream | DecompressionStream,
): Promise<Uint8Array<ArrayBuffer>> {
  const writer = stream.writable.getWriter();
  void writer.write(bytes);
  void writer.close();
  const reader = stream.readable.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    total += value.length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

export async function encodeGhost(samples: GhostSample[], duration: number): Promise<string> {
  const raw = packGhost(samples);
  let bytes: Uint8Array<ArrayBuffer> = raw;
  let compressed = false;
  if (typeof CompressionStream !== 'undefined') {
    try {
      bytes = await pumpBytes(raw, new CompressionStream('deflate-raw'));
      compressed = true;
    } catch {
      bytes = raw;
    }
  }
  const dur = Math.max(0, Math.round(duration * 100)).toString(36);
  return `v2${compressed ? 'z' : 'r'}.${dur}.${toBase64Url(bytes)}`;
}

export async function decodeGhost(code: string): Promise<Ghost | null> {
  if (code.length > MAX_CODE_LENGTH) return null;
  const parts = code.split('.');
  if (parts.length !== 3) return null;
  const [head, durPart, body] = parts;
  if (head !== 'v2z' && head !== 'v2r') return null;
  const durCs = parseInt(durPart, 36);
  if (!Number.isFinite(durCs) || durCs < 0 || durCs > 100 * 60 * 10) return null;
  let bytes: Uint8Array<ArrayBuffer> | null = fromBase64Url(body);
  if (!bytes || bytes.length < SAMPLE_BYTES) return null;
  if (head === 'v2z') {
    if (typeof DecompressionStream === 'undefined') return null;
    try {
      bytes = await pumpBytes(bytes, new DecompressionStream('deflate-raw'));
    } catch {
      return null;
    }
  }
  if (bytes.length % SAMPLE_BYTES !== 0 || bytes.length === 0) return null;
  return { samples: unpackGhost(bytes), duration: durCs / 100 };
}
