// Mission route drawn like a plotted chart route: dashed ink line draped on the
// relief, waypoint rings with staffs up to cruise altitude, numbered tags.
import * as THREE from 'three';
import type { Terrain } from '../sim';
import { PAL } from './palette';
import { spriteLabel } from './labels';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';

export interface RouteData {
  home: { x: number; y: number };
  waypoints: { x: number; y: number }[];
  cruiseAGL: number;
  arriveRadius: number;
}

export class RouteView {
  readonly group = new THREE.Group();
  private rings: THREE.Mesh[] = [];
  private reached = -1;

  build(route: RouteData, terrain: Terrain) {
    this.clear();
    const pts = [route.home, ...route.waypoints];
    const g = (x: number, y: number) => terrain.groundAt(x, y);

    // draped dashed route
    const line: THREE.Vector3[] = [];
    for (let k = 0; k < pts.length - 1; k++) {
      const a = pts[k], b = pts[k + 1];
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      const n = Math.max(2, Math.ceil(L / 8));
      for (let s = 0; s < n; s++) {
        const t = s / n, x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
        line.push(new THREE.Vector3(x, g(x, y) + 3, -y));
      }
    }
    const last = pts[pts.length - 1];
    line.push(new THREE.Vector3(last.x, g(last.x, last.y) + 3, -last.y));
    const lg = new LineGeometry();
    lg.setPositions(line.flatMap(v => [v.x, v.y, v.z]));
    const lm = new LineMaterial({ color: PAL.ink, linewidth: 2.2, dashed: true, dashSize: 26, gapSize: 14, transparent: true, opacity: 0.95 });
    const dashed = new Line2(lg, lm);
    dashed.computeLineDistances();
    dashed.renderOrder = 1;
    this.group.add(dashed);

    // home pad: ring + cross
    const hz = g(route.home.x, route.home.y) + 1.2;
    const pad = new THREE.Group();
    const hr = new THREE.RingGeometry(26, 30, 40); hr.rotateX(-Math.PI / 2);
    pad.add(new THREE.Mesh(hr, new THREE.MeshBasicMaterial({ color: PAL.ink, depthWrite: false })));
    const cross = new THREE.BufferGeometry();
    cross.setAttribute('position', new THREE.Float32BufferAttribute([-18, 0, 0, 18, 0, 0, 0, 0, -18, 0, 0, 18], 3));
    pad.add(new THREE.LineSegments(cross, new THREE.LineBasicMaterial({ color: PAL.ink })));
    pad.position.set(route.home.x, hz, -route.home.y);
    this.group.add(pad);
    const hl = spriteLabel('HOME', { size: 36, color: '#efe7d4', bg: '#1d3557' });
    hl.position.set(route.home.x, hz + 8, -route.home.y);
    hl.center.set(0.5, -0.4);
    this.group.add(hl);

    route.waypoints.forEach((w, i) => {
      const gz = g(w.x, w.y);
      const top = gz + route.cruiseAGL;
      const rg = new THREE.RingGeometry(route.arriveRadius - 3, route.arriveRadius, 36); rg.rotateX(-Math.PI / 2);
      const ring = new THREE.Mesh(rg, new THREE.MeshBasicMaterial({ color: PAL.ink, transparent: true, opacity: 0.9, depthWrite: false }));
      ring.position.set(w.x, gz + 1.5, -w.y);
      ring.renderOrder = 1;
      this.rings.push(ring);
      const staff = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(w.x, gz, -w.y), new THREE.Vector3(w.x, top, -w.y)]);
      const diamond = new THREE.Mesh(new THREE.OctahedronGeometry(5.5), new THREE.MeshStandardMaterial({ color: PAL.ink, roughness: 0.6 }));
      diamond.position.set(w.x, top, -w.y);
      diamond.castShadow = true;
      const lab = spriteLabel(`WP${i + 1}`, { size: 36, color: '#1d3557', bg: 'rgba(239,231,212,0.92)', border: '#1d3557' });
      lab.position.set(w.x, top, -w.y);
      lab.center.set(0.5, -0.5);
      this.group.add(ring, new THREE.Line(staff, new THREE.LineBasicMaterial({ color: PAL.ink, transparent: true, opacity: 0.7 })), diamond, lab);
    });
    this.reached = -1;
  }

  /** Colour reached waypoints in signal orange. */
  setReached(n: number) {
    if (n === this.reached) return;
    this.reached = n;
    this.rings.forEach((r, i) => {
      const m = r.material as THREE.MeshBasicMaterial;
      m.color.setHex(i < n ? PAL.signal : PAL.ink);
    });
  }

  clear() {
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m !== (this.group as unknown)) { m.geometry?.dispose(); const mt = m.material as THREE.MeshBasicMaterial | undefined; mt?.map?.dispose(); mt?.dispose?.(); }
    });
    this.group.clear();
    this.rings = [];
  }
}
