// Scene, lights, the paper the sand table sits on, and the camera rig
// (orbit / follow / top-down chart) with eased transitions between modes.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { PAL } from './palette';

export type CameraMode = 'orbit' | 'follow' | 'chart';

interface Tween { from: Pose; to: Pose; t: number; dur: number }
interface Pose { pos: THREE.Vector3; target: THREE.Vector3; fov: number }

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  readonly sun: THREE.DirectionalLight;
  mode: CameraMode = 'orbit';
  private paper: THREE.Mesh;
  private tween: Tween | null = null;
  private followPrev: THREE.Vector3 | null = null;
  private mapSize = 2400;

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    host.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(PAL.paper);
    this.scene.fog = new THREE.Fog(PAL.paper, 9000, 26000);

    this.camera = new THREE.PerspectiveCamera(32, 1, 5, 80000);
    this.camera.position.set(-1900, 2100, 2500);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.47;
    this.controls.minDistance = 60;
    this.controls.maxDistance = 14000;
    this.controls.screenSpacePanning = false;

    // Cartographic convention: light from the north-west.
    const hemi = new THREE.HemisphereLight(0xfff8ea, 0xb8a98a, 1.35);
    this.scene.add(hemi);
    this.sun = new THREE.DirectionalLight(0xfff3dc, 2.3);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(4096, 4096);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 1.2;
    this.sun.shadow.radius = 3;
    this.scene.add(this.sun, this.sun.target);

    this.paper = this.buildPaper();
    this.scene.add(this.paper);

    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
  }

  /** Fit lights, shadow camera and paper to a map of this size and base height. */
  fitTo(size: number, baseY: number, topY: number) {
    this.mapSize = size;
    const r = size * 0.78;
    this.sun.position.set(-size * 0.75, topY + size * 0.95, -size * 0.55);
    this.sun.target.position.set(0, baseY, 0);
    const sc = this.sun.shadow.camera;
    sc.left = -r; sc.right = r; sc.top = r; sc.bottom = -r;
    sc.near = 10; sc.far = size * 4;
    sc.updateProjectionMatrix();
    this.paper.position.y = baseY - 14.2;
    (this.paper.material as THREE.ShaderMaterial).needsUpdate = true;
  }

  private buildPaper() {
    const g = new THREE.PlaneGeometry(60000, 60000);
    g.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshLambertMaterial({ color: PAL.paper });
    const u = { uInk: { value: new THREE.Color(PAL.inkSoft) } };
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, u);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\nuniform vec3 uInk;')
        .replace('#include <color_fragment>', `#include <color_fragment>
{
  vec2 p = vWPos.xz;
  vec2 g1 = p / 100.0; vec2 w1 = max(fwidth(g1), vec2(1e-4));
  vec2 d1 = abs(fract(g1 + 0.5) - 0.5) / w1;
  float minor = (1.0 - smoothstep(0.3, 1.1, min(d1.x, d1.y))) * (1.0 - smoothstep(0.15, 0.5, max(w1.x, w1.y)));
  vec2 g2 = p / 500.0; vec2 w2 = max(fwidth(g2), vec2(1e-4));
  vec2 d2 = abs(fract(g2 + 0.5) - 0.5) / w2;
  float major = 1.0 - smoothstep(0.4, 1.3, min(d2.x, d2.y));
  float fade = 1.0 - smoothstep(4000.0, 14000.0, length(p));
  diffuseColor.rgb = mix(diffuseColor.rgb, uInk, (minor * 0.07 + major * 0.14) * fade);
}`);
    };
    const m = new THREE.Mesh(g, mat);
    m.receiveShadow = true;
    return m;
  }

  private resize() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(h, 1);
    this.camera.updateProjectionMatrix();
  }

  private pose(): Pose {
    return { pos: this.camera.position.clone(), target: this.controls.target.clone(), fov: this.camera.fov };
  }

  /** Switch camera mode with an eased flight. `focus` is the followed drone (three coords). */
  setMode(mode: CameraMode, focus?: THREE.Vector3, heading = 0) {
    const from = this.pose();
    let to: Pose;
    const S = this.mapSize;
    if (mode === 'chart') {
      const fov = 13;
      const aspect = this.camera.aspect;
      const half = S * 0.62;
      const dist = Math.max(half / Math.tan((fov / 2) * Math.PI / 180), half / aspect / Math.tan((fov / 2) * Math.PI / 180));
      to = { pos: new THREE.Vector3(0, dist, 0.01), target: new THREE.Vector3(0, 0, 0), fov };
    } else if (mode === 'follow' && focus) {
      const back = new THREE.Vector3(-Math.sin(heading), 0, Math.cos(heading)).multiplyScalar(150);
      to = { pos: focus.clone().add(back).add(new THREE.Vector3(0, 115, 0)), target: focus.clone(), fov: 40 };
    } else {
      mode = 'orbit';
      const fov = 32;
      const vHalf = (fov / 2) * Math.PI / 180;
      const hHalf = Math.atan(Math.tan(vHalf) * this.camera.aspect);
      const R = S * 0.74;
      const dist = R / Math.sin(Math.min(vHalf, hHalf)) * 1.12;
      const dir = new THREE.Vector3(-0.5, 0.62, 0.78).normalize();
      to = { pos: dir.multiplyScalar(dist), target: new THREE.Vector3(0, -S * 0.04, 0), fov };
    }
    this.mode = mode;
    this.followPrev = mode === 'follow' && focus ? focus.clone() : null;
    this.tween = { from, to, t: 0, dur: 1.3 };
    this.controls.enabled = false;
    this.controls.enableRotate = mode !== 'chart';
    this.controls.screenSpacePanning = mode === 'chart';
    this.controls.maxPolarAngle = mode === 'chart' ? 0.0001 : Math.PI * 0.47;
    this.controls.minPolarAngle = 0;
  }

  /** Per-frame camera update. `focus` = followed drone position (three coords). */
  update(dt: number, focus?: THREE.Vector3) {
    if (this.tween) {
      const tw = this.tween;
      tw.t = Math.min(1, tw.t + dt / tw.dur);
      const k = ease(tw.t);
      // track a moving follow target during the flight in
      if (this.mode === 'follow' && focus && this.followPrev) {
        const delta = focus.clone().sub(this.followPrev);
        tw.to.pos.add(delta); tw.to.target.add(delta);
        this.followPrev.copy(focus);
      }
      this.camera.position.lerpVectors(tw.from.pos, tw.to.pos, k);
      this.controls.target.lerpVectors(tw.from.target, tw.to.target, k);
      this.camera.fov = tw.from.fov + (tw.to.fov - tw.from.fov) * k;
      this.camera.updateProjectionMatrix();
      this.camera.lookAt(this.controls.target);
      if (tw.t >= 1) { this.tween = null; this.controls.enabled = true; this.controls.update(); }
    } else {
      if (this.mode === 'follow' && focus && this.followPrev) {
        const delta = focus.clone().sub(this.followPrev);
        this.camera.position.add(delta);
        this.controls.target.add(delta);
        this.followPrev.copy(focus);
      }
      this.controls.update();
    }
    // keep depth precision sane across km-scale zooms
    const d = this.camera.position.distanceTo(this.controls.target);
    const near = Math.min(Math.max(d * 0.02, 2), 400);
    if (Math.abs(near - this.camera.near) > near * 0.2) { this.camera.near = near; this.camera.updateProjectionMatrix(); }
  }

  /** World-size multiplier so markers stay legible when zoomed out. */
  markerScale() {
    const d = this.camera.position.distanceTo(this.controls.target);
    const fovK = Math.tan((this.camera.fov / 2) * Math.PI / 180) / Math.tan(16 * Math.PI / 180);
    return Math.max(0.55, (d * fovK) / 1400);
  }

  render() { this.renderer.render(this.scene, this.camera); }
}
