/**
 * lidarArray.js — The car's range sensor.
 *
 * Milestone 1 geometry by default: five beams fanned over 90°, 220 px long.
 * Each beam returns 1 − t for the nearest road-border hit at fractional
 * distance t along the beam, or 0 when nothing is within range. Beam 0 is
 * the leftmost (heading − spread/2; turning left decreases the heading).
 */
class LidarArray {
   /**
    * @param opts {{ rays?: number, spreadRad?: number, rangePx?: number }}
    */
   constructor({ rays = 5, spreadRad = Math.PI / 2, rangePx = 220 } = {}) {
      this.rays = rays;
      this.spreadRad = spreadRad;
      this.rangePx = rangePx;

      this.readings = new Float32Array(rays);
      this.hits = new Array(rays).fill(null);
      this.ends = [];
      for (let i = 0; i < rays; i++) this.ends.push({ x: 0, y: 0 });
      this.origin = { x: 0, y: 0 };
   }

   /** Angle of beam i relative to the heading. */
   beamOffset(i) {
      return this.rays > 1 ? (i / (this.rays - 1) - 0.5) * this.spreadRad : 0;
   }

   /**
    * Cast every beam against the road borders near (x, y).
    * @param x {number}
    * @param y {number}
    * @param heading {number}
    * @param borderGrid {SpatialGrid}
    */
   scan(x, y, heading, borderGrid, level = 0) {
      this.origin.x = x;
      this.origin.y = y;
      // One grid query covers every beam.
      const candidates = borderGrid ? borderGrid.queryRadius(this.origin, this.rangePx) : [];

      for (let i = 0; i < this.rays; i++) {
         const angle = heading + this.beamOffset(i);
         const end = this.ends[i];
         end.x = x + Math.cos(angle) * this.rangePx;
         end.y = y + Math.sin(angle) * this.rangePx;

         let best = null;
         for (let j = 0; j < candidates.length; j++) {
            const seg = candidates[j];
            if ((seg.level || 0) !== level) continue;
            const hit = calculateIntersection(this.origin, end, seg.p1, seg.p2);
            if (hit && (!best || hit.offset < best.offset)) best = hit;
         }

         this.hits[i] = best;
         this.readings[i] = best ? 1 - best.offset : 0;
      }
   }

   /**
    * The original look: a beam to the hit (or full length), a hit dot with a
    * soft halo, and a faint line for the unused remainder of the beam.
    * @param ctx {CanvasRenderingContext2D}
    * @param theme {object}
    */
   draw(ctx, theme) {
      const beam = theme.sensor || "rgba(217, 119, 6, 0.55)";
      const hitColor = theme.sensorHit || "#ea580c";
      const o = this.origin;

      ctx.save();
      ctx.lineCap = "round";
      for (let i = 0; i < this.rays; i++) {
         const end = this.ends[i];
         const hit = this.hits[i];
         const stop = hit || end;

         ctx.lineWidth = 2;
         ctx.strokeStyle = beam;
         ctx.globalAlpha = 1;
         ctx.beginPath();
         ctx.moveTo(o.x, o.y);
         ctx.lineTo(stop.x, stop.y);
         ctx.stroke();

         if (hit) {
            ctx.globalAlpha = 0.18;
            ctx.beginPath();
            ctx.moveTo(hit.x, hit.y);
            ctx.lineTo(end.x, end.y);
            ctx.stroke();

            ctx.fillStyle = hitColor;
            ctx.globalAlpha = 0.2;
            ctx.beginPath();
            ctx.arc(hit.x, hit.y, 8, 0, Math.PI * 2);
            ctx.fill();
            ctx.globalAlpha = 1;
            ctx.beginPath();
            ctx.arc(hit.x, hit.y, 4, 0, Math.PI * 2);
            ctx.fill();
         }
      }
      ctx.restore();
   }
}
