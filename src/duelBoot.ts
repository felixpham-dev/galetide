import { isMobileGate, readDeviceGateProbe } from './deviceGate.ts';

// Entry gate: phones/tablets get the desktop-only notice instead of downloading/running the game.
if (isMobileGate(readDeviceGateProbe())) {
  location.replace('/mobile');
} else {
  void import('./duelMain.ts');
}
