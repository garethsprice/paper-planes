// The fan of cameras behind a hologram. Every view looks the same way from a
// slightly different spot along the camera's right axis, with its frustum
// sheared so that all views agree at the focus distance. That distance lands
// on the surface of the display, where the image is sharpest.

import * as THREE from 'three';

/** Portrait panels crop the sides of the app's landscape shots; opening the
 *  lens by this much keeps the terrain and flock in frame. */
const WIDEN = 1.3;

export type ViewSettings = {
  /** Distance from the camera to the display surface, in world units. */
  focus: number;
  /** How far the outermost views see infinity shift, as a fraction of half
   *  the picture's width. More is deeper, and blurrier away from the focus. */
  depth: number;
  aspect: number;
};

export function updateView(
  view: THREE.PerspectiveCamera, master: THREE.PerspectiveCamera,
  index: number, count: number, { focus, depth, aspect }: ViewSettings,
): void {
  const across = 2 * (index + 0.5) / count - 1; // -1 leftmost … 1 rightmost
  const tan = Math.tan(master.fov * Math.PI / 360) * WIDEN;
  const offset = across * depth * focus * tan * aspect;
  const { near, far } = master;
  const halfH = near * tan, halfW = halfH * aspect, shear = offset * near / focus;
  view.position.set(offset, 0, 0).applyQuaternion(master.quaternion).add(master.position);
  view.quaternion.copy(master.quaternion);
  view.updateMatrixWorld();
  view.near = near; view.far = far;
  view.projectionMatrix.makePerspective(-halfW - shear, halfW - shear, halfH, -halfH, near, far);
  view.projectionMatrixInverse.copy(view.projectionMatrix).invert();
}
