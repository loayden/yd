import React, { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useLoader, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { journeyState } from './journeyState.js';
import { makeModel, TEXTURE_URLS, LIQUID_URLS, COLLAR_URL, MODEL } from './model.js';
import { createStudioEnvironment, ENV_URL } from './studioEnv.js';
import { createGlassMaterial, createCapShellMaterial, createLiquidMaterial, createGoldMaterial } from './glassMaterial.js';

const DEG = Math.PI / 180;

const QUALITY = {
  high: { dpr: [1, 2], textureAnisotropy: 8 },
  medium: { dpr: [1, 1.5], textureAnisotropy: 4 },
  low: { dpr: [1, 1.3], textureAnisotropy: 2 },
};

function ReadySignal({ onReady }) {
  const frames = useRef(0);
  const fired = useRef(false);
  useFrame(() => {
    if (fired.current) return;
    frames.current += 1;
    if (frames.current >= 3) {
      fired.current = true;
      window.requestAnimationFrame(() => onReady?.());
    }
  });
  return null;
}

function StarBoyBottle({ geometries, materials }) {
  const bottleRef = useRef(null);
  const pose = useRef({ yaw: 0, pitch: 0 });
  const scratch = useRef(new THREE.Euler(0, 0, 0, 'XYZ'));
  const coarsePointer = useMemo(() => window.matchMedia('(pointer: coarse)').matches, []);

  useFrame((state, delta) => {
    const group = bottleRef.current;
    if (!group) return;
    const dt = Math.min(delta, 0.05);
    const t = state.clock.elapsedTime;
    const j = journeyState;
    const p = pose.current;

    // Inertia: drag velocity decays into extra yaw/pitch after release.
    if (!j.dragging && !j.reduced) {
      if (Math.abs(j.spinYaw) > 0.0002 || Math.abs(j.spinPitch) > 0.0002) {
        j.targetYaw += j.spinYaw * dt;
        j.targetPitch = Math.max(-0.58, Math.min(0.58, j.targetPitch + j.spinPitch * dt));
        const decay = Math.exp(-4.4 * dt);
        j.spinYaw *= decay;
        j.spinPitch *= Math.exp(-5.6 * dt);
        if (Math.abs(j.spinYaw) < 0.0005) j.spinYaw = 0;
        if (Math.abs(j.spinPitch) < 0.0005) j.spinPitch = 0;
      }

      // When the bottle docks onto the Star Boy card or hovers over it, ease
      // any spun pose back to a presentable front view.
      if (!j.autoRotate && (j.mode === 'docked' || j.mode === 'product' || j.mode === 'approach')) {
        const side = j.backView ? Math.PI : 0;
        const nearestFront = Math.round((j.targetYaw - side) / (Math.PI * 2)) * Math.PI * 2 + side;
        const ease = 1 - Math.exp(-(j.mode === 'product' && !j.focused ? 4.8 : 2.6) * dt);
        j.targetYaw += (nearestFront - j.targetYaw) * ease;
        j.targetPitch += (0 - j.targetPitch) * ease;
        j.spinYaw *= Math.exp(-5 * dt);
        j.spinPitch *= Math.exp(-5 * dt);
      }
    }
    if (j.autoRotate && j.focused && !j.dragging) j.targetYaw += dt * 0.38;

    const damp = j.reduced ? 38 : j.dragging ? 18 : 7.2;
    const follow = 1 - Math.exp(-damp * dt);
    p.yaw += (j.targetYaw - p.yaw) * follow;
    p.pitch += (j.targetPitch - p.pitch) * follow;

    const interactive = j.mode === 'docked' || j.mode === 'product';
    const idleSway = j.reduced || coarsePointer || j.focused
      ? 0
      : j.mode === 'docked'
        ? Math.sin(t * 0.62) * 0.085
        : Math.sin(t * 0.46) * (interactive ? 0.008 : 0.024);
    const pointerAccent = !j.reduced && j.mode === 'hero' && !j.dragging ? 1 : 0;
    const tiltYaw = j.pointerX * 0.055 * pointerAccent + (j.focused ? j.deviceTiltX * 0.16 : 0);
    const tiltPitch = -j.pointerY * 0.032 * pointerAccent + (j.focused ? -j.deviceTiltY * 0.12 : 0);

    const basePitch = j.focused ? 0 : j.rx * DEG;
    const baseYaw = j.focused ? 0 : j.scrollYaw + j.ry * DEG;
    const bob = j.reduced || coarsePointer || j.focused ? 0 : j.mode === 'docked' ? Math.sin(t * 0.8) * 0.006 : Math.sin(t * 0.58) * 0.009;

    scratch.current.set(
      Math.max(-0.68, Math.min(0.68, basePitch * 0.85 + p.pitch + tiltPitch)),
      baseYaw + p.yaw + idleSway + tiltYaw,
      0,
      'XYZ',
    );
    group.rotation.copy(scratch.current);
    group.scale.setScalar(j.zoom || 1);
    group.position.y = bob;
  });

  return (
    <group ref={bottleRef}>
      {/* Inner amber juice */}
      <mesh geometry={geometries.liquidGeometry} material={materials.liquid} />

      {/* Printed shield label (front only), scalloped band and base filigree
          as full-perimeter wraps so they stay continuous from every angle */}
      <mesh geometry={geometries.labelGeometry} material={materials.label} />
      <mesh geometry={geometries.bandGeometry} material={materials.band} />
      <mesh geometry={geometries.baseOrnamentGeometry} material={materials.base} />

      {/* Thick clear glass flacon: Fresnel mirror reflector, drawn after opaque parts */}
      <mesh geometry={geometries.glassGeometry} material={materials.glass} renderOrder={2} />

      {/* Turned gold collar */}
      <mesh geometry={geometries.collarGeometry} material={materials.gold} />

      {/* Glossy black lacquer ball inside the clear glass globe */}
      <mesh geometry={geometries.capGeometry} material={materials.cap} position={[0, MODEL.capCenterY, 0]} />
      <mesh
        geometry={geometries.capShellGeometry}
        material={materials.capShell}
        position={[0, MODEL.capCenterY, 0]}
        renderOrder={4}
      />
    </group>
  );
}

export function StarBoyScene({ config, onReady }) {
  const scene = useThree((state) => state.scene);
  const geometries = useMemo(() => makeModel(), []);
  const loaded = useLoader(THREE.TextureLoader, [...TEXTURE_URLS, ...LIQUID_URLS, COLLAR_URL, ENV_URL]);
  const textures = loaded.slice(0, TEXTURE_URLS.length);
  const liquidMaps = loaded.slice(TEXTURE_URLS.length, TEXTURE_URLS.length + LIQUID_URLS.length);
  const collarSource = loaded[loaded.length - 2];
  const envSource = loaded[loaded.length - 1];
  const envTexture = useMemo(() => createStudioEnvironment(envSource), [envSource]);

  useEffect(() => {
    if (!envTexture) return undefined;
    scene.environment = envTexture;
    scene.environmentIntensity = 1.0;
    return () => {
      if (scene.environment === envTexture) scene.environment = null;
      envTexture.dispose();
    };
  }, [scene, envTexture]);

  const configuredTextures = useMemo(() => {
    const [labelMap, bandMap, baseMap] = textures;
    const [liquidWrap] = liquidMaps;
    for (const map of [labelMap, bandMap, baseMap, liquidWrap]) {
      map.colorSpace = THREE.SRGBColorSpace;
      map.anisotropy = config.textureAnisotropy;
      map.wrapS = THREE.ClampToEdgeWrapping;
      map.wrapT = THREE.ClampToEdgeWrapping;
      map.minFilter = THREE.LinearMipmapLinearFilter;
      map.magFilter = THREE.LinearFilter;
      map.generateMipmaps = true;
      map.needsUpdate = true;
    }
    // Perimeter wraps and the liquid wrap run once around the bottle, so they
    // repeat across the back seam.
    for (const map of [bandMap, baseMap, liquidWrap]) {
      map.wrapS = THREE.RepeatWrapping;
    }
    for (const map of [labelMap, bandMap, baseMap]) {
      map.channel = 0;
    }
    // Gold collar projection: stores pre-ACES radiance, so it is sampled as
    // plain (sRGB-decoded) colour data by the custom shader.
    const collarMap = collarSource;
    collarMap.colorSpace = THREE.SRGBColorSpace;
    collarMap.anisotropy = config.textureAnisotropy;
    collarMap.wrapS = THREE.ClampToEdgeWrapping;
    collarMap.wrapT = THREE.ClampToEdgeWrapping;
    collarMap.minFilter = THREE.LinearMipmapLinearFilter;
    collarMap.magFilter = THREE.LinearFilter;
    collarMap.generateMipmaps = true;
    collarMap.needsUpdate = true;

    return [labelMap, bandMap, baseMap, liquidWrap, collarMap];
  }, [textures, liquidMaps, collarSource, config.textureAnisotropy]);

  const materials = useMemo(() => {
    const [label, band, base, liquidWrap, collarMap] = configuredTextures;

    // Printed artwork (label, scalloped border, base filigree) is mapped 1:1
    // from the reference and already carries the final paper-white / ink-black
    // contrast. It behaves like bright matte studio paper: a diffuse response
    // to the studio light plus a little self-emission, with the specular lobe
    // switched off so the ink blacks stay deep, and it skips the filmic curve
    // so the print reproduces the reference tones.
    const printed = (map, alphaThreshold, emissiveIntensity, envMapIntensity) => new THREE.MeshPhysicalMaterial({
      map,
      color: '#ffffff',
      roughness: 1,
      metalness: 0,
      specularIntensity: 0,
      emissive: '#ffffff',
      emissiveMap: map,
      emissiveIntensity,
      envMapIntensity,
      transparent: false,
      alphaTest: alphaThreshold,
      alphaToCoverage: true,
      toneMapped: false,
      side: THREE.FrontSide,
    });

    const labelMaterial = printed(label, 0.16, 0.80, 0.03);
    // The paper label is the only front-only print: let it dissolve into the
    // clean amber as it turns edge-on instead of bunching into a white ribbon
    // at the silhouette. Wraps stay fully opaque all the way round.
    labelMaterial.onBeforeCompile = (shader) => {
      // The label is printed on the front panel: fade the whole sheet by how
      // squarely its forward axis still faces the camera (gone by ~72 deg
      // yaw, before it would wrap around the side silhouette as a ribbon),
      // and feather its leading edge per fragment as it grazes the view ray.
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           varying float vSbPlaneFace;`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           vec3 sbWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
           vec3 sbWFwd = normalize(mat3(modelMatrix) * vec3(0.0, 0.0, 1.0));
           vSbPlaneFace = dot(sbWFwd, normalize(cameraPosition - sbWPos));`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           varying float vSbPlaneFace;`,
        )
        .replace(
          '#include <alphatest_fragment>',
          `float sbFacing = abs(dot(normalize(vNormal), normalize(vViewPosition)));
           diffuseColor.a *= smoothstep(0.30, 0.62, vSbPlaneFace) * smoothstep(0.05, 0.20, sbFacing);
           #include <alphatest_fragment>`,
        );
    };
    labelMaterial.customProgramCacheKey = () => 'star-boy-label-fade';
    const bandMaterial = printed(band, 0.12, 0.80, 0.03);
    const baseMaterial = printed(base, 0.12, 0.80, 0.03);

    const glassMaterial = createGlassMaterial(envTexture);
    const capShellMaterial = createCapShellMaterial(envTexture);
    const liquidMaterial = createLiquidMaterial(liquidWrap, envTexture);

    const goldMaterial = createGoldMaterial(envTexture, collarMap);

    const capMaterial = new THREE.MeshPhysicalMaterial({
      color: '#020202',
      roughness: 0.03,
      metalness: 0,
      clearcoat: 1,
      clearcoatRoughness: 0.02,
      envMapIntensity: 0.96,
      ior: 1.6,
      specularIntensity: 1,
    });

    return {
      label: labelMaterial,
      band: bandMaterial,
      base: baseMaterial,
      glass: glassMaterial,
      capShell: capShellMaterial,
      liquid: liquidMaterial,
      gold: goldMaterial,
      cap: capMaterial,
    };
  }, [configuredTextures, envTexture]);

  useEffect(() => () => {
    Object.values(materials).forEach((material) => material.dispose());
    Object.values(geometries).forEach((geometry) => geometry.dispose());
  }, [materials, geometries]);

  return (
    <>
      <StarBoyBottle geometries={geometries} materials={materials} />
      <ReadySignal onReady={onReady} />
    </>
  );
}

// ---------------- Canvas wrapper + pointer interaction ----------------

export default function StarBoyStage({ quality = 'high', onReady, onInteraction, onTap, onZoomChange, onReset }) {
  const config = QUALITY[quality] || QUALITY.high;
  const gesture = useRef({ id: null, startX: 0, startY: 0, lastX: 0, lastY: 0, lastT: 0, startYaw: 0, startPitch: 0, moved: false, lastTapTime: 0, lastTapX: 0, lastTapY: 0 });
  const [dragging, setDragging] = useState(false);
  const [paused, setPaused] = useState(false);
  const stageRef = useRef(null);

  useEffect(() => {
    const syncPaused = () => setPaused(document.body.classList.contains('no-scroll'));
    const observer = new MutationObserver(syncPaused);
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    syncPaused();
    return () => observer.disconnect();
  }, []);

  useEffect(() => () => {
    journeyState.dragging = false;
  }, []);

  function endGesture(event, allowInertia) {
    const g = gesture.current;
    if (g.id === null || (event && event.pointerId !== g.id)) return;
    if (event?.currentTarget?.hasPointerCapture?.(g.id)) {
      try { event.currentTarget.releasePointerCapture(g.id); } catch { /* noop */ }
    }
    g.id = null;
    journeyState.dragging = false;
    setDragging(false);
    if (!allowInertia || !g.moved || journeyState.reduced) {
      journeyState.spinYaw = 0;
      journeyState.spinPitch = 0;
    } else {
      journeyState.spinYaw = Math.max(-6.5, Math.min(6.5, journeyState.spinYaw));
      journeyState.spinPitch = Math.max(-1.6, Math.min(1.6, journeyState.spinPitch));
    }
    g.moved = false;
  }

  function handlePointerDown(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (gesture.current.id !== null) return;
    // Keep the browser from starting a text selection / native drag on the
    // overlaying hero copy while the visitor spins the flacon.
    if (event.pointerType !== 'touch') event.preventDefault();
    const g = gesture.current;
    g.id = event.pointerId;
    g.startX = event.clientX;
    g.startY = event.clientY;
    g.lastX = event.clientX;
    g.lastY = event.clientY;
    g.lastT = performance.now();
    g.startYaw = journeyState.targetYaw;
    g.startPitch = journeyState.targetPitch;
    g.moved = false;
    onInteraction?.();
    journeyState.dragging = true;
    journeyState.spinYaw = 0;
    journeyState.spinPitch = 0;
    if (event.pointerType !== 'touch') {
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* noop */ }
    }
  }

  function handlePointerMove(event) {
    const g = gesture.current;
    if (g.id === null) {
      // Hover-only parallax while the pointer is over the flacon itself; the
      // stage sits above the hero artwork, so it needs to feed the same shared
      // pointer values the hero section writes around it.
      if (event.pointerType !== 'touch' && !journeyState.reduced) {
        const rect = event.currentTarget.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          journeyState.pointerX = Math.max(-1, Math.min(1, ((event.clientX - rect.left) / rect.width - 0.5) * 2));
          journeyState.pointerY = Math.max(-1, Math.min(1, ((event.clientY - rect.top) / rect.height - 0.5) * 2));
        }
      }
      return;
    }
    if (event.pointerId !== g.id) return;
    const totalX = event.clientX - g.startX;
    const totalY = event.clientY - g.startY;
    if (!g.moved) {
      if (Math.abs(totalX) < 4 && Math.abs(totalY) < 5) return;
      // Let vertical touch gestures scroll the page naturally.
      if (event.pointerType === 'touch' && Math.abs(totalY) > Math.abs(totalX) * 1.05) {
        endGesture(event, false);
        return;
      }
      g.moved = true;
      event.preventDefault();
      g.lastX = event.clientX;
      g.lastY = event.clientY;
      g.lastT = performance.now();
      if (event.pointerType === 'touch') {
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* noop */ }
      }
      return;
    }
    const now = performance.now();
    const dt = Math.max(8, now - g.lastT) / 1000;
    const dx = event.clientX - g.lastX;
    const dy = event.clientY - g.lastY;
    const sensitivity = journeyState.dragSensitivity || 1;
    const rotX = 0.0078 * sensitivity;
    const rotY = 0.0048 * sensitivity;
    journeyState.targetYaw = g.startYaw + totalX * rotX;
    journeyState.targetPitch = Math.max(-0.58, Math.min(0.58, g.startPitch + totalY * rotY));
    const instYaw = (dx * rotX) / dt;
    const instPitch = (dy * rotY) / dt;
    journeyState.spinYaw = journeyState.spinYaw * 0.62 + instYaw * 0.38;
    journeyState.spinPitch = journeyState.spinPitch * 0.62 + instPitch * 0.38;
    g.lastX = event.clientX;
    g.lastY = event.clientY;
    g.lastT = now;
  }

  function handleDoubleClick() {
    const twoPi = Math.PI * 2;
    journeyState.targetYaw = Math.round(journeyState.targetYaw / twoPi) * twoPi;
    journeyState.targetPitch = 0;
    journeyState.backView = false;
    journeyState.spinYaw = 0;
    journeyState.spinPitch = 0;
    onReset?.();
  }

  function handleKeyDown(event) {
    if ((event.key === 'Enter' || event.key === ' ') && !event.repeat) {
      event.preventDefault();
      onTap?.();
      onInteraction?.();
      return;
    }
    const step = 0.32 * (journeyState.dragSensitivity || 1);
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      journeyState.targetYaw += event.key === 'ArrowLeft' ? -step : step;
      journeyState.spinYaw = 0;
      onInteraction?.();
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      journeyState.targetPitch = Math.max(-0.58, Math.min(0.58, journeyState.targetPitch + (event.key === 'ArrowUp' ? -step : step)));
      onInteraction?.();
    } else if (event.key.toLowerCase() === 'r' || event.key === 'Home') {
      event.preventDefault();
      journeyState.targetYaw = 0;
      journeyState.targetPitch = 0;
      journeyState.backView = false;
      journeyState.spinYaw = 0;
      journeyState.spinPitch = 0;
      onReset?.();
      onInteraction?.();
    } else if (event.key === '+' || event.key === '=') {
      journeyState.zoom = Math.min(1.5, (journeyState.zoom || 1) + 0.1);
      onZoomChange?.(journeyState.zoom);
    } else if (event.key === '-') {
      journeyState.zoom = Math.max(0.7, (journeyState.zoom || 1) - 0.1);
      onZoomChange?.(journeyState.zoom);
    }
  }

  return (
    <div
      ref={stageRef}
      className={`star-boy-stage ${dragging ? 'is-dragging' : ''}`}
      role="application"
      tabIndex={0}
      aria-label="Interactive 3D STAR BOY perfume bottle. Press Enter to explore bottle details, drag or use arrow keys to rotate and tilt; press R or Home to reset."
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
       onPointerUp={(event) => {
         const g = gesture.current;
         const wasTap = g.id === event.pointerId && !g.moved;
         if (wasTap) onTap?.();
          if (wasTap && event.pointerType === 'touch') {
           const now = performance.now();
           if (now - g.lastTapTime < 340 && Math.hypot(event.clientX - g.lastTapX, event.clientY - g.lastTapY) < 28) {
             handleDoubleClick();
             g.lastTapTime = 0;
           } else {
             g.lastTapTime = now;
             g.lastTapX = event.clientX;
             g.lastTapY = event.clientY;
           }
         }
         endGesture(event, true);
       }}
      onPointerCancel={(event) => endGesture(event, false)}
      onPointerLeave={(event) => {
        if (gesture.current.id === null && event.pointerType !== 'touch') {
          journeyState.pointerX = 0;
          journeyState.pointerY = 0;
        }
      }}
      onLostPointerCapture={(event) => {
        if (gesture.current.id !== null) endGesture(event, false);
      }}
      onDoubleClick={handleDoubleClick}
      onKeyDown={handleKeyDown}
    >
      <Canvas
        frameloop={paused ? 'never' : 'always'}
        dpr={config.dpr}
        resize={{ offsetSize: true }}
        camera={{ fov: MODEL.cameraFov, near: 1, far: 80, position: [0, 0, MODEL.cameraZ] }}
         gl={{ alpha: true, antialias: quality !== 'low', powerPreference: 'high-performance', stencil: false }}
        onCreated={({ gl }) => {
          gl.setClearColor(0x000000, 0);
          gl.toneMapping = THREE.ACESFilmicToneMapping;
          gl.toneMappingExposure = 1.0;
          gl.outputColorSpace = THREE.SRGBColorSpace;
        }}
      >
        <Suspense fallback={null}>
          <StarBoyScene config={config} onReady={onReady} />
        </Suspense>
      </Canvas>
    </div>
  );
}
