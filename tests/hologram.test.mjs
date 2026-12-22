import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { updateView } from '../src/hologram/views.ts';
import { parseDevice } from '../src/hologram/bridge.ts';

const settings = { focus: 10, depth: 0.35, aspect: 0.5625 };
function project(point, index) {
  const master = new THREE.PerspectiveCamera(55, 1, 0.1, 200);
  master.position.set(3, 5, 20); master.lookAt(-2, 1, 0); master.rotateZ(0.2); master.updateMatrixWorld();
  const view = new THREE.PerspectiveCamera();
  updateView(view, master, index, 66, settings);
  // points are given in the master camera's space
  return point.clone().applyMatrix4(master.matrixWorld).applyMatrix4(view.matrixWorldInverse).applyMatrix4(view.projectionMatrix);
}

test('all hologram views agree at the focus distance', () => {
  for (const i of [0, 20, 65]) {
    const a = project(new THREE.Vector3(1, 2, -10), i), b = project(new THREE.Vector3(1, 2, -10), 33);
    assert.ok(a.distanceTo(b) < 1e-6);
  }
});
test('views run left to right and distant shift stays within the depth setting', () => {
  const far = new THREE.Vector3(0, 0, -1e6), near = new THREE.Vector3(0, 0, -5);
  assert.ok(project(far, 65).x > project(far, 0).x, 'the background moves with the viewer');
  assert.ok(project(near, 65).x < project(near, 0).x, 'the foreground moves against them');
  assert.ok(Math.abs(project(far, 65).x) <= 0.35 && Math.abs(project(far, 65).x) > 0.3);
});
test('Bridge records become lens numbers, and ordinary monitors are skipped', () => {
  const v = (value) => ({ value });
  assert.equal(parseDevice({ calibration: v(''), defaultQuilt: v('{}'), windowCoords: v({ x: 0, y: 0 }) }), null);
  const d = parseDevice({
    calibration: v(JSON.stringify({ serial: 'LKG-E1', DPI: v(491), center: v(0.2), flipImageX: v(0), invView: v(1), pitch: v(80), screenW: v(1440), screenH: v(2560), slope: v(-6.6) })),
    defaultQuilt: v('{"quiltX":4092,"quiltY":4092,"tileX":11,"tileY":6}'), windowCoords: v({ x: -1440, y: 0 }),
  });
  assert.equal(d.x, -1440); assert.equal(d.quilt.columns * d.quilt.rows, 66);
  assert.ok(Math.abs(d.pitch - 80 * 1440 / 491 * Math.cos(Math.atan(1 / 6.6))) < 1e-9);
  assert.ok(Math.abs(d.tilt + 2560 / (1440 * 6.6)) < 1e-9);
});
