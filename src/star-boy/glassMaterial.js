import * as THREE from 'three';

// Materials for the juice, the outer flacon glass and the clear glass globe
// around the cap.
//
// The canvas is alpha-composited over the page (transparent clear colour), so
// built-in transmission (which resolves against an offscreen buffer) cannot be
// used here: it turns into an opaque panel over the CSS backdrop. Instead:
//
//   * The amber juice is an opaque volume shaded with the studio radiance
//     field projected from the reference photograph (see make_liquid_map.py),
//     plus a view-dependent Fresnel sheen from the baked HDR studio map.
//   * The outer glass is an additive Fresnel reflector sampling the same HDR
//     studio map, laid over the juice/decals so its reflections sweep across
//     the bottle as it turns without ever darkening the body beneath.
//   * The cap globe is a premultiplied-alpha refractor (amber rim + silver
//     crown arc) wrapping the black lacquer ball.

const VERTEX = /* glsl */ `
  varying vec3 vWorldNormal;
  varying vec3 vWorldPosition;

  void main() {
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldPosition = worldPosition.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const LIQUID_VERTEX = /* glsl */ `
  varying vec3 vWorldNormal;
  varying vec3 vWorldPosition;
  varying vec3 vObjNormal;
  varying vec3 vObjPosition;

  void main() {
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldPosition = worldPosition.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    vObjNormal = normal;
    vObjPosition = position;
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const ENV_HELPERS = /* glsl */ `
  uniform sampler2D uEnv;

  vec2 dirToEquirect(vec3 d) {
    return vec2(
      atan(d.z, d.x) * 0.15915494309189535 + 0.5,
      asin(clamp(d.y, -1.0, 1.0)) * 0.3183098861837907 + 0.5
    );
  }

  vec3 sampleEnv(vec3 d) {
    return texture2D(uEnv, dirToEquirect(normalize(d))).rgb;
  }

  // Mirror reflection softened by a ring of taps (hand-made roughness).
  vec3 sampleEnvBlurred(vec3 r, float spread, float sharp) {
    vec3 up = abs(r.y) > 0.97 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    vec3 t1 = normalize(cross(up, r));
    vec3 t2 = cross(r, t1);
    vec3 env = sampleEnv(r) * (0.20 + sharp);
    float rest = 0.80 - sharp;
    env += (sampleEnv(r + t1 * spread) + sampleEnv(r - t1 * spread)) * (0.25 * rest);
    env += (sampleEnv(r + t2 * spread * 0.72) + sampleEnv(r - t2 * spread * 0.72)) * (0.25 * rest);
    return env;
  }
`;

// ---------------------------------------------------------------------------
// Amber juice. The studio photograph of the real flacon is projected onto the
// 3D juice volume in object space: liquid-front.png carries every optical
// detail of the camera-facing half (thick-glass border, refracted golden light
// bands, deep brown core, shoulder caustics, neck rings), while
// liquid-back.png holds the label-free amber field used for the far half so
// the back of the bottle reads as clean juice when it is rotated.
//
// The map holds display-linear radiance already matched to the reference
// photograph, so this material skips the filmic curve and only adds a subtle
// view-dependent studio sheen (Fresnel reflection of the HDR environment).
// ---------------------------------------------------------------------------
const LIQUID_FRAGMENT = /* glsl */ `
  uniform sampler2D uWrapMap;
  uniform float uSheen;
  uniform vec3 uSheenTint;

  varying vec3 vWorldNormal;
  varying vec3 vWorldPosition;
  varying vec3 vObjPosition;

  ${ENV_HELPERS}

  void main() {
    // Equirectangular wrap around the superellipse cross-section: u = 0.5 at
    // the front centre, 0/1 at the back seam, +u toward +x. make_wrap_maps.py
    // bakes the photo's front field into the front half and the amber-only
    // field into the back and flank wedges, so every yaw shows a continuous
    // amber volume instead of a flat projection edge.
    float phi = atan(vObjPosition.x, vObjPosition.z);
    float u = 0.5 + phi * 0.15915494309189535;
    float v = (vObjPosition.y + 1.12) / 1.75;
    vec3 col = texture2D(uWrapMap, vec2(u, v)).rgb;

    // View-dependent studio sheen: Fresnel reflection of the baked HDR studio
    // lights, warm-tinted by the juice. Low head-on, stronger at grazing
    // angles so tilting and rotating the bottle brings it to life.
    vec3 n = normalize(vWorldNormal);
    vec3 vDir = normalize(cameraPosition - vWorldPosition);
    float ndv = clamp(dot(n, vDir), 0.0, 1.0);
    vec3 r = reflect(-vDir, n);
    vec3 env = sampleEnvBlurred(r, 0.07, 0.18);
    float fresnel = 0.04 + 0.96 * pow(1.0 - ndv, 5.0);
    col += env * uSheenTint * (fresnel * uSheen);

    gl_FragColor = vec4(col, 1.0);

    #include <colorspace_fragment>
  }
`;

// ---------------------------------------------------------------------------
// Outer flacon glass: additive Fresnel mirror layer. Thick glass reflects the
// studio brightly at the silhouette and faintly head-on; along the amber body
// the reflections are tinted gold, around the clear foot they stay neutral.
// ---------------------------------------------------------------------------
const GLASS_FRAGMENT = /* glsl */ `
  uniform float uEnvBoost;
  uniform float uSpread;
  uniform float uSharp;
  uniform float uFresnelGain;
  uniform float uFresnelPower;
  uniform vec3 uAmberTint;
  uniform vec3 uFootTint;

  varying vec3 vWorldNormal;
  varying vec3 vWorldPosition;

  ${ENV_HELPERS}

  void main() {
    vec3 n = normalize(vWorldNormal);
    vec3 v = normalize(cameraPosition - vWorldPosition);
    float ndv = clamp(dot(n, v), 0.0, 1.0);
    float grazing = 1.0 - ndv;
    float y = vWorldPosition.y;

    // Dielectric Fresnel (IOR ~1.5): faint head-on, mirror-bright at the limb.
    float fresnel = 0.04 + 0.96 * pow(grazing, uFresnelPower);

    vec3 r = reflect(-v, n);
    vec3 env = sampleEnvBlurred(r, uSpread, uSharp);

    // Amber body glasses tint studio light gold; the clear foot stays neutral.
    float body = smoothstep(-1.06, -0.90, y);
    vec3 tint = mix(uFootTint, uAmberTint, body);

    // Thick flanks gather a warm golden rim just inside the silhouette and a
    // silvery glint along the bottom edge of the clear foot.
    float rim = pow(grazing, 3.4) * body;
    float rimFoot = smoothstep(-1.42, -1.49, y);

    vec3 emitted = env * tint * (fresnel * uFresnelGain * uEnvBoost)
      + vec3(1.0, 0.58, 0.20) * (rim * 0.03)
      + env * uFootTint * (rimFoot * 0.22);

    gl_FragColor = vec4(emitted, 1.0);

    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// ---------------------------------------------------------------------------
// Clear glass globe around the cap's lacquer ball: a premultiplied-alpha
// refractor. Seen from the front, the visible rim spans grazing angles
// ~0.60 (ball silhouette) .. 1.0 (outer globe silhouette), so radial bands in
// grazing map 1:1 to the rings of the photographed rim:
//   * dark glass body that deepens the tray behind the ball,
//   * a silver crown arc hugging the ball at the top (breaking into dashes
//     toward the upper shoulders) plus a thinner secondary reflection arc,
//   * small beaded greys glints along the upper sides,
//   * amber-refracted lobes and diagonal facet slashes at 3 and 9 o'clock,
//     with an orange limb stripe where the shoulder light is carried round
//     the thick glass.
// The material runs toneMapped=false and writes display-linear colour so the
// crown white and amber tones sit exactly where the photograph puts them.
// ---------------------------------------------------------------------------
const SHELL_VERTEX = /* glsl */ `
  varying vec3 vWorldNormal;
  varying vec3 vWorldPosition;

  void main() {
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldPosition = worldPosition.xyz;
    // World-space normal: for a sphere this is invariant as the bottle turns
    // about its vertical axis, so the rim pattern stays locked to the studio.
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const SHELL_FRAGMENT = /* glsl */ `
  uniform float uEnvBoost;
  uniform float uSpread;
  uniform float uSharp;
  uniform vec3 uAmberDeep;
  uniform vec3 uEdgeAmber;
  uniform vec3 uGlint;
  uniform float uAmberStrength;
  uniform float uGlintStrength;

  varying vec3 vWorldNormal;
  varying vec3 vWorldPosition;

  ${ENV_HELPERS}

  void main() {
    vec3 n = normalize(vWorldNormal);
    vec3 v = normalize(cameraPosition - vWorldPosition);

    // World-space clock angle (0 at 12 o'clock, + right) and rim radius rho
    // (0 centre .. 1 outer limb). For a sphere the world-space normal is
    // unchanged as the bottle spins, so the photographed crown / amber rim
    // stays locked to the studio like the highlights on a real glass ball,
    // and at rest it maps 1:1 to the calibrated reference rim.
    float ang = atan(n.x, n.y);
    float aa = abs(ang);
    float rho = length(n.xy);

    // Radial bands measured from the reference rim (r 221..241 px of 241).
    float rim = smoothstep(0.906, 0.924, rho);
    float arcIn = smoothstep(0.922, 0.934, rho) * (1.0 - smoothstep(0.948, 0.963, rho));
    float arcOut = smoothstep(0.960, 0.970, rho) * (1.0 - smoothstep(0.980, 0.991, rho));
    float limb = smoothstep(0.984, 0.994, rho);

    // ---- Silver crown ------------------------------------------------------
    // Bright silver arc hugging the ball at the very top, fading into dashes
    // along the upper shoulders.
    float crownCore = 1.0 - smoothstep(0.26, 0.50, aa);
    float dashA = smoothstep(0.28, 0.82, 0.5 + 0.5 * cos(ang * 24.0 + 0.6));
    float crownDash = smoothstep(0.36, 0.58, aa) * (1.0 - smoothstep(0.82, 1.04, aa)) * dashA;
    float crownIn = arcIn * (crownCore * (0.82 + 0.18 * dashA) + crownDash * 0.22) * (0.72 + 0.28 * smoothstep(0.02, 0.22, aa));

    // Thinner secondary reflection arc outside the crown.
    // Outer arc peaks at +-15 and +-45 degrees with gaps at 0, +-30, +-60.
    float dashB = smoothstep(0.30, 0.82, 0.5 - 0.5 * cos(ang * 12.0));
    float crownOut = arcOut * smoothstep(0.16, 0.30, aa) * (1.0 - smoothstep(0.82, 1.02, aa)) * (1.0 - 0.45 * smoothstep(0.34, 0.58, aa)) * dashB;

    // Short grey beaded dashes along the outer limb and inside the rim on the
    // upper shoulders.
    float limbDash = limb * smoothstep(0.45, 0.90, 0.5 + 0.5 * cos(ang * 27.0 - 0.4))
      * smoothstep(0.58, 0.84, aa) * (1.0 - smoothstep(1.02, 1.28, aa));
    float bodyGlint = arcOut * smoothstep(0.42, 0.62, aa) * (1.0 - smoothstep(0.96, 1.18, aa))
      * smoothstep(0.55, 0.90, 0.5 + 0.5 * cos(ang * 33.0 + 2.6));

    // ---- Amber refraction ------------------------------------------------
    // Warm light from the amber shoulders gathers in the thick glass at
    // 3 and 9 o'clock (stronger on the right) and breaks into diagonal facets.
    float rightSide = smoothstep(-0.25, 0.25, sin(ang));
    float amberEnd = mix(1.84, 1.98, rightSide);
    float sideAmber = smoothstep(0.96, 1.24, aa) * (1.0 - smoothstep(amberEnd - 0.13, amberEnd, aa));
    float sideAmberR = sideAmber * mix(0.36, 1.08, rightSide);
    float sidePhase = smoothstep(1.24, 1.84, aa);
    float sideBand = smoothstep(0.938, 0.956, rho) * (1.0 - smoothstep(0.987, 0.997, rho));
    float amberBand = mix(arcIn * 0.90 + arcOut * 0.55, sideBand, sidePhase);
    float bodyAmber = smoothstep(0.930, 0.975, rho) * 0.22;
    float slash = smoothstep(0.25, 0.85, 0.5 + 0.5 * cos(ang * 32.0 + rho * 58.0 + 0.7));
    float amberAmt = sideAmberR * (
      amberBand * (0.36 + 0.64 * slash)
      + bodyAmber
      + limb * (0.48 + 0.18 * slash)
    );
    amberAmt = clamp(amberAmt * uAmberStrength, 0.0, 1.2);
    vec3 amberCol = mix(uAmberDeep, uEdgeAmber, smoothstep(0.925, 0.995, rho));

    // ---- Composite (premultiplied) ---------------------------------------
    float silver = (crownIn * 1.0 + crownOut * 0.36 + limbDash * 0.32 + bodyGlint * 0.15) * uGlintStrength;
    vec3 lightCol = uGlint * silver + amberCol * amberAmt;

    vec3 r = reflect(-v, n);
    vec3 env = sampleEnvBlurred(r, uSpread, uSharp);
    // Subtle live reflection around the limb so the globe responds to motion,
    // kept low on the upper crown where the photograph reflects dark studio.
    lightCol += env * (limb * (0.018 + 0.045 * sideAmber) * uEnvBoost);

    float lightA = clamp(silver + amberAmt * 0.9, 0.0, 1.0);
    vec3 baseCol = vec3(0.004, 0.0025, 0.0018) * rim;
    float baseA = rim * 0.92;
    vec3 emitted = baseCol * (1.0 - lightA) + lightCol;
    float alpha = clamp(baseA + lightA, 0.0, 1.0);

    gl_FragColor = vec4(emitted, alpha);

    #include <colorspace_fragment>
  }
`;

// ---------------------------------------------------------------------------
// Turned gold collar. Polished metal: reflects the baked studio map plus an
// overhead strip softbox that lights the flat top bevels of each turned ring
// (cream-white highlights) while the lower bevels fall off into the dark
// tabletop, giving the crisp alternating light/dark bands of the reference.
// ---------------------------------------------------------------------------
const GOLD_VERTEX = /* glsl */ `
  varying vec3 vWorldNormal;
  varying vec3 vWorldPosition;
  varying vec3 vObjNormal;
  varying vec3 vObjPosition;

  void main() {
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldPosition = worldPosition.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    vObjNormal = normal;
    vObjPosition = position;
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const GOLD_FRAGMENT = /* glsl */ `
  uniform sampler2D uCollarMap;
  uniform vec2 uMapOffset;
  uniform vec2 uMapSize;
  uniform float uEnvStrength;
  uniform vec3 uGold;
  uniform vec3 uStripTint;
  uniform float uStrip;
  uniform float uStripLow;
  uniform float uStripHigh;
  uniform float uFloorDamp;

  varying vec3 vWorldNormal;
  varying vec3 vWorldPosition;
  varying vec3 vObjNormal;
  varying vec3 vObjPosition;

  ${ENV_HELPERS}

  // Same ACES filmic curve the renderer applies to the rest of the product
  // (exposure 1.0). Applied here only to the live metal part: the projected
  // photograph is already in display-linear space and bypasses tone mapping.
  vec3 acesFilmic(vec3 x) {
    x *= 1.0 / 0.6;
    const mat3 inM = mat3(
      0.59719, 0.07600, 0.02840,
      0.35458, 0.90834, 0.13383,
      0.04823, 0.01566, 0.83777
    );
    const mat3 outM = mat3(
       1.60475, -0.10208, -0.00327,
      -0.53108,  1.10813, -0.07276,
      -0.07367, -0.00605,  1.07602
    );
    x = inM * x;
    vec3 a = x * (x + 0.0245786) - 0.000090537;
    vec3 b = x * (0.983729 * x + 0.4329510) + 0.238081;
    x = a / b;
    x = outM * x;
    return clamp(x, 0.0, 1.0);
  }

  void main() {
    vec3 n = normalize(vWorldNormal);
    vec3 on = normalize(vObjNormal);
    vec3 v = normalize(cameraPosition - vWorldPosition);
    float ndv = clamp(dot(n, v), 0.0, 1.0);
    vec3 r = reflect(-v, n);

    // Projected reference collar (display-linear photograph).
    vec2 muv = (vObjPosition.xy - uMapOffset) / uMapSize;
    vec3 baked = texture2D(uCollarMap, muv).rgb;

    // Live polished-gold model for the sides and back: baked studio map plus
    // an overhead strip softbox that lights the up-facing turned bevels.
    vec3 env = sampleEnvBlurred(r, 0.035, 0.35) * uEnvStrength;
    float strip = smoothstep(uStripLow, uStripLow + 0.16, r.y)
      * (1.0 - smoothstep(uStripHigh - 0.10, uStripHigh, r.y));
    env += uStripTint * (strip * uStrip);
    // Below the horizon the metal mirrors the dark tabletop.
    env *= mix(uFloorDamp, 1.0, smoothstep(-0.32, 0.02, r.y));
    // Metal Fresnel: gold F0 head-on, whitening toward grazing.
    vec3 F = uGold + (vec3(1.0) - uGold) * pow(1.0 - ndv, 5.0);
    vec3 live = acesFilmic(env * F);

    // Camera-facing half uses the projection, silhouette and far half use live gold.
    float frontW = smoothstep(-0.30, 0.0, on.z);
    vec3 col = mix(live, baked, frontW);

    gl_FragColor = vec4(col, 1.0);

    #include <colorspace_fragment>
  }
`;

const PREMULTIPLIED_BLEND = {
  transparent: true,
  depthWrite: false,
  depthTest: true,
  side: THREE.FrontSide,
  blending: THREE.CustomBlending,
  blendEquation: THREE.AddEquation,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneMinusSrcAlphaFactor,
  blendEquationAlpha: THREE.AddEquation,
  blendSrcAlpha: THREE.OneFactor,
  blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
  premultipliedAlpha: true,
  toneMapped: true,
};

const ADDITIVE_BLEND = {
  transparent: true,
  depthWrite: false,
  depthTest: true,
  side: THREE.FrontSide,
  blending: THREE.AdditiveBlending,
  toneMapped: true,
};

export function createLiquidMaterial(wrapMap, envTexture) {
  return new THREE.ShaderMaterial({
    name: 'StarBoyLiquid',
    vertexShader: LIQUID_VERTEX,
    fragmentShader: LIQUID_FRAGMENT,
    uniforms: {
      uWrapMap: { value: wrapMap },
      uEnv: { value: envTexture },
      uSheen: { value: 0.11 },
      uSheenTint: { value: new THREE.Vector3(1.0, 0.80, 0.52) },
    },
    toneMapped: false,
  });
}

export function createGlassMaterial(envTexture) {
  return new THREE.ShaderMaterial({
    name: 'StarBoyGlass',
    vertexShader: VERTEX,
    fragmentShader: GLASS_FRAGMENT,
    uniforms: {
      uEnv: { value: envTexture },
      uEnvBoost: { value: 1.0 },
      uSpread: { value: 0.012 },
      uSharp: { value: 0.22 },
      uFresnelGain: { value: 0.55 },
      uFresnelPower: { value: 6.4 },
      uAmberTint: { value: new THREE.Vector3(1.0, 0.72, 0.36) },
      uFootTint: { value: new THREE.Vector3(0.86, 0.90, 1.0) },
    },
    ...ADDITIVE_BLEND,
  });
}

export function createGoldMaterial(envTexture, collarMap) {
  return new THREE.ShaderMaterial({
    name: 'StarBoyGold',
    vertexShader: GOLD_VERTEX,
    fragmentShader: GOLD_FRAGMENT,
    uniforms: {
      uEnv: { value: envTexture },
      uCollarMap: { value: collarMap },
      uMapOffset: { value: new THREE.Vector2(-0.40, 0.54) },
      uMapSize: { value: new THREE.Vector2(0.80, 0.292) },
      uEnvStrength: { value: 1.2 },
      uGold: { value: new THREE.Vector3(1.0, 0.76, 0.38) },
      uStripTint: { value: new THREE.Vector3(1.0, 0.90, 0.72) },
      uStrip: { value: 1.6 },
      uStripLow: { value: 0.34 },
      uStripHigh: { value: 0.96 },
      uFloorDamp: { value: 0.10 },
    },
    toneMapped: false,
  });
}

export function createCapShellMaterial(envTexture) {
  return new THREE.ShaderMaterial({
    name: 'StarBoyCapGlobe',
    vertexShader: SHELL_VERTEX,
    fragmentShader: SHELL_FRAGMENT,
    uniforms: {
      uEnv: { value: envTexture },
      uEnvBoost: { value: 1.0 },
      uSpread: { value: 0.02 },
      uSharp: { value: 0.2 },
      uAmberDeep: { value: new THREE.Color('#5a2207') },
      uEdgeAmber: { value: new THREE.Color('#f08a1e') },
      uGlint: { value: new THREE.Color('#eceef2') },
      uAmberStrength: { value: 1.0 },
      uGlintStrength: { value: 0.94 },
    },
    ...PREMULTIPLIED_BLEND,
    toneMapped: false,
  });
}
