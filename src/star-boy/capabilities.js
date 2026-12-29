// Tiny capability checks kept outside the 3D chunk so the homepage can decide
// whether to download three.js without paying for it up front.
export function supportsWebGL2() {
  try {
    const canvas = document.createElement('canvas');
    const gl = window.WebGL2RenderingContext ? canvas.getContext('webgl2') : null;
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}

export function detectStageQuality() {
  const coarse = window.matchMedia('(pointer: coarse)').matches;
  const cores = navigator.hardwareConcurrency || 4;
  const memory = navigator.deviceMemory || 4;
  const narrow = Math.min(window.innerWidth, window.innerHeight) < 620;
  const saveData = Boolean(navigator.connection?.saveData);
  if (saveData || (coarse && (cores <= 4 || memory <= 4 || narrow)) || cores <= 2) return 'low';
  if (coarse || narrow || cores <= 6 || memory <= 4) return 'medium';
  return 'high';
}
