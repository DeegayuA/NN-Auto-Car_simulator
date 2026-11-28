/**
 * autopilot.js — Pure-pursuit algorithmic teacher driver.
 *
 * Follows the RouteField guidance path with curvature-aware speed control and
 * obstacle avoidance. Returns a DRIVE_ACTIONS index; it reads the route to
 * the goal, so it is a privileged teacher (the student sees only the beams).
 */

class Autopilot {
   /**
    * @param task {DrivingTask}
    */
   constructor(task) {
      this.task = task;
   }

   /**
    * Select discrete action index for a vehicle.
    * @param vehicle {AutonomousVehicle}
    * @returns {number} action index (0..6)
    */
   act(vehicle) {
      if (!vehicle.alive) return 3; // COAST

      const ppm = this.task.world.ppm;
      const maxSpd = vehicle.topSpeed;

      // 1. Dynamic lookahead proportional to current speed (stays in corridor on curves),
      // along the car's own leg of the route (to its next stop, or the destination)
      const lookaheadPx = Math.max(45, Math.min(130, (vehicle.speed / maxSpd) * 110 + 40));
      const g = this.task.legOf(vehicle).field.guidance(vehicle, vehicle.heading, lookaheadPx, this.task.laneOffsetPx(), vehicle.segHint);

      // 2. Turning back (after a stop the route may lead the way the car came):
      // brake to a crawl in a straight line, then turn on full lock towards the
      // wider side of the road until the route is less than 90° off.
      const bend = (60 / 3.6) * ppm / 60;
      if (Math.abs(g.angle) > 2.6 || (vehicle.turnBack && Math.abs(g.angle) > Math.PI / 2)) {
         vehicle.turnBack ||= this.#widerSide(vehicle);
         // ~7 km/h, so the car turns within about a metre; above the stall speed (8 % of the top speed)
         const crawl = Math.max(bend * 0.12, 0.1 * vehicle.params.maxSpeed);
         if (vehicle.speed > crawl * 1.3) return 6; // BRAKE
         return vehicle.turnBack < 0 ? (vehicle.speed > crawl ? 4 : 1) : (vehicle.speed > crawl ? 5 : 2);
      }
      vehicle.turnBack = 0;

      // 3. Scan path ahead for upcoming curvature, past the next stop too
      // Look about three seconds (≥ 45 m) ahead so the car is slow before the bend.
      const pathAhead = this.task.routeAhead(vehicle, Math.max(45 * ppm, vehicle.speed * 180));
      let maxCurveAhead = Math.abs(g.angle);
      for (let i = 1; i < pathAhead.length - 1; i++) {
         const a1 = Math.atan2(pathAhead[i].y - pathAhead[i - 1].y, pathAhead[i].x - pathAhead[i - 1].x);
         const a2 = Math.atan2(pathAhead[i + 1].y - pathAhead[i].y, pathAhead[i + 1].x - pathAhead[i].x);
         const turn = Math.abs(wrapAngle(a2 - a1));
         if (turn > maxCurveAhead) maxCurveAhead = turn;
      }

      // 4. Wall proximity from LiDAR
      // Clearance ahead: only beams within ±25° of the heading count; the side
      // beams see the nearby kerb all the time when keeping to a lane.
      const readings = vehicle.lidar.readings;
      let minClearance = 1.0;
      for (let i = 0; i < readings.length; i++) {
         if (Math.abs(vehicle.lidar.beamOffset(i)) > 0.44) continue;
         if (readings[i] > 0) minClearance = Math.min(minClearance, 1 - readings[i]);
      }

      // 5. Target speed: straights follow the road's limit (or the car's maximum);
      // bends and close walls have fixed speeds, tuned at 60 km/h.
      let targetSpeed = maxSpd * (Number.isFinite(vehicle.speedCap) ? 0.95 : 0.85);
      if (maxCurveAhead > 0.8) targetSpeed = Math.min(targetSpeed, bend * 0.28);
      else if (maxCurveAhead > 0.45) targetSpeed = Math.min(targetSpeed, bend * 0.38);
      else if (maxCurveAhead > 0.2) targetSpeed = Math.min(targetSpeed, bend * 0.6);
      if (minClearance < 0.3) targetSpeed = Math.min(targetSpeed, bend * 0.25);

      // 6. Steering logic
      let steer = 0;
      if (g.angle < -0.04) steer = -1;
      else if (g.angle > 0.04) steer = 1;

      // 7. Side wall repulsion from LiDAR
      const n = readings.length;
      const mid = Math.floor(n / 2);
      let leftMax = 0, rightMax = 0;
      for (let i = 0; i < mid; i++) leftMax = Math.max(leftMax, readings[i]);
      for (let i = mid + 1; i < n; i++) rightMax = Math.max(rightMax, readings[i]);

      // Push away from a close kerb, unless the route itself bends towards that
      // side (then the kerb is the inside of the bend and the route wins).
      if (leftMax > 0.8 && steer <= 0 && g.angle > -0.3) steer = 1;
      if (rightMax > 0.8 && steer >= 0 && g.angle < 0.3) steer = -1;

      // 8. Choose discrete action (0: FWD, 1: FWD_L, 2: FWD_R, 3: COAST, 4: COAST_L, 5: COAST_R, 6: BRAKE)
      if (vehicle.speed > targetSpeed * 1.15) {
         if (steer === 0) return 6; // BRAKE (braking cannot steer, so only when no turn is needed)
         return steer < 0 ? 4 : 5; // COAST_L / COAST_R
      } else if (vehicle.speed > targetSpeed) {
         return steer < 0 ? 4 : (steer > 0 ? 5 : 3);
      } else {
         return steer < 0 ? 1 : (steer > 0 ? 2 : 0);
      }
   }

   /** Steering side (-1 left, 1 right) with more road: away from the kerb the car is nearer. */
   #widerSide(vehicle) {
      const seg = this.task.world.graph.segments[vehicle.segHint];
      if (!seg) return 1;
      const dx = seg.p2.x - seg.p1.x, dy = seg.p2.y - seg.p1.y;
      const cross = dx * (vehicle.y - seg.p1.y) - dy * (vehicle.x - seg.p1.x); // > 0: right of p1→p2 (y down)
      const along = dx * Math.cos(vehicle.heading) + dy * Math.sin(vehicle.heading); // > 0: travelling p1→p2
      return (along >= 0) === (cross > 0) ? -1 : 1;
   }
}
