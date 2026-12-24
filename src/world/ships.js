// PLACEHOLDER
import * as THREE from 'three';
export function createFleet({ scene }) {
  const live = new Map();
  const geo = new THREE.PlaneGeometry(1, 1);
  return {
    update(dt, t, ships) {
      const seen = new Set();
      for (const s of ships) {
        seen.add(s.i);
        let m = live.get(s.i);
        if (!m) { m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: s.color })); scene.add(m); live.set(s.i, m); }
        m.position.set(s.x, s.y, -s.depth); m.scale.set(s.w, s.h, 1); m.updateMatrixWorld();
      }
      for (const [i, m] of live) if (!seen.has(i)) { scene.remove(m); live.delete(i); }
    },
    resize() {},
    vertices(i) {
      const m = live.get(i); if (!m) return [];
      return [[-.5, -.5], [.5, -.5], [.5, .5], [-.5, .5]].map(([x, y]) => new THREE.Vector3(x, y, 0).applyMatrix4(m.matrixWorld));
    },
  };
}
