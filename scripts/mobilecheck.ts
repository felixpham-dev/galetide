import assert from 'node:assert/strict';
import { isMobileGate, type DeviceGateProbe } from '../src/deviceGate.ts';

let checks = 0;

function ok(cond: boolean, msg: string): void {
  checks++;
  assert.ok(cond, msg);
}

const DESKTOP_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36';

const DESKTOP: DeviceGateProbe = {
  desktopParam: null,
  userAgent: DESKTOP_UA,
  coarseNoHover: false,
  maxTouchPoints: 0,
  screenWidth: 1920,
  screenHeight: 1080,
};

function probe(overrides: Partial<DeviceGateProbe> = {}): DeviceGateProbe {
  return { ...DESKTOP, ...overrides };
}

// --- baseline desktop ---
ok(isMobileGate(DESKTOP) === false, 'neutral desktop UA/pointer/touch/screen must not gate');
ok(isMobileGate(probe({ userAgent: '' })) === false, 'empty UA with neutral signals must not gate');
ok(
  isMobileGate(probe({ screenWidth: 390, screenHeight: 844 })) === false,
  'small screen without touch/coarse/UA must not gate',
);

// --- ?desktop=1 exact bypass ---
const MOBILE_ALL = probe({
  userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 Mobile Safari/537.36',
  coarseNoHover: true,
  maxTouchPoints: 5,
  screenWidth: 390,
  screenHeight: 844,
});
ok(isMobileGate({ ...MOBILE_ALL, desktopParam: '1' }) === false, '?desktop=1 must override every mobile signal');
for (const value of ['0', '', 'true', 'yes', '01', ' 1', '1 ', 'Desktop', '2']) {
  ok(
    isMobileGate({ ...MOBILE_ALL, desktopParam: value }) === true,
    `desktopParam=${JSON.stringify(value)} must not bypass mobile gate`,
  );
}

// --- UA regex tokens (case-insensitive, substring) ---
const UA_TOKENS = [
  'Android',
  'iPhone',
  'iPad',
  'iPod',
  'Mobile',
  'Windows Phone',
  'IEMobile',
  'Opera Mini',
];
for (const token of UA_TOKENS) {
  ok(
    isMobileGate(probe({ userAgent: `Mozilla/5.0 (${token}) Safari/537.36` })) === true,
    `UA token ${token} must gate`,
  );
}
for (const token of ['ANDROID', 'iphone', 'IPAD', 'windows phone', 'opera mini']) {
  ok(
    isMobileGate(probe({ userAgent: `Test ${token} Test` })) === true,
    `UA token ${token} must match case-insensitively`,
  );
}
for (const ua of ['SomethingMobile', 'AndroidTV', 'IEMobileX']) {
  ok(isMobileGate(probe({ userAgent: ua })) === true, `unanchored UA substring ${ua} must gate`);
}
for (const ua of [
  '',
  DESKTOP_UA,
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.5 Safari/605.1.15',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/152.0.0.0 Safari/537.36',
  'WindowsPhone',
  'Opera',
  'Kindle',
  'Silk',
]) {
  ok(isMobileGate(probe({ userAgent: ua })) === false, `non-mobile UA must not gate: ${JSON.stringify(ua)}`);
}

// --- coarse + no-hover media query ---
ok(
  isMobileGate(probe({ coarseNoHover: true })) === true,
  'coarse/no-hover must gate even with desktop UA, no touch, large screen',
);
ok(
  isMobileGate(probe({ coarseNoHover: true, maxTouchPoints: 0, screenWidth: 2560, screenHeight: 1440 })) === true,
  'coarse/no-hover must not require touch points',
);
ok(
  isMobileGate(probe({ userAgent: 'Android', coarseNoHover: false, maxTouchPoints: 0, screenWidth: 2560, screenHeight: 1440 })) ===
    true,
  'mobile UA must win over false media query, zero touch and large screen',
);

// --- touch + min screen fallback ---
const touch = { maxTouchPoints: 1 };
ok(isMobileGate(probe({ ...touch, screenWidth: 820, screenHeight: 1000 })) === true, 'touch + 820x1000 must gate');
ok(isMobileGate(probe({ ...touch, screenWidth: 1000, screenHeight: 820 })) === true, 'touch + 1000x820 must gate');
ok(isMobileGate(probe({ ...touch, screenWidth: 820, screenHeight: 820 })) === true, 'touch + 820x820 must gate');
ok(isMobileGate(probe({ ...touch, screenWidth: 819, screenHeight: 1000 })) === true, 'touch + 819x1000 must gate');
ok(isMobileGate(probe({ ...touch, screenWidth: 821, screenHeight: 1000 })) === false, 'touch + 821x1000 must not gate');
ok(isMobileGate(probe({ ...touch, screenWidth: 1000, screenHeight: 821 })) === false, 'touch + 1000x821 must not gate');
ok(isMobileGate(probe({ ...touch, screenWidth: 0, screenHeight: 1000 })) === true, 'touch + zero screen dimension must gate');
ok(
  isMobileGate(probe({ ...touch, screenWidth: 1024, screenHeight: 768 })) === true,
  'touch + 1024x768 (min 768) must gate',
);
ok(
  isMobileGate(probe({ ...touch, screenWidth: 1366, screenHeight: 1024 })) === false,
  'touch + 1366x1024 must not gate',
);
ok(
  isMobileGate(probe({ maxTouchPoints: 2, screenWidth: 1366, screenHeight: 1024 })) === false,
  'multiple touch points still need min screen <= 820',
);
ok(
  isMobileGate(probe({ maxTouchPoints: 0, screenWidth: 390, screenHeight: 844 })) === false,
  'small screen without touch points must not gate',
);
ok(isMobileGate(probe({ maxTouchPoints: -1, screenWidth: 390, screenHeight: 844 })) === false, 'negative touch must not gate');
ok(isMobileGate(probe({ maxTouchPoints: Number.NaN, screenWidth: 390, screenHeight: 844 })) === false, 'NaN touch must not gate');
ok(
  isMobileGate(probe({ maxTouchPoints: 1, screenWidth: Number.NaN, screenHeight: 1000 })) === false,
  'NaN screen dimension must not gate',
);

// --- precedence ---
ok(
  isMobileGate(
    probe({ desktopParam: null, userAgent: 'iPhone', coarseNoHover: true, maxTouchPoints: 5, screenWidth: 390, screenHeight: 844 }),
  ) === true,
  'all mobile signals without bypass must gate',
);
ok(
  isMobileGate(probe({ desktopParam: '0', userAgent: 'Android', coarseNoHover: false, screenWidth: 2560, screenHeight: 1440 })) ===
    true,
  'desktopParam=0 must not override a mobile UA',
);
ok(
  isMobileGate(probe({ desktopParam: '1', userAgent: 'iPhone', coarseNoHover: true, maxTouchPoints: 5 })) === false,
  'bypass must win even when all predicates are true',
);

console.log(`mobilecheck: ${checks} assertions passed`);
