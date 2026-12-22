// Looking Glass output. The app keeps its own camera, director and controls;
// this draws the scene once per view into a quilt, then interleaves the views
// for the display's lens and copies the result to a window on that display.
// The main window shows the centre view as a preview.
//
// Like the headset path this skips the composer (bloom would bleed between
// neighbouring views), so tone mapping happens in the materials.

import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { connectBridge, type HologramDisplay } from './bridge.ts';
import { updateView } from './views.ts';

const FOCUS_MIN = 3;
const FOCUS_MAX = 45;
const FOCUS_EASE = 1.6;    // 1/s
const FOCUS_NO_SUBJECT = 12;

/** View resolution relative to Bridge's suggestion. The antialiased quilt is
 *  most of the frame's cost, and the lens (about 234 strips across on a
 *  Looking Glass Go) can't resolve the full 372 pixels per view. */
const VIEW_SCALE = 0.82;

const VERT = /* glsl */ `
  in vec3 position;
  out vec2 vUv;
  void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;
// Each red, green and blue stripe sits under a different part of the lens and
// so belongs to a different view; blend the two views nearest to it.
const FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uQuilt;
  uniform vec2 uTiles;
  uniform vec2 uInset; // half a texel, in tile UV: keeps filtering inside a tile
  uniform float uPitch, uTilt, uCenter, uSubpixel;
  uniform bool uInvert, uPreview;
  in vec2 vUv;
  out vec4 color;
  vec3 view(float index) {
    vec2 tile = vec2(mod(index, uTiles.x), floor((index + 0.5) / uTiles.x));
    return texture(uQuilt, (tile + clamp(vUv, uInset, 1.0 - uInset)) / uTiles).rgb;
  }
  void main() {
    float count = uTiles.x * uTiles.y;
    if (uPreview) { color = vec4(view(floor(count * 0.5)), 1.0); return; }
    vec3 mixed;
    for (int i = 0; i < 3; i++) {
      float across = fract((vUv.x + float(i) * uSubpixel + vUv.y * uTilt) * uPitch - uCenter);
      if (uInvert) across = 1.0 - across;
      float at = clamp(across * count - 0.5, 0.0, count - 1.0);
      float left = floor(at);
      mixed[i] = mix(view(left)[i], view(min(left + 1.0, count - 1.0))[i], at - left);
    }
    color = vec4(mixed, 1.0);
  }
`;

export type Hologram = {
  display: HologramDisplay;
  /** See ViewSettings.depth. */
  depth: number;
  /** @param subject point to keep on the display surface, if there is one */
  render(camera: THREE.PerspectiveCamera, subject: THREE.Vector3 | null, dt: number): void;
  stop(): void;
};

/** Position a window on another display. Chrome asks for permission once;
 *  without it the window opens nearby and can be dragged across. */
async function allowPlacement(): Promise<void> {
  try { await (window as any).getScreenDetails?.(); } catch { /* declined */ }
}

export async function startHologram(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  { askPlacement, onStop }: { askPlacement: boolean; onStop: () => void },
): Promise<Hologram> {
  const bridge = await connectBridge();
  const { display } = bridge;
  const { width, height, quilt } = display;
  if (askPlacement) await allowPlacement();
  const popup = window.open('', 'paper-planes-hologram',
    `popup,left=${display.x},top=${display.y},width=${width},height=${height}`);
  if (!popup) throw new Error('The browser blocked the Looking Glass window. Press the button to open it');

  // ----- output window -----
  const doc = popup.document;
  doc.title = 'Paper Planes · Looking Glass (double-click for fullscreen)';
  doc.body.replaceChildren();
  doc.body.style.cssText = 'margin:0;overflow:hidden;background:#000;cursor:none';
  const screen = doc.createElement('canvas');
  screen.width = width; screen.height = height;
  // One canvas pixel per panel pixel, or the lens pattern falls apart.
  const fit = () => { screen.style.cssText = `display:block;width:${width / popup.devicePixelRatio}px`; };
  fit();
  popup.addEventListener('resize', fit);
  doc.body.append(screen);
  const context = screen.getContext('2d', { alpha: false })!;
  const fullscreen = () => { doc.documentElement.requestFullscreen().catch(() => { /* ignore */ }); };
  doc.addEventListener('dblclick', fullscreen);
  // The app's shortcuts keep working while this window has the keyboard.
  for (const type of ['keydown', 'keyup'] as const) doc.addEventListener(type, (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key.toLowerCase() === 'f') { if (type === 'keydown') fullscreen(); return; }
    document.dispatchEvent(new KeyboardEvent(type, { key: e.key }));
  });

  // ----- quilt and lens -----
  const count = quilt.columns * quilt.rows;
  const tileW = Math.round(quilt.width / quilt.columns * VIEW_SCALE);
  const tileH = Math.round(quilt.height / quilt.rows * VIEW_SCALE);
  const target = new THREE.WebGLRenderTarget(tileW * quilt.columns, tileH * quilt.rows, {
    samples: 2, stencilBuffer: false, colorSpace: THREE.SRGBColorSpace,
    internalFormat: 'RGBA8', // values are stored already encoded for display
  });
  // Makes three.js tone map and encode in the materials, as for a headset.
  (target as THREE.WebGLRenderTarget & { isXRRenderTarget: boolean }).isXRRenderTarget = true;
  const views = Array.from({ length: count }, (_, i) => {
    const view = new THREE.PerspectiveCamera() as THREE.PerspectiveCamera & { viewport: THREE.Vector4 };
    view.viewport = new THREE.Vector4(
      (i % quilt.columns) * tileW, Math.floor(i / quilt.columns) * tileH, tileW, tileH);
    return view;
  });
  const fan = new THREE.ArrayCamera(views);
  const lens = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: FRAG,
    depthTest: false, depthWrite: false,
    uniforms: {
      uQuilt: { value: target.texture },
      uTiles: { value: new THREE.Vector2(quilt.columns, quilt.rows) },
      uInset: { value: new THREE.Vector2(0.5 / tileW, 0.5 / tileH) },
      uPitch: { value: display.pitch }, uTilt: { value: display.tilt },
      uCenter: { value: display.center }, uSubpixel: { value: display.subpixel },
      uInvert: { value: display.invert }, uPreview: { value: false },
    },
  });
  const quad = new FullScreenQuad(lens);

  // three.js sizes points for the canvas height, but each view is far shorter.
  const pointScale = tileH / height;
  const scalePoints = (factor: number) => scene.traverse((o) => {
    if (o instanceof THREE.Points && o.material instanceof THREE.PointsMaterial) o.material.size *= factor;
  });
  scalePoints(pointScale);

  const canvas = renderer.domElement;
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
  document.body.classList.add('hologram');
  void bridge.showWindow(false);

  let focus = FOCUS_NO_SUBJECT;
  let stopped = false;
  const forward = new THREE.Vector3(), toSubject = new THREE.Vector3();

  const hologram: Hologram = {
    display,
    depth: 0.3,
    render(camera, subject, dt) {
      camera.updateMatrixWorld();
      let wanted = FOCUS_NO_SUBJECT;
      if (subject) {
        const distance = toSubject.copy(subject).sub(camera.position).dot(camera.getWorldDirection(forward));
        if (distance > 1) wanted = THREE.MathUtils.clamp(distance, FOCUS_MIN, FOCUS_MAX);
      }
      focus += (wanted - focus) * (1 - Math.exp(-FOCUS_EASE * Math.min(dt, 0.1)));

      const settings = { focus, depth: hologram.depth, aspect: width / height };
      views.forEach((view, i) => updateView(view, camera, i, count, settings));
      // The fan itself is only used for culling: a wide view from the middle.
      fan.position.copy(camera.position);
      fan.quaternion.copy(camera.quaternion);
      fan.projectionMatrix.makePerspective(-camera.near * 2, camera.near * 2, camera.near * 2, -camera.near * 2, camera.near, camera.far);
      fan.projectionMatrixInverse.copy(fan.projectionMatrix).invert();

      renderer.setRenderTarget(target);
      renderer.render(scene, fan);
      renderer.setRenderTarget(null);
      lens.uniforms.uPreview.value = false;
      quad.render(renderer);
      context.drawImage(canvas, 0, 0);
      lens.uniforms.uPreview.value = true;
      quad.render(renderer);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      popup.removeEventListener('pagehide', hologram.stop);
      popup.close();
      scalePoints(1 / pointScale);
      target.dispose(); lens.dispose(); quad.dispose();
      document.body.classList.remove('hologram');
      void bridge.showWindow(true);
      onStop();
    },
  };
  popup.addEventListener('pagehide', hologram.stop);
  window.addEventListener('pagehide', () => popup.close());
  return hologram;
}
