/** HDR composer targets need float or half-float color-buffer support. */
export function floatColorBuffersSupported(hasExtension: (name: string) => boolean): boolean {
  return hasExtension('EXT_color_buffer_float') || hasExtension('EXT_color_buffer_half_float');
}

/** Raw WebGL2 capability probe for high postfx; released immediately, no Three import. */
export function highPostfxSupported(): boolean {
  try {
    if (typeof WebGL2RenderingContext === 'undefined' || typeof document === 'undefined') return false;
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    if (!gl) return false;
    const supported = floatColorBuffersSupported((name) => !!gl.getExtension(name));
    const ext = gl.getExtension('WEBGL_lose_context') as { loseContext?: () => void } | null;
    ext?.loseContext?.();
    return supported;
  } catch {
    return false;
  }
}
