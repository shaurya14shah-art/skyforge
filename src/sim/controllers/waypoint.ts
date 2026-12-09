// Baseline single-drone waypoint follower.
// - Lateral: carrot-on-the-leg guidance (pulls back onto the line under crosswind).
// - Vertical: terrain-following from the planning DEM with look-ahead,
//   plus a pop-up climb when the forward proximity sensor sees something close.
import type { ControllerFactory, SwarmController, SwarmInfo } from '../controller';

export const waypointController: ControllerFactory = (): SwarmController => {
  let info!: SwarmInfo;
  let idx = 0;
  let legStart = { x: 0, y: 0 };
  // Obstacle memory: once something is seen, hold the climbed altitude a while.
  let holdZ = -Infinity, holdUntil = 0;

  return {
    init(i) {
      info = i;
      idx = 0;
      holdZ = -Infinity; holdUntil = 0;
    },

    tick(self, _msgs, sensors) {
      const m = info.mission;
      const p = sensors.gps.position;
      const wps = m.waypoints;

      if (idx === 0 && self.t < 0.2) legStart = { x: p.x, y: p.y };
      if (idx < wps.length && Math.hypot(wps[idx].x - p.x, wps[idx].y - p.y) < m.arriveRadius) {
        legStart = wps[idx];
        idx++;
      }
      const done = idx >= wps.length;
      const target = done ? wps[wps.length - 1] : wps[idx];

      // Carrot: project onto the current leg, then look ahead along it.
      const lx = target.x - legStart.x, ly = target.y - legStart.y;
      const legLen = Math.hypot(lx, ly) || 1;
      const ux = lx / legLen, uy = ly / legLen;
      const along = (p.x - legStart.x) * ux + (p.y - legStart.y) * uy;
      const ahead = Math.min(along + 70, legLen);
      const cx = legStart.x + ux * ahead, cy = legStart.y + uy * ahead;
      let dx = cx - p.x, dy = cy - p.y;
      const dCarrot = Math.hypot(dx, dy) || 1;
      const dTarget = Math.hypot(target.x - p.x, target.y - p.y);

      // Slow into the final waypoint; otherwise cruise.
      let speed = m.cruiseSpeed;
      if (idx >= wps.length - 1) speed = Math.min(speed, 0.4 * dTarget + 0.3);
      if (done) speed = Math.min(speed, dTarget * 0.5);
      dx /= dCarrot; dy /= dCarrot;

      // Terrain following from the DEM: hold cruise AGL over the highest ground in
      // the next ~140 m, and slow down if the climb needed ahead exceeds what the
      // airframe can do at this speed.
      let ground = info.map.elevation(p.x, p.y);
      for (let look = 20; look <= 220; look += 20) {
        const g = info.map.elevation(p.x + dx * look, p.y + dy * look);
        if (look <= 140) ground = Math.max(ground, g);
        const deficit = g + m.cruiseAGL * 0.6 - p.z;
        if (deficit > 0) speed = Math.min(speed, Math.max(1.5, info.limits.maxClimb * 0.75 * look / deficit));
      }
      let targetZ = ground + m.cruiseAGL;
      let note = done ? 'holding at final waypoint' : `leg ${idx + 1}/${wps.length}`;

      // Obstacle pop-up: the DEM doesn't know about masts or buildings.
      const prox = sensors.proximity;
      // The forward-down ray (20° below level) should reach the ground at ~AGL/sin20°;
      // much shorter means rising ground or something in the way.
      const rf0 = Number.isFinite(sensors.altitudeAGL) ? sensors.altitudeAGL : prox.range;
      const expectDown = Math.min(prox.range, rf0 / Math.sin(0.35));
      if (prox.forward < prox.range * 0.85 || prox.forwardDown < expectDown * 0.5) {
        holdZ = Math.max(holdZ, p.z + 25);
        holdUntil = self.t + 8;
        speed = Math.min(speed, 4 + prox.forward * 0.12);
        note = 'obstacle ahead — climbing';
      }
      // Rangefinder reads less than the DEM implies → we're over a roof or canopy.
      const demAGL = p.z - info.map.elevation(p.x, p.y);
      const rf = sensors.altitudeAGL;
      if (Number.isFinite(rf) && rf < demAGL - 4 && rf < m.cruiseAGL * 0.8) {
        holdZ = Math.max(holdZ, p.z + (m.cruiseAGL * 0.8 - rf));
        holdUntil = self.t + 4;
        note = 'over obstacle — holding height';
      }
      if (self.t < holdUntil) targetZ = Math.max(targetZ, holdZ);
      else holdZ = -Infinity;

      const vz = Math.max(-info.limits.maxDescent, Math.min(info.limits.maxClimb, (targetZ - p.z) * 0.6));
      return { velocityCommand: { x: dx * speed, y: dy * speed, z: vz }, note };
    },
  };
};
