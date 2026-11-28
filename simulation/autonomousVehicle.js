/**
 * autonomousVehicle.js — Kinematic car with four binary actuators.
 *
 * Actuators (Milestone 1): forward, left, right, reverse. Left and right
 * together cancel; forward overrides reverse. The car is drawn with the
 * original sprite (assets/vehicleSprite.png), tinted for the lead car.
 */

/**
 * Kinematic parameters in pixels / frame (60 fps) from the config.
 * The returned object is shared by every car of a task, so live config
 * changes can update it in place.
 * @param cfg {object}
 * @returns {object}
 */
function vehicleParams(cfg) {
   const ppm = cfg?.world?.pixelsPerMeter || 10;
   const v = cfg?.vehicle || {};
   const kmh = (x) => (x / 3.6) * ppm / 60;
   const mps2 = (x) => (x * ppm) / 3600;
   return {
      ppm,
      maxSpeed: kmh(v.maxSpeedKmh ?? 60),
      maxReverse: kmh(v.maxReverseKmh ?? 15),
      accel: mps2(v.accelMps2 ?? 4),
      brake: mps2(v.brakeMps2 ?? 7),
      drag: mps2(v.dragMps2 ?? 0.8),
      turnRate: ((v.turnRateDegS ?? 150) * Math.PI / 180) / 60,
      width: (v.widthM ?? 3) * ppm,
      length: (v.lengthM ?? 5) * ppm,
   };
}

class AutonomousVehicle {
   static #sprite = null;
   static #tints = new Map();

   /**
    * @param pose {{ x: number, y: number, heading: number }}
    * @param params {object} from vehicleParams(cfg)
    * @param lidarOpts {object} LidarArray options
    */
   constructor(pose, params, lidarOpts = {}) {
      this.x = pose.x;
      this.y = pose.y;
      this.heading = pose.heading;
      this.speed = 0;
      this.alive = true;
      this.cause = null;
      this.params = params;
      this.controls = { forward: false, left: false, right: false, reverse: false };
      this.action = -1; // last DRIVE_ACTIONS index, -1 when set via setControls
      this.speedCap = Infinity; // px/frame; the road's limit when speed limits are obeyed
      this.segHint = -1; // road segment the car is on (set by its episode tracker)
      this.level = 0; // road level the car is on (bridges > 0, tunnels < 0); it only meets borders of its level
      this.lidar = new LidarArray(lidarOpts);
      this.polygon = [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }];
      this.#updatePolygon();
   }

   /** Set the four actuators, applying the Milestone 1 conflict rules. */
   setControls(forward, left, right, reverse) {
      const c = this.controls;
      c.left = !!left && !right;
      c.right = !!right && !left;
      c.forward = !!forward;
      c.reverse = !!reverse && !forward;
      this.action = -1;
   }

   /** Set the actuators from a DRIVE_ACTIONS combination. */
   setAction(index) {
      const a = DRIVE_ACTIONS[index] || DRIVE_ACTIONS[3];
      this.setControls(a.forward, a.left, a.right, a.reverse);
      this.action = index;
   }

   /**
    * Advance one frame: pedals, steering, motion, then collision.
    * @param borderGrid {SpatialGrid}
    */
   step(borderGrid) {
      if (!this.alive) return;
      const p = this.params;
      const c = this.controls;

      if (c.forward) {
         this.speed += p.accel;
      } else if (c.reverse) {
         this.speed -= this.speed > 0 ? p.brake : p.accel * 0.5;
      } else if (this.speed > 0) {
         this.speed = Math.max(0, this.speed - p.drag);
      } else if (this.speed < 0) {
         this.speed = Math.min(0, this.speed + p.drag);
      }
      // Over the top speed (a slower road just began): brake down to it, don't jump.
      const top = this.topSpeed;
      this.speed = this.speed > top ? Math.max(top, this.speed - p.brake) : Math.max(this.speed, -p.maxReverse);

      // Steering flips when reversing, as on a real car.
      if (this.speed !== 0) {
         const steer = c.left ? -1 : c.right ? 1 : 0;
         this.heading = wrapAngle(this.heading + steer * p.turnRate * Math.sign(this.speed));
      }

      this.x += Math.cos(this.heading) * this.speed;
      this.y += Math.sin(this.heading) * this.speed;
      this.#updatePolygon();

      if (borderGrid && this.#touchesBorder(borderGrid)) {
         this.alive = false;
         this.cause = "collision";
         return;
      }
      if (borderGrid) this.lidar.scan(this.x, this.y, this.heading, borderGrid, this.level);
   }

   #updatePolygon() {
      const cos = Math.cos(this.heading), sin = Math.sin(this.heading);
      const hl = this.params.length / 2, hw = this.params.width / 2;
      const q = this.polygon;
      q[0].x = this.x + cos * hl + sin * hw; q[0].y = this.y + sin * hl - cos * hw;
      q[1].x = this.x + cos * hl - sin * hw; q[1].y = this.y + sin * hl + cos * hw;
      q[2].x = this.x - cos * hl - sin * hw; q[2].y = this.y - sin * hl + cos * hw;
      q[3].x = this.x - cos * hl + sin * hw; q[3].y = this.y - sin * hl - cos * hw;
   }

   #touchesBorder(borderGrid) {
      const r = Math.hypot(this.params.length, this.params.width) / 2 + 2;
      const nearby = borderGrid.query(this.x - r, this.y - r, this.x + r, this.y + r);
      const q = this.polygon;
      for (let i = 0; i < nearby.length; i++) {
         const b = nearby[i];
         if ((b.level || 0) !== this.level) continue;
         for (let k = 0; k < 4; k++) {
            if (calculateIntersection(q[k], q[(k + 1) % 4], b.p1, b.p2)) return true;
         }
      }
      return false;
   }

   /** px/frame: the road's limit when speed limits are obeyed, else the car's own maximum. */
   get topSpeed() {
      return Number.isFinite(this.speedCap) ? this.speedCap : this.params.maxSpeed;
   }

   /** Speed in real-world km/h. */
   speedKmh() {
      return (this.speed * 60 / this.params.ppm) * 3.6;
   }

   // ---- drawing -------------------------------------------------------

   static #loadedSprite() {
      if (AutonomousVehicle.#sprite === null) {
         if (typeof Image === "undefined") return null;
         const img = new Image();
         img.src = "assets/vehicleSprite.png";
         AutonomousVehicle.#sprite = img;
      }
      const img = AutonomousVehicle.#sprite;
      return img.complete && img.naturalWidth > 0 ? img : null;
   }

   /** Sprite recoloured with the original mask technique, cached per colour. */
   static #tinted(color) {
      const cached = AutonomousVehicle.#tints.get(color);
      if (cached) return cached;
      const img = AutonomousVehicle.#loadedSprite();
      if (!img || typeof document === "undefined") return null;
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const g = c.getContext("2d");
      g.fillStyle = color;
      g.fillRect(0, 0, c.width, c.height);
      g.globalCompositeOperation = "destination-atop";
      g.drawImage(img, 0, 0);
      g.globalCompositeOperation = "multiply";
      g.drawImage(img, 0, 0);
      g.globalCompositeOperation = "destination-in";
      g.drawImage(img, 0, 0);
      AutonomousVehicle.#tints.set(color, c);
      return c;
   }

   /**
    * @param ctx {CanvasRenderingContext2D}
    * @param theme {object}
    * @param opts {{ isLead?: boolean, showSensors?: boolean }}
    */
   draw(ctx, theme, { isLead = false, showSensors = false } = {}) {
      if (showSensors && this.alive) this.lidar.draw(ctx, theme);

      const w = this.params.width, l = this.params.length;
      ctx.save();
      ctx.translate(this.x, this.y);
      ctx.rotate(this.heading + Math.PI / 2); // the sprite's nose points up

      if (!this.alive) {
         ctx.fillStyle = theme.agentDead;
         ctx.fillRect(-w / 2, -l / 2, w, l);
         ctx.restore();
         return;
      }

      const img = isLead
         ? AutonomousVehicle.#tinted(theme.lead)
         : AutonomousVehicle.#loadedSprite();
      if (img) {
         if (!isLead) ctx.globalAlpha = 0.5;
         ctx.drawImage(img, -w / 2, -l / 2, w, l);
      } else {
         ctx.fillStyle = isLead ? theme.lead : theme.agentAlive;
         ctx.beginPath();
         ctx.roundRect(-w / 2, -l / 2, w, l, Math.min(4, w * 0.2));
         ctx.fill();
      }
      ctx.restore();
   }
}
