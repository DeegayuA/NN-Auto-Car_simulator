class GeoPoint {
   constructor(x, y) {
      this.x = x;
      this.y = y;
   }

   equals(point) {
      return this.x == point.x && this.y == point.y;
   }

   draw(ctx, { size = 18, color = "black", outline = false, fill = false } = {}) {
      const rad = size / 2;
      ctx.beginPath();
      ctx.fillStyle = color;
      ctx.arc(this.x, this.y, rad, 0, Math.PI * 2);
      ctx.fill();
      if (outline) {
         ctx.beginPath();
         ctx.lineWidth = 2;
         ctx.strokeStyle = "#00ffd5"; // neon cyan
         ctx.arc(this.x, this.y, rad * 0.6, 0, Math.PI * 2);
         ctx.stroke();
      }
      if (fill) {
         ctx.beginPath();
         ctx.arc(this.x, this.y, rad * 0.4, 0, Math.PI * 2);
         ctx.fillStyle = "#ff00aa"; // neon pink
         ctx.fill();
      }
   }
}

class LineSegment {
   constructor(p1, p2, oneWay = false) {
      this.p1 = p1;
      this.p2 = p2;
      this.oneWay = oneWay;
   }

   length() {
      return calcDist(this.p1, this.p2);
   }

   directionVector() {
      return normalizeVector(subPoints(this.p2, this.p1));
   }

   equals(seg) {
      return this.includes(seg.p1) && this.includes(seg.p2);
   }

   includes(point) {
      return this.p1.equals(point) || this.p2.equals(point);
   }

   distanceToGeoPoint(point) {
      const proj = this.projectPoint(point);
      if (proj.offset > 0 && proj.offset < 1) {
         return calcDist(point, proj.point);
      }
      const distToP1 = calcDist(point, this.p1);
      const distToP2 = calcDist(point, this.p2);
      return Math.min(distToP1, distToP2);
   }

   projectPoint(point) {
      const a = subPoints(point, this.p1);
      const b = subPoints(this.p2, this.p1);
      const len = calcMagnitude(b);
      if (len === 0) return { point: new GeoPoint(this.p1.x, this.p1.y), offset: 0 };
      const normB = scalePoint(b, 1 / len);
      const scaler = dotProduct(a, normB);
      const proj = {
         point: addPoints(this.p1, scalePoint(normB, scaler)),
         offset: scaler / len,
      };
      return proj;
   }

   draw(ctx, { width = 2, color = "rgba(0, 255, 213, 0.8)", dash = [], cap = "butt" } = {}) {
      ctx.beginPath();
      ctx.lineWidth = width;
      ctx.strokeStyle = color;
      ctx.lineCap = cap;
      if (this.oneWay) {
         dash = [4, 4];
      }
      ctx.setLineDash(dash);
      ctx.moveTo(this.p1.x, this.p1.y);
      ctx.lineTo(this.p2.x, this.p2.y);
      ctx.stroke();
      ctx.setLineDash([]);
   }
}

class GeoPolygon {
   constructor(points) {
      this.points = points;
      this.segments = [];
      for (let i = 1; i <= points.length; i++) {
         this.segments.push(
            new LineSegment(points[i - 1], points[i % points.length])
         );
      }
   }

   static load(info) {
      return new GeoPolygon(
         info.points.map((i) => new GeoPoint(i.x, i.y))
      );
   }

   /** Axis-aligned bounds of the vertices (break() only adds points on edges, so it stays valid). */
   get bbox() {
      if (!this._bbox) {
         let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
         for (const p of this.points) {
            if (p.x < minX) minX = p.x;
            if (p.y < minY) minY = p.y;
            if (p.x > maxX) maxX = p.x;
            if (p.y > maxY) maxY = p.y;
         }
         this._bbox = { minX, minY, maxX, maxY };
      }
      return this._bbox;
   }

   static #indexByBbox(polys) {
      const grid = new SpatialGrid(256);
      polys.forEach((p, i) => {
         const b = p.bbox;
         grid.insert(i, b.minX, b.minY, b.maxX, b.maxY);
      });
      return grid;
   }

   // Same output as the all-pairs algorithm: polygons whose bboxes do not
   // touch cannot intersect or contain each other, so only overlapping pairs
   // are visited (in the original i<j order).
   static union(polys) {
      GeoPolygon.multiBreak(polys);
      const grid = GeoPolygon.#indexByBbox(polys);
      const keptSegments = [];
      for (let i = 0; i < polys.length; i++) {
         for (const seg of polys[i].segments) {
            const mx = (seg.p1.x + seg.p2.x) / 2;
            const my = (seg.p1.y + seg.p2.y) / 2;
            let keep = true;
            for (const j of grid.query(mx, my, mx, my)) {
               if (j !== i && polys[j].containsSegment(seg)) {
                  keep = false;
                  break;
               }
            }
            if (keep) {
               keptSegments.push(seg);
            }
         }
      }
      return keptSegments;
   }

   static multiBreak(polys) {
      const grid = GeoPolygon.#indexByBbox(polys);
      for (let i = 0; i < polys.length - 1; i++) {
         const b = polys[i].bbox;
         const others = grid.query(b.minX, b.minY, b.maxX, b.maxY)
            .filter((j) => j > i)
            .sort((a, c) => a - c);
         for (const j of others) {
            GeoPolygon.break(polys[i], polys[j]);
         }
      }
   }

   static break(poly1, poly2) {
      const segs1 = poly1.segments;
      const segs2 = poly2.segments;
      for (let i = 0; i < segs1.length; i++) {
         let p1 = segs1[i].p1, p2 = segs1[i].p2;
         let minX1 = p1.x < p2.x ? p1.x : p2.x, maxX1 = p1.x > p2.x ? p1.x : p2.x;
         let minY1 = p1.y < p2.y ? p1.y : p2.y, maxY1 = p1.y > p2.y ? p1.y : p2.y;
         let d1x = p2.x - p1.x, d1y = p2.y - p1.y;

         for (let j = 0; j < segs2.length; j++) {
            const q1 = segs2[j].p1, q2 = segs2[j].p2;
            const minX2 = q1.x < q2.x ? q1.x : q2.x, maxX2 = q1.x > q2.x ? q1.x : q2.x;
            if (maxX1 < minX2 || minX1 > maxX2) continue;
            const minY2 = q1.y < q2.y ? q1.y : q2.y, maxY2 = q1.y > q2.y ? q1.y : q2.y;
            if (maxY1 < minY2 || minY1 > maxY2) continue;

            const d2x = q2.x - q1.x, d2y = q2.y - q1.y;
            const bottom = d2y * d1x - d2x * d1y;
            if (bottom > -0.001 && bottom < 0.001) continue;

            const tTop = d2x * (p1.y - q1.y) - d2y * (p1.x - q1.x);
            const t = tTop / bottom;
            if (t <= 0.0001 || t >= 0.9999) continue;

            // Same parameterisation as calculateIntersection(): u is the
            // position along q1→q2.
            const uTop = (q1.x - p1.x) * d1y - (q1.y - p1.y) * d1x;
            const u = uTop / bottom;
            if (u <= 0.0001 || u >= 0.9999) continue;

            const point = new GeoPoint(p1.x + d1x * t, p1.y + d1y * t);
            let aux = segs1[i].p2;
            segs1[i].p2 = point;
            segs1.splice(i + 1, 0, new LineSegment(point, aux));
            aux = segs2[j].p2;
            segs2[j].p2 = point;
            segs2.splice(j + 1, 0, new LineSegment(point, aux));

            p2 = point;
            minX1 = p1.x < p2.x ? p1.x : p2.x;
            maxX1 = p1.x > p2.x ? p1.x : p2.x;
            minY1 = p1.y < p2.y ? p1.y : p2.y;
            maxY1 = p1.y > p2.y ? p1.y : p2.y;
            d1x = p2.x - p1.x;
            d1y = p2.y - p1.y;
         }
      }
   }

   distanceToGeoPoint(point) {
      let min = Infinity;
      for (const s of this.segments) min = Math.min(min, s.distanceToGeoPoint(point));
      return min;
   }

   distanceToPoly(poly) {
      let min = Infinity;
      for (const p of this.points) min = Math.min(min, poly.distanceToGeoPoint(p));
      return min;
   }

   intersectsPoly(poly) {
      for (let s1 of this.segments) {
         for (let s2 of poly.segments) {
            if (calculateIntersection(s1.p1, s1.p2, s2.p1, s2.p2)) {
               return true;
            }
         }
      }
      return false;
   }

   containsSegment(seg) {
      const midpoint = calcAvg(seg.p1, seg.p2);
      return this.containsPoint(midpoint);
   }

   // Fast ray casting algorithm (Jordan curve theorem)
   containsPoint(point) {
      const b = this.bbox;
      if (point.x < b.minX || point.x > b.maxX || point.y < b.minY || point.y > b.maxY) return false;
      const px = point.x, py = point.y;
      const pts = this.points;
      let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
         const xi = pts[i].x, yi = pts[i].y;
         const xj = pts[j].x, yj = pts[j].y;
         if (((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / (yj - yi) + xi)) {
            inside = !inside;
         }
      }
      return inside;
   }

   draw(ctx, { stroke, lineWidth = 2, fill, join = "miter" } = {}) {
      if (!this.points || this.points.length === 0) return;
      ctx.beginPath();
      ctx.lineJoin = join;
      ctx.moveTo(this.points[0].x, this.points[0].y);
      for (let i = 1; i < this.points.length; i++) {
         ctx.lineTo(this.points[i].x, this.points[i].y);
      }
      ctx.closePath();
      
      if (fill) {
         ctx.fillStyle = fill;
         ctx.fill();
      }
      if (stroke) {
         ctx.strokeStyle = stroke;
         ctx.lineWidth = lineWidth;
         ctx.stroke();
      }
   }
}


class GeoEnvelope {
   constructor(skeleton, width, roundness = 1) {
      if (skeleton) {
         this.skeleton = skeleton;
         this.poly = this.#generatePolygon(width, roundness);
      }
   }

   static load(info) {
      const env = new GeoEnvelope();
      env.skeleton = new LineSegment(
         new GeoPoint(info.skeleton.p1.x, info.skeleton.p1.y), 
         new GeoPoint(info.skeleton.p2.x, info.skeleton.p2.y)
      );
      env.poly = GeoPolygon.load(info.poly);
      return env;
   }

   #generatePolygon(width, roundness) {
      const { p1, p2 } = this.skeleton;

      const radius = width / 2;
      const alpha = getAngle(subPoints(p1, p2));
      const alpha_cw = alpha + Math.PI / 2;
      const alpha_ccw = alpha - Math.PI / 2;
      
      const points = [];
      const step = Math.PI / Math.max(1, roundness);
      const eps = step / 2;
      for (let i = alpha_ccw; i <= alpha_cw + eps; i += step) {
         points.push(translatePoint(p1, i, radius));
      }
      for (let i = alpha_ccw; i <= alpha_cw + eps; i += step) {
         points.push(translatePoint(p2, Math.PI + i, radius));
      }

      return new GeoPolygon(points);
   }

   draw(ctx, options) {
      this.poly.draw(ctx, options);
   }
}
