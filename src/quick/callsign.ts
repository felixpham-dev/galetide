// Deterministic match callsigns derived client-side from the shared seed; no wire state.

const ADJECTIVES = [
  'Storm',
  'Gale',
  'Salt',
  'Coral',
  'Iron',
  'Mist',
  'Reef',
  'Tidal',
  'Amber',
  'Brisk',
  'Calm',
  'Dusk',
  'Ember',
  'Foam',
  'Frost',
  'Harbor',
  'Lantern',
  'Marlin',
  'Midnight',
  'Otter',
  'Petrel',
  'Squall',
  'Thunder',
  'Velvet',
  'Wild',
  'Zephyr',
];

const NOUNS = [
  'Gull',
  'Wave',
  'Ketch',
  'Brig',
  'Drift',
  'Crest',
  'Shoal',
  'Swell',
  'Wake',
  'Anchor',
  'Tempest',
  'Comet',
  'Harrier',
  'Tide',
  'Spray',
  'Beacon',
  'Corsair',
  'Falcon',
  'Kraken',
  'Barque',
  'Skiff',
  'Sloop',
  'Tern',
  'Heron',
  'Wren',
  'Gannet',
  'Frigate',
  'Trident',
  'Compass',
  'Current',
];

function hash32(seed: number, salt: number): number {
  let h = (seed ^ salt) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h;
}

function build(seed: number, salt: number): string {
  const h = hash32(seed, salt);
  const adj = ADJECTIVES[h % ADJECTIVES.length]!;
  const noun = NOUNS[(h >>> 8) % NOUNS.length]!;
  const num = 10 + ((h >>> 16) % 90);
  return `${adj} ${noun} ${num}`;
}

/** Host slot 0 and guest slot 1 callsigns for a shared match seed; ASCII, <=20 chars, distinct. */
export function matchCallsigns(seed: number): [string, string] {
  const s = Number.isFinite(seed) ? seed >>> 0 : 0;
  const a = build(s, 0x9e3779b9);
  let b = build(s, 0x85ebca6b);
  if (a === b) {
    const m = /^(.* )(\d\d)$/.exec(b);
    if (m) {
      const n = 10 + ((Number(m[2]) - 10 + 1) % 90);
      b = m[1] + String(n).padStart(2, '0');
    }
  }
  return [a, b];
}
