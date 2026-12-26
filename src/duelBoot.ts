import { redirectToFallback, webgl2Available } from './deviceGate.ts';

// M5: phones/tablets enter the game directly; /mobile is a capability/boot fallback.
if (!webgl2Available()) {
  redirectToFallback('webgl2');
} else {
  void import('./duelMain.ts').catch((error: unknown) => {
    if ((error as { galetideFallback?: boolean } | null)?.galetideFallback === true) return;
    redirectToFallback('load');
  });
}
