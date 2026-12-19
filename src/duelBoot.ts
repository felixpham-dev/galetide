// Entry gate: phones/tablets get the desktop-only notice instead of downloading/running the game.
function isMobileDevice(): boolean {
  if (new URLSearchParams(location.search).get('desktop') === '1') return false;
  const ua = navigator.userAgent || '';
  if (/Android|iPhone|iPad|iPod|Mobile|Windows Phone|IEMobile|Opera Mini/i.test(ua)) return true;
  if (window.matchMedia?.('(pointer: coarse) and (hover: none)').matches) return true;
  const minScreen = Math.min(screen.width, screen.height);
  return navigator.maxTouchPoints > 0 && minScreen <= 820;
}

if (isMobileDevice()) {
  location.replace('/mobile');
} else {
  void import('./duelMain.ts');
}
