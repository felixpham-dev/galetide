import { redirectToFallback, webgl2Available } from './deviceGate.ts';

// Production /quick boot: capability gate, init/load fallback, lazy main chunk.
window.addEventListener('galetide:quick-init-error', () => {
  redirectToFallback('init');
});
if (!webgl2Available()) {
  redirectToFallback('webgl2');
} else {
  void import('./quickMain.ts').catch((error: unknown) => {
    if ((error as { galetideFallback?: boolean } | null)?.galetideFallback === true) return;
    redirectToFallback('load');
  });
}
