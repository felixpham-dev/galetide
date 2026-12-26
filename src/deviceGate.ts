export const MOBILE_UA_RE = /Android|iPhone|iPad|iPod|Mobile|Windows Phone|IEMobile|Opera Mini/i;

export interface DeviceGateProbe {
  desktopParam: string | null;
  userAgent: string;
  coarseNoHover: boolean;
  maxTouchPoints: number;
  screenWidth: number;
  screenHeight: number;
}

export function isMobileGate(probe: DeviceGateProbe): boolean {
  if (probe.desktopParam === '1') return false;
  if (MOBILE_UA_RE.test(probe.userAgent)) return true;
  if (probe.coarseNoHover) return true;
  return probe.maxTouchPoints > 0 && Math.min(probe.screenWidth, probe.screenHeight) <= 820;
}

export function readDeviceGateProbe(): DeviceGateProbe {
  return {
    desktopParam: new URLSearchParams(location.search).get('desktop'),
    userAgent: navigator.userAgent || '',
    coarseNoHover: window.matchMedia?.('(pointer: coarse) and (hover: none)').matches ?? false,
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    screenWidth: screen.width,
    screenHeight: screen.height,
  };
}
