import * as THREE from 'three';

// The studio environment is recovered from the reference cap's reflections
// (see .img2threejs/work/build_env.py) and shipped as a pre-exposed sRGB PNG.
// At runtime it is expanded back into linear HDR radiance in a half-float
// equirectangular texture, which feeds both Three's PMREM (scene.environment)
// and the custom glass shader's direct reflection lookups.
export const ENV_URL = '/star-boy/studio-env.webp';
const ENV_STORE_MAX = 24;

const _f = new Float32Array(1);
const _i = new Int32Array(_f.buffer);

function toHalf(value) {
  _f[0] = value;
  const x = _i[0];
  const e = (x >> 23) & 0xff;
  let bits = (x >> 16) & 0x8000;
  let m = (x >> 12) & 0x07ff;
  if (e < 103) return bits;
  if (e > 142) return bits | 0x7c00;
  if (e < 113) {
    m |= 0x0800;
    return bits | ((m >> (114 - e)) + ((m >> (113 - e)) & 1));
  }
  bits |= ((e - 112) << 10) | (m >> 1);
  return bits + (m & 1);
}

export function createStudioEnvironment(sourceTexture) {
  const image = sourceTexture?.image;
  if (!image) return null;
  const width = image.width;
  const height = image.height;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0);
  const src = ctx.getImageData(0, 0, width, height).data;

  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i += 1) {
    const c = i / 255;
    const lin = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    lut[i] = lin * ENV_STORE_MAX;
  }

  const data = new Uint16Array(width * height * 4);
  // PNG rows run top (north pole) to bottom; DataTexture row 0 is v = 0 (south).
  for (let row = 0; row < height; row += 1) {
    const s = (height - 1 - row) * width * 4;
    let d = row * width * 4;
    for (let x = 0; x < width * 4; x += 4) {
      data[d] = toHalf(lut[src[s + x]]);
      data[d + 1] = toHalf(lut[src[s + x + 1]]);
      data[d + 2] = toHalf(lut[src[s + x + 2]]);
      data[d + 3] = 0x3c00;
      d += 4;
    }
  }

  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.HalfFloatType);
  texture.name = 'StarBoyStudioEnvironment';
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.LinearSRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.flipY = false;
  texture.needsUpdate = true;
  return texture;
}
