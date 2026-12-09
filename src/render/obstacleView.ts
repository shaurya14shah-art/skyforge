// Obstacles as model-railway shapes: white card buildings with ink edges,
// sage cone trees, ink masts. Instanced so a city of hundreds stays cheap.
import * as THREE from 'three';
import type { Obstacle } from '../sim';
import { PAL } from './palette';

export class ObstacleView {
  readonly group = new THREE.Group();

  constructor(obstacles: Obstacle[]) {
    const buildings = obstacles.filter(o => o.kind === 'building');
    const trees = obstacles.filter(o => o.kind === 'tree');
    const towers = obstacles.filter(o => o.kind === 'tower');
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);

    if (buildings.length) {
      const box = new THREE.BoxGeometry(1, 1, 1); box.translate(0, 0.5, 0);
      const im = new THREE.InstancedMesh(box, new THREE.MeshStandardMaterial({ color: PAL.building, roughness: 0.9 }), buildings.length);
      const edges: number[] = [];
      const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
      buildings.forEach((b, i) => {
        q.setFromAxisAngle(up, b.rot);
        m4.compose(p.set(b.x, b.base, -b.y), q, s.set(b.hw * 2, b.h, b.hd * 2));
        im.setMatrixAt(i, m4);
        // ink outline: footprint, roof, vertical corners
        const c = Math.cos(b.rot), sn = Math.sin(b.rot);
        const pts = corners.map(([cx, cy]) => {
          const lx = cx * b.hw, ly = cy * b.hd;
          return [b.x + lx * c - ly * sn, b.y + lx * sn + ly * c];
        });
        for (let k = 0; k < 4; k++) {
          const [ax, ay] = pts[k], [bx, by] = pts[(k + 1) % 4];
          const top = b.base + b.h;
          edges.push(ax, top, -ay, bx, top, -by);
          edges.push(ax, b.base, -ay, bx, b.base, -by);
          edges.push(ax, b.base, -ay, ax, top, -ay);
        }
      });
      im.castShadow = true; im.receiveShadow = true;
      this.group.add(im);
      const eg = new THREE.BufferGeometry();
      eg.setAttribute('position', new THREE.Float32BufferAttribute(edges, 3));
      this.group.add(new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: PAL.ink, transparent: true, opacity: 0.75 })));
    }

    if (trees.length) {
      const cone = new THREE.ConeGeometry(1, 1, 6, 1); cone.translate(0, 0.5, 0);
      const im = new THREE.InstancedMesh(cone, new THREE.MeshStandardMaterial({ color: PAL.tree, roughness: 1, flatShading: true }), trees.length);
      const col = new THREE.Color();
      trees.forEach((t, i) => {
        q.setFromAxisAngle(up, (t.id * 1.7) % 6.28);
        m4.compose(p.set(t.x, t.base - 1, -t.y), q, s.set(t.r, t.h + 1, t.r));
        im.setMatrixAt(i, m4);
        im.setColorAt(i, col.setHex(t.id % 3 === 0 ? PAL.treeDeep : PAL.tree));
      });
      im.castShadow = true; im.receiveShadow = true;
      this.group.add(im);
    }

    for (const t of towers) {
      const g = new THREE.Group();
      const mat = new THREE.MeshStandardMaterial({ color: PAL.ink, roughness: 0.7 });
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 2.6, t.h, 5, 1), mat);
      mast.position.y = t.h / 2;
      const cap = new THREE.Mesh(new THREE.SphereGeometry(3.2, 8, 6), new THREE.MeshStandardMaterial({ color: PAL.threat, roughness: 0.5 }));
      cap.position.y = t.h;
      mast.castShadow = true; cap.castShadow = true;
      g.add(mast, cap);
      // guy wires
      const wires: number[] = [];
      for (let k = 0; k < 3; k++) {
        const a = k * 2.094 + t.id;
        wires.push(0, t.h * 0.72, 0, Math.cos(a) * t.h * 0.42, 0.5, Math.sin(a) * t.h * 0.42);
      }
      const wg = new THREE.BufferGeometry();
      wg.setAttribute('position', new THREE.Float32BufferAttribute(wires, 3));
      g.add(new THREE.LineSegments(wg, new THREE.LineBasicMaterial({ color: PAL.ink, transparent: true, opacity: 0.6 })));
      g.position.set(t.x, t.base, -t.y);
      this.group.add(g);
    }
  }

  dispose() {
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose?.();
    });
  }
}
