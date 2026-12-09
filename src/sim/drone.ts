// Simplified quadrotor: point mass with a thrust vector limited by max thrust and
// max tilt, first-order attitude lag, quadratic drag against the relative air
// velocity, and battery drain from actuator-disk power.
import { AIR_DENSITY, DEG, G, clamp, v3, type Vec3 } from './math';

export interface DroneParams {
  mass: number;          // kg
  maxThrust: number;     // N (all rotors)
  dragCoef: number;      // N / (m/s)^2, horizontal
  maxTiltDeg: number;
  maxSpeed: number;      // m/s, commanded horizontal limit
  maxClimb: number;      // m/s
  maxDescent: number;    // m/s
  rotorArea: number;     // m^2 total disk area
  figureOfMerit: number; // rotor efficiency 0..1
  avionicsW: number;     // constant electrical load
  batteryWh: number;
  radius: number;        // collision radius, m
}

export const defaultDroneParams = (): DroneParams => ({
  mass: 1.6, maxThrust: 36, dragCoef: 0.055, maxTiltDeg: 35,
  maxSpeed: 15, maxClimb: 5, maxDescent: 3.5,
  rotorArea: 0.18, figureOfMerit: 0.62, avionicsW: 12,
  batteryWh: 74, radius: 0.35,
});

export type DroneStatus = 'flying' | 'crashed' | 'depleted' | 'lost' | 'landed';

export interface DroneState {
  id: number;
  pos: Vec3;
  vel: Vec3;
  /** Current thrust force vector, N. */
  thrust: Vec3;
  /** Air-relative wind sampled last step, for telemetry. */
  wind: Vec3;
  batteryWh: number;
  power: number;
  status: DroneStatus;
  /** Last velocity command from the swarm controller. */
  cmd: Vec3;
  heading: number; // radians, 0 = north, clockwise
  distance: number;
  crashReason?: string;
  // autopilot integrator
  integ: Vec3;
}

export function makeDrone(id: number, pos: Vec3, p: DroneParams): DroneState {
  return {
    id, pos, vel: v3(), thrust: v3(0, 0, p.mass * G), wind: v3(),
    batteryWh: p.batteryWh, power: 0, status: 'flying', cmd: v3(),
    heading: 0, distance: 0, integ: v3(),
  };
}

const KP = 2.2, KI = 0.7, TAU = 0.12;

/**
 * Advance one drone by dt. `wind` is the air velocity at the drone.
 * The autopilot is an inner PI velocity loop (what a flight controller does);
 * swarm logic only ever sets `d.cmd`.
 */
export function stepDrone(d: DroneState, p: DroneParams, wind: Vec3, dt: number) {
  d.wind = wind;
  const m = p.mass;
  const powered = d.status === 'flying' && d.batteryWh > 0;

  let tx = 0, ty = 0, tz = 0;
  if (powered) {
    // Clamp command to the airframe envelope.
    let cx = d.cmd.x, cy = d.cmd.y;
    const ch = Math.hypot(cx, cy);
    if (ch > p.maxSpeed) { cx *= p.maxSpeed / ch; cy *= p.maxSpeed / ch; }
    const cz = clamp(d.cmd.z, -p.maxDescent, p.maxClimb);

    const ex = cx - d.vel.x, ey = cy - d.vel.y, ez = cz - d.vel.z;
    d.integ.x = clamp(d.integ.x + ex * dt, -8, 8);
    d.integ.y = clamp(d.integ.y + ey * dt, -8, 8);
    d.integ.z = clamp(d.integ.z + ez * dt, -4, 4);

    let fx = m * (KP * ex + KI * d.integ.x);
    let fy = m * (KP * ey + KI * d.integ.y);
    let fz = m * (KP * 1.4 * ez + KI * d.integ.z + G);

    // Vertical has priority; tilt and total thrust bound the horizontal.
    fz = clamp(fz, 0.15 * m * G, p.maxThrust * 0.97);
    const hMax = Math.min(fz * Math.tan(p.maxTiltDeg * DEG), Math.sqrt(Math.max(p.maxThrust ** 2 - fz * fz, 0)));
    const fh = Math.hypot(fx, fy);
    if (fh > hMax) { fx *= hMax / fh; fy *= hMax / fh; }

    // Attitude/rotor lag.
    const a = dt / (TAU + dt);
    tx = d.thrust.x + (fx - d.thrust.x) * a;
    ty = d.thrust.y + (fy - d.thrust.y) * a;
    tz = d.thrust.z + (fz - d.thrust.z) * a;
  }
  d.thrust.x = tx; d.thrust.y = ty; d.thrust.z = tz;

  // Aerodynamic drag on air-relative velocity (more drag vertically: rotor disk).
  const rx = d.vel.x - wind.x, ry = d.vel.y - wind.y, rz = d.vel.z - wind.z;
  const rs = Math.sqrt(rx * rx + ry * ry + rz * rz);
  const ax = (tx - p.dragCoef * rs * rx) / m;
  const ay = (ty - p.dragCoef * rs * ry) / m;
  const az = (tz - p.dragCoef * 2.2 * rs * rz) / m - G;

  d.vel.x += ax * dt; d.vel.y += ay * dt; d.vel.z += az * dt;
  const sx = d.vel.x * dt, sy = d.vel.y * dt, sz = d.vel.z * dt;
  d.pos.x += sx; d.pos.y += sy; d.pos.z += sz;
  d.distance += Math.sqrt(sx * sx + sy * sy + sz * sz);

  const hs = Math.hypot(d.vel.x, d.vel.y);
  if (hs > 0.5) d.heading = Math.atan2(d.vel.x, d.vel.y);

  // Ideal induced power T^1.5 / sqrt(2 rho A), divided by figure of merit.
  const T = Math.sqrt(tx * tx + ty * ty + tz * tz);
  d.power = powered ? Math.pow(T, 1.5) / Math.sqrt(2 * AIR_DENSITY * p.rotorArea) / p.figureOfMerit + p.avionicsW : 0;
  if (powered) {
    d.batteryWh -= d.power * dt / 3600;
    if (d.batteryWh <= 0) { d.batteryWh = 0; d.status = 'depleted'; }
  }
}

/** Tilt angle of the thrust vector from vertical, radians — for rendering bank. */
export function tiltOf(d: DroneState) {
  const h = Math.hypot(d.thrust.x, d.thrust.y);
  return Math.atan2(h, Math.max(d.thrust.z, 1e-3));
}
