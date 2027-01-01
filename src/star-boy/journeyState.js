// Shared, render-loop-free bridge between the DOM scroll journey and the R3F scene.
// The website writes scroll/dock state here; the 3D stage reads it inside useFrame
// and owns user drag/inertia state locally so the DOM never re-renders per frame.
export const journeyState = {
  // Journey / DOM-driven values
  rx: 0,
  ry: 0,
  scrollYaw: 0,
  scale: 0.9,
  opacity: 1,
  mode: 'hero', // hero | approach | product | docked
  pointerX: 0,
  pointerY: 0,
  reduced: false,
  ready: false,
  focused: false,
  autoRotate: false,
  zoom: 1,
  dragSensitivity: 1,
  backView: false,
  deviceTiltX: 0,
  deviceTiltY: 0,

  // Interaction values owned by the 3D stage
  targetYaw: 0,
  targetPitch: 0,
  spinYaw: 0,
  spinPitch: 0,
  dragging: false,
};

export function resetJourneyInteraction() {
  journeyState.targetYaw = 0;
  journeyState.targetPitch = 0;
  journeyState.scrollYaw = 0;
  journeyState.spinYaw = 0;
  journeyState.spinPitch = 0;
  journeyState.pointerX = 0;
  journeyState.pointerY = 0;
  journeyState.dragging = false;
}
