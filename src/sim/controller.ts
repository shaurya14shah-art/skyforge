// The swarm controller API — the product's core contract.
//
// Every drone runs its OWN instance of a controller. An instance only knows what
// its sensors report and what neighbours radio to it; there is no global state.
//
//   init(info)                        once, before the mission starts
//   tick(self, messages, sensors)     at `controlHz`, returns a velocity command
//                                     and an optional broadcast to neighbours
import type { Vec3 } from './math';

export interface MissionBrief {
  kind: 'waypoint';
  /** Ordered waypoints (x east, y north, metres). */
  waypoints: { x: number; y: number }[];
  cruiseAGL: number;
  cruiseSpeed: number;
  arriveRadius: number;
}

export interface SwarmInfo {
  id: number;
  swarmSize: number;
  mission: MissionBrief;
  limits: { maxSpeed: number; maxClimb: number; maxDescent: number };
  controlHz: number;
  /** Pre-loaded elevation model (a planning DEM). Obstacles are NOT in it. */
  map: { elevation(x: number, y: number): number; size: number };
  /** Deterministic per-drone random source, if the controller wants one. */
  random(): number;
}

export interface SelfState {
  id: number;
  t: number;
  /** Estimated position (from GPS — noisy). */
  position: Vec3;
  /** Estimated velocity. */
  velocity: Vec3;
  heading: number;
  /** Remaining battery, 0..1. */
  battery: number;
}

export interface Sensors {
  gps: { position: Vec3; accuracy: number; valid: boolean };
  /** Downward rangefinder: metres to whatever is below (ground or a roof), NaN past 120 m. */
  altitudeAGL: number;
  /** Distance to nearest solid along forward / forward-down / up rays (m), = range if clear. */
  proximity: { forward: number; forwardDown: number; range: number };
}

export interface NeighbourMessage { from: number; age: number; data: unknown }

export interface ControlOutput {
  velocityCommand: Vec3;
  message?: unknown;
  /** Optional free-form debug text shown in the inspector. */
  note?: string;
}

export interface SwarmController {
  init(info: SwarmInfo): void;
  tick(self: SelfState, messages: NeighbourMessage[], sensors: Sensors): ControlOutput;
}

export type ControllerFactory = () => SwarmController;
