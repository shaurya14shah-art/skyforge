// Drones: signal-orange chevrons banking with their thrust vector, a fading
// ribbon trail, and an altitude stalk down to a ground marker.
import * as THREE from 'three';
import type { DroneState, Terrain } from '../sim';
import { PAL } from './palette';
import { spriteLabel } from './labels';

const TRAIL_MAX = 700;
const TRAIL_STEP = 3.5; // metres between trail samples

function chevronGeometry() {
  const s = new THREE.Shape();
  s.moveTo(0, 1); s.lineTo(0.78, -0.72); s.lineTo(0, -0.28); s.lineTo(-0.78, -0.72); s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.26, bevelEnabled: false });
  g.translate(0, 0, -0.13);
  g.rotateX(-Math.PI / 2);
  return g;
}

const CHEVRON = chevronGeometry();
const CHEVRON_EDGES = new THREE.EdgesGeometry(CHEVRON, 30);

class OneDrone {
  readonly group = new THREE.Group();
  private body: THREE.Group;
  private bodyMat: THREE.MeshStandardMaterial;
  private trail: THREE.Mesh;
  private trailPts: THREE.Vector3[] = [];
  private trailPos: Float32Array;
  private trailCol: Float32Array;
  private stalk: THREE.Line;
  private marker: THREE.Mesh;
  private label: THREE.Sprite;
  private crashMark: THREE.Group | null = null;

  constructor(id: number) {
    this.bodyMat = new THREE.MeshStandardMaterial({ color: PAL.signal, roughness: 0.45, emissive: PAL.signal, emissiveIntensity: 0.25 });
    const mesh = new THREE.Mesh(CHEVRON, this.bodyMat);
    mesh.castShadow = true;
    const edges = new THREE.LineSegments(CHEVRON_EDGES, new THREE.LineBasicMaterial({ color: PAL.ink }));
    this.body = new THREE.Group();
    this.body.add(mesh, edges);

    this.trailPos = new Float32Array(TRAIL_MAX * 2 * 3);
    this.trailCol = new Float32Array(TRAIL_MAX * 2 * 4);
    const tg = new THREE.BufferGeometry();
    tg.setAttribute('position', new THREE.BufferAttribute(this.trailPos, 3).setUsage(THREE.DynamicDrawUsage));
    tg.setAttribute('color', new THREE.BufferAttribute(this.trailCol, 4).setUsage(THREE.DynamicDrawUsage));
    const ti: number[] = [];
    for (let k = 0; k < TRAIL_MAX - 1; k++) { const a = k * 2; ti.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    tg.setIndex(ti);
    this.trail = new THREE.Mesh(tg, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
    this.trail.frustumCulled = false;
    this.trail.renderOrder = 2;

    const sg = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, -1, 0)]);
    this.stalk = new THREE.Line(sg, new THREE.LineDashedMaterial({ color: PAL.ink, dashSize: 4, gapSize: 3, transparent: true, opacity: 0.7 }));
    this.stalk.frustumCulled = false;

    const rg = new THREE.RingGeometry(0.75, 1, 24); rg.rotateX(-Math.PI / 2);
    this.marker = new THREE.Mesh(rg, new THREE.MeshBasicMaterial({ color: PAL.signal, transparent: true, opacity: 0.85, depthWrite: false }));
    this.marker.renderOrder = 3;

    this.label = spriteLabel(`D${id + 1}`, { size: 40, color: '#1d3557', bg: 'rgba(239,231,212,0.92)', border: '#1d3557' });
    this.label.center.set(-0.25, -0.6);

    this.group.add(this.body, this.trail, this.stalk, this.marker, this.label);
  }

  reset() {
    this.trailPts = [];
    if (this.crashMark) { this.group.remove(this.crashMark); this.crashMark = null; }
    this.bodyMat.color.setHex(PAL.signal); this.bodyMat.emissive.setHex(PAL.signal);
  }

  update(d: DroneState, terrain: Terrain, scale: number, showLabel: boolean) {
    const p = new THREE.Vector3(d.pos.x, d.pos.z, -d.pos.y);
    this.body.position.copy(p);
    this.body.scale.setScalar(scale * 13);

    const T = new THREE.Vector3(d.thrust.x, d.thrust.z, -d.thrust.y);
    const qTilt = T.lengthSq() > 1e-6 ? new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), T.normalize()) : new THREE.Quaternion();
    const qYaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -d.heading);
    this.body.quaternion.copy(qTilt.multiply(qYaw));

    // trail samples
    const last = this.trailPts[this.trailPts.length - 1];
    if (!last || last.distanceTo(p) > TRAIL_STEP) {
      this.trailPts.push(p.clone());
      if (this.trailPts.length > TRAIL_MAX - 1) this.trailPts.shift();
    }
    this.writeTrail(p, scale);

    const ground = terrain.groundAt(d.pos.x, d.pos.y);
    const sp = this.stalk.geometry.attributes.position as THREE.BufferAttribute;
    sp.setXYZ(0, p.x, p.y, p.z); sp.setXYZ(1, p.x, ground + 0.5, p.z); sp.needsUpdate = true;
    this.stalk.computeLineDistances();
    (this.stalk.material as THREE.LineDashedMaterial).dashSize = 4 * scale;
    (this.stalk.material as THREE.LineDashedMaterial).gapSize = 3 * scale;
    this.marker.position.set(p.x, ground + 0.8, p.z);
    this.marker.scale.setScalar(scale * 7);

    this.label.position.copy(p);
    this.label.visible = showLabel;

    const dead = d.status === 'crashed' || d.status === 'lost';
    if (dead && !this.crashMark) {
      this.bodyMat.color.setHex(PAL.ink); this.bodyMat.emissive.setHex(0x000000);
      this.crashMark = crossMark(scale);
      this.crashMark.position.set(p.x, ground + 1, p.z);
      this.group.add(this.crashMark);
    }
    if (d.status === 'depleted') {
      const blink = (performance.now() / 250) % 2 < 1;
      this.bodyMat.emissive.setHex(blink ? PAL.threat : 0x000000);
    }
  }

  private writeTrail(head: THREE.Vector3, scale: number) {
    const pts = [...this.trailPts, head];
    const n = pts.length;
    const w = 2.2 * Math.max(scale, 0.6);
    const sig = new THREE.Color(PAL.signal);
    for (let k = 0; k < TRAIL_MAX; k++) {
      const i = Math.min(k, n - 1);
      const a = pts[Math.max(i - 1, 0)], b = pts[Math.min(i + 1, n - 1)];
      let dx = b.x - a.x, dz = b.z - a.z;
      const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
      const q = pts[i];
      const o = k * 6;
      this.trailPos[o] = q.x - dz * w; this.trailPos[o + 1] = q.y; this.trailPos[o + 2] = q.z + dx * w;
      this.trailPos[o + 3] = q.x + dz * w; this.trailPos[o + 4] = q.y; this.trailPos[o + 5] = q.z - dx * w;
      const age = n > 1 ? i / (n - 1) : 1;
      const alpha = k < n ? Math.pow(age, 1.6) * 0.85 : 0;
      for (let s = 0; s < 2; s++) {
        const c = k * 8 + s * 4;
        this.trailCol[c] = sig.r; this.trailCol[c + 1] = sig.g; this.trailCol[c + 2] = sig.b; this.trailCol[c + 3] = alpha;
      }
    }
    const g = this.trail.geometry;
    g.attributes.position.needsUpdate = true;
    g.attributes.color.needsUpdate = true;
  }
}

function crossMark(scale: number) {
  const g = new THREE.Group();
  const s = 9 * scale;
  const pts = [-s, 0, -s, s, 0, s, -s, 0, s, s, 0, -s];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  g.add(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: PAL.threat, linewidth: 2 })));
  const ring = new THREE.RingGeometry(s * 1.2, s * 1.35, 28); ring.rotateX(-Math.PI / 2);
  g.add(new THREE.Mesh(ring, new THREE.MeshBasicMaterial({ color: PAL.threat, transparent: true, opacity: 0.9 })));
  return g;
}

export class SwarmView {
  readonly group = new THREE.Group();
  private views: OneDrone[] = [];

  sync(drones: DroneState[], terrain: Terrain, scale: number) {
    while (this.views.length < drones.length) {
      const v = new OneDrone(this.views.length);
      this.views.push(v); this.group.add(v.group);
    }
    while (this.views.length > drones.length) this.group.remove(this.views.pop()!.group);
    const labels = drones.length <= 12;
    drones.forEach((d, i) => this.views[i].update(d, terrain, scale, labels));
  }

  reset() { this.views.forEach(v => v.reset()); }
}
