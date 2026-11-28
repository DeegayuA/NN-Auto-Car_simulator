/**
 * simulationWorld.js — Construct and render the map world from OSM MapData.
 *
 * Envelopes are built from road segments and merged into road borders, one
 * geometry cell (~500 m) at a time, so loading more map only redoes the cells
 * it touches. Rendering uses carto-style styling from theme palettes and
 * culls to the viewport.
 */

class SimulationWorld {
   /** Side of a geometry cell in metres. */
   static #CELL_M = 500;

   #roadWidthPx = () => 100;
   #byKey = new Map(); // endpoint coordinates -> road segment, to match segments across updates
   #crossing = new Map(); // segment key -> keys of the roads it overlaps without a junction
   #stubs = new Map(); // key -> level transition stub
   #cells = new Map(); // geometry cell -> its road borders

   constructor() {
      this.mapData = null;
      this.graph = null;
      this.ppm = 10;
      this.roadSegments = [];
      this.roadBorders = [];
      this.borderGrid = new SpatialGrid(256);
      this.buildings = [];
      this.areas = [];
      this.rails = [];
      this.labels = [];
      this.levels = [];
      this.separated = 0;
      this.bounds = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
   }

   /**
    * Build world from MapData and config.
    * @param mapData {MapData}
    * @param cfg {object}
    * @returns {SimulationWorld}
    */
   static build(mapData, cfg) {
      const world = new SimulationWorld();
      world.ppm = cfg?.world?.pixelsPerMeter || 10;
      // Milestone 1: one uniform width (10 m = 100 px); extension: OSM class widths.
      const uniform = cfg?.world?.roadWidthMode !== "byClass";
      const uniformM = cfg?.world?.roadWidthM || 10;
      const roadScale = cfg?.world?.roadWidthScale || 1;
      const minWidthM = 2.2 * (cfg?.vehicle?.widthM || 3);
      world.#roadWidthPx = (seg) => {
         const classM = (typeof ROAD_CLASSES !== "undefined" && ROAD_CLASSES[seg.highway]?.widthM) || 9;
         return Math.max(minWidthM, uniform ? uniformM : classM * roadScale) * world.ppm;
      };
      return world.update(mapData);
   }

   /**
    * Swap in new MapData (e.g. from a merged extract). Segments are matched to
    * the current ones by endpoint coordinates; overlapping roads are searched
    * again only near added or removed roads, and road borders are recomputed
    * only in the geometry cells whose road pieces changed. The result equals a
    * fresh build.
    * @param mapData {MapData}
    * @returns {SimulationWorld} this
    */
   update(mapData) {
      this.mapData = mapData;
      this.graph = mapData.graph;
      this.roadSegments = mapData.graph ? mapData.graph.segments : [];
      this.buildings = mapData.buildings || [];
      this.areas = mapData.areas || [];
      this.rails = mapData.rails || [];
      this.labels = mapData.labels || [];

      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      if (this.graph && this.graph.points.length > 0) {
         for (const p of this.graph.points) {
            if (p.x < minX) minX = p.x;
            if (p.x > maxX) maxX = p.x;
            if (p.y < minY) minY = p.y;
            if (p.y > maxY) maxY = p.y;
         }
      } else {
         minX = -1000; maxX = 1000; minY = -1000; maxY = 1000;
      }
      this.bounds = { minX, minY, maxX, maxY };

      // Match segments to the current ones; note the cells added or removed roads reach.
      const segs = this.roadSegments;
      const byKey = new Map();
      const keys = new Array(segs.length);
      const prevLevel = new Array(segs.length); // level of each segment's match in the current world
      const touched = new Set();
      let maxWidthPx = 0;
      segs.forEach((seg, i) => {
         seg.widthPx = this.#roadWidthPx(seg);
         maxWidthPx = Math.max(maxWidthPx, seg.widthPx);
         if (seg.osmLevel === undefined) seg.osmLevel = seg.level || 0; // as mapped; .level may be raised below
         keys[i] = SimulationWorld.#keyOf(seg);
         byKey.set(keys[i], seg);
         const old = this.#byKey.get(keys[i]);
         if (old) prevLevel[i] = old.level;
         else for (const c of this.#cellsOf(seg)) touched.add(c);
      });
      for (const [key, old] of this.#byKey) if (!byKey.has(key)) for (const c of this.#cellsOf(old)) touched.add(c);
      this.#byKey = byKey;

      // A level depends on every road near a crossing, so levels are separated
      // again everywhere, searching for overlaps only within a cell of the
      // change; cells of roads that moved level are redone.
      const near = SimulationWorld.#dilate(touched, 1);
      for (const seg of segs) seg.level = seg.osmLevel;
      this.#separateOverlaps(segs, keys, segs.map((s) => this.#cellsOf(s).some((c) => near.has(c))));
      const dirty = new Set(touched);
      const mark = (s) => {
         for (const c of this.#cellsOf(s)) dirty.add(c);
      };
      segs.forEach((seg, i) => {
         if (prevLevel[i] !== seg.level) mark(seg);
      });
      this.separated = segs.filter((s) => s.level !== s.osmLevel).length;

      // Roads on different levels (bridges, tunnels) cross without meeting, so
      // each level gets its own road surface, with borders tagged by level.
      const byLevel = new Map();
      for (const seg of segs) {
         if (!byLevel.has(seg.level)) byLevel.set(seg.level, []);
         byLevel.get(seg.level).push(seg);
      }
      this.levels = [...byLevel.keys()].sort((a, b) => a - b).map((level) => ({ level, segments: byLevel.get(level) }));
      const stubs = new Map();
      if (this.levels.length > 1) {
         for (const s of this.#transitionStubs(segs, maxWidthPx)) stubs.set(`${s.level},${s.p1.x},${s.p1.y},${s.p2.x},${s.p2.y},${s.widthPx}`, s);
      }
      for (const [key, s] of this.#stubs) if (!stubs.has(key)) mark(s);
      for (const [key, s] of stubs) if (!this.#stubs.has(key)) mark(s);
      this.#stubs = stubs;

      // Each dirty cell: the union of the envelopes reaching it, per level, clipped to the cell.
      const work = new Map(); // cell -> level -> road pieces, in build order
      for (const list of [segs, stubs.values()]) {
         for (const s of list) {
            for (const c of this.#cellsOf(s)) {
               if (!dirty.has(c)) continue;
               if (!work.has(c)) work.set(c, new Map());
               const levels = work.get(c);
               if (!levels.has(s.level)) levels.set(s.level, []);
               levels.get(s.level).push(s);
            }
         }
      }
      const size = SimulationWorld.#CELL_M * this.ppm;
      for (const c of dirty) {
         for (const b of this.#cells.get(c) || []) this.borderGrid.removeSegment(b);
         const x0 = (Math.floor(c / 0x8000) - 0x4000) * size, y0 = ((c % 0x8000) - 0x4000) * size;
         const borders = [];
         for (const [level, pieces] of work.get(c) || []) {
            for (const b of GeoPolygon.union(pieces.map((s) => new GeoEnvelope(s, s.widthPx, 8).poly))) {
               const piece = SimulationWorld.#clip(b, x0, y0, x0 + size, y0 + size);
               if (!piece) continue;
               piece.level = level;
               borders.push(piece);
               this.borderGrid.insertSegment(piece);
            }
         }
         if (borders.length) this.#cells.set(c, borders);
         else this.#cells.delete(c);
      }
      this.roadBorders = [...this.#cells.values()].flat();
      return this;
   }

   static #keyOf(seg) {
      return `${seg.p1.x},${seg.p1.y},${seg.p2.x},${seg.p2.y},${seg.osmLevel},${seg.widthPx}`;
   }

   /** Geometry cells the envelope of road piece s reaches (its bbox plus a margin). */
   #cellsOf(s) {
      const r = s.widthPx / 2 + 1;
      return this.#cellsIn(Math.min(s.p1.x, s.p2.x) - r, Math.min(s.p1.y, s.p2.y) - r, Math.max(s.p1.x, s.p2.x) + r, Math.max(s.p1.y, s.p2.y) + r);
   }

   #cellsIn(minX, minY, maxX, maxY) {
      const size = SimulationWorld.#CELL_M * this.ppm;
      const out = [];
      for (let cx = Math.floor(minX / size); cx <= Math.floor(maxX / size); cx++) {
         for (let cy = Math.floor(minY / size); cy <= Math.floor(maxY / size); cy++) out.push((cx + 0x4000) * 0x8000 + cy + 0x4000);
      }
      return out;
   }

   /** The cells plus every cell within n cells of one of them. */
   static #dilate(cells, n) {
      const out = new Set();
      for (const c of cells) {
         for (let dx = -n; dx <= n; dx++) {
            for (let dy = -n; dy <= n; dy++) out.add(c + dx * 0x8000 + dy);
         }
      }
      return out;
   }

   /** The part of segment b inside the box (Liang-Barsky), b itself when wholly inside, null when outside. */
   static #clip(b, x0, y0, x1, y1) {
      const { p1, p2 } = b;
      if (Math.min(p1.x, p2.x) >= x0 && Math.max(p1.x, p2.x) <= x1 && Math.min(p1.y, p2.y) >= y0 && Math.max(p1.y, p2.y) <= y1) return b;
      const dx = p2.x - p1.x, dy = p2.y - p1.y;
      let t0 = 0, t1 = 1;
      for (const [p, q] of [[-dx, p1.x - x0], [dx, x1 - p1.x], [-dy, p1.y - y0], [dy, y1 - p1.y]]) {
         if (p === 0) {
            if (q < 0) return null;
         } else if (p < 0) t0 = Math.max(t0, q / p);
         else t1 = Math.min(t1, q / p);
      }
      if (t1 - t0 < 1e-9) return null;
      return new LineSegment(new GeoPoint(p1.x + dx * t0, p1.y + dy * t0), new GeoPoint(p1.x + dx * t1, p1.y + dy * t1));
   }

   /**
    * Where a ramp joins a road of another level, each surface continues a
    * little onto the other level's road (stopping short of any road that one
    * crosses), so a car meets no border there and its sensors see no wall at
    * the join.
    * @returns {LineSegment[]} stubs, each with .level (the surface it extends) and .widthPx
    */
   #transitionStubs(segs, maxWidthPx) {
      const STUB_M = 22;
      // Levels meet only at the ends of raised or sunk roads.
      const levelsAt = new Map(); // such an end -> levels of the roads meeting there
      for (const seg of segs) {
         if (seg.level === 0) continue;
         levelsAt.set(seg.p1, new Set());
         levelsAt.set(seg.p2, new Set());
      }
      for (const seg of segs) {
         levelsAt.get(seg.p1)?.add(seg.level);
         levelsAt.get(seg.p2)?.add(seg.level);
      }
      // A crossing further than this from the join cannot shorten a stub.
      const reach = STUB_M * this.ppm + maxWidthPx;
      const joinCells = new Set();
      for (const [p, levels] of levelsAt) {
         if (levels.size > 1) for (const c of this.#cellsIn(p.x - reach, p.y - reach, p.x + reach, p.y + reach)) joinCells.add(c);
      }
      const grid = SpatialGrid.fromSegments(segs.filter((s) => this.#cellsOf(s).some((c) => joinCells.has(c))), 64 * this.ppm);
      const stubs = [];
      for (const seg of segs) {
         for (const [p, q] of [[seg.p1, seg.p2], [seg.p2, seg.p1]]) {
            const levels = levelsAt.get(p);
            const segLen = Math.hypot(q.x - p.x, q.y - p.y);
            if (!levels || levels.size < 2 || segLen < 1e-6) continue;
            for (const other of levels) {
               if (other === seg.level) continue;
               let len = Math.min(STUB_M * this.ppm, segLen);
               const minX = Math.max(Math.min(p.x, q.x), p.x - reach), maxX = Math.min(Math.max(p.x, q.x), p.x + reach);
               const minY = Math.max(Math.min(p.y, q.y), p.y - reach), maxY = Math.min(Math.max(p.y, q.y), p.y + reach);
               for (const c of grid.query(minX, minY, maxX, maxY)) {
                  if (c.level !== other || c.p1 === p || c.p2 === p) continue;
                  const hit = calculateIntersection(p, q, c.p1, c.p2);
                  if (hit) len = Math.min(len, hit.offset * segLen - (seg.widthPx + c.widthPx) / 2);
               }
               if (len <= 0) continue;
               const stub = new LineSegment(p, new GeoPoint(p.x + ((q.x - p.x) * len) / segLen, p.y + ((q.y - p.y) * len) / segLen));
               stub.widthPx = seg.widthPx;
               stub.level = other;
               stubs.push(stub);
            }
         }
      }
      return stubs;
   }

   /**
    * Roads whose surfaces overlap without meeting in the road graph must not
    * share a surface when they lie at different heights, or a car could drive
    * from one onto the other. That happens where a bridge's ground-level
    * approach still lies over a road beside or below it (the approach takes
    * the bridge's level), where OSM ways cross without a shared node, and
    * where unjoined roads run side by side (the two carriageways of a dual
    * carriageway, with a median between them): the less important road, or
    * the later one, is lifted one level. A level here is a road surface; the
    * mapped level (osmLevel) decides how a road is drawn.
    *
    * Which roads overlap without meeting depends only on the geometry, so it
    * is kept between updates and searched again only where asked.
    * @param segs {LineSegment[]}
    * @param keys {string[]} their keys
    * @param search {boolean[]} whether to search each one's overlaps again
    */
   #separateOverlaps(segs, keys, search) {
      const ppm = this.ppm;
      const at = new Map(); // point -> segments meeting there
      for (const s of segs) {
         for (const p of [s.p1, s.p2]) {
            if (!at.has(p)) at.set(p, []);
            at.get(p).push(s);
         }
      }
      // Segments within `reach` of road length of s, through segments `keep` accepts (breadth-first; distances are upper bounds).
      const around = (s, reach, keep = () => true) => {
         const seen = new Map([[s, 0]]);
         const queue = [[s.p1, 0], [s.p2, 0]];
         for (let i = 0; i < queue.length; i++) {
            const [p, d] = queue[i];
            for (const t of at.get(p)) {
               if (seen.has(t) || !keep(t)) continue;
               seen.set(t, d);
               const nd = d + t.length();
               if (nd < reach) queue.push([t.p1 === p ? t.p2 : t.p1, nd]);
            }
         }
         return seen;
      };
      const distSq = (p, a, b) => {
         const dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy;
         const t = len ? clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / len, 0, 1) : 0;
         return (p.x - a.x - t * dx) ** 2 + (p.y - a.y - t * dy) ** 2;
      };
      const gap = (a, b) => (calculateIntersection(a.p1, a.p2, b.p1, b.p2) ? 0 :
         Math.sqrt(Math.min(distSq(a.p1, b.p1, b.p2), distSq(a.p2, b.p1, b.p2), distSq(b.p1, a.p1, a.p2), distSq(b.p2, a.p1, a.p2))));
      const rank = (s) => (typeof ROAD_CLASSES !== "undefined" && ROAD_CLASSES[s.highway]?.rank) ?? 9;
      // The level of a mapped bridge or tunnel within 150 m along s's own road (same class), if any: s is its approach.
      // Mapped levels only, so a lifted road never lifts its neighbours in turn.
      const deckNear = (s) => {
         let best = null;
         for (const t of around(s, 150 * ppm, (t) => t.highway === s.highway).keys()) {
            if (t.osmLevel !== 0 && t.osmLevel !== s.level && (best === null || Math.abs(t.osmLevel) > Math.abs(best))) best = t.osmLevel;
         }
         return best;
      };

      // A search meets roads up to a cell beyond the searched ones.
      const reached = new Set();
      segs.forEach((s, i) => search[i] && this.#cellsOf(s).forEach((c) => reached.add(c)));
      const zone = SimulationWorld.#dilate(reached, 1);
      const grid = SpatialGrid.fromSegments(segs.filter((s) => this.#cellsOf(s).some((c) => zone.has(c))), 64 * ppm);
      const index = new Map(segs.map((s, i) => [s, i]));
      const crossing = new Map(); // road -> roads it overlaps without a junction, in segment order
      const found = new Map(); // the same by keys, for the next update
      segs.forEach((a, i) => {
         let others = [];
         if (!search[i]) {
            others = (this.#crossing.get(keys[i]) || []).map((k) => this.#byKey.get(k));
         } else {
            const r = a.widthPx;
            const minX = Math.min(a.p1.x, a.p2.x) - r, maxX = Math.max(a.p1.x, a.p2.x) + r;
            const minY = Math.min(a.p1.y, a.p2.y) - r, maxY = Math.max(a.p1.y, a.p2.y) + r;
            let local = null;
            for (const b of grid.query(minX, minY, maxX, maxY)) {
               if (b === a || b.p1 === a.p1 || b.p1 === a.p2 || b.p2 === a.p1 || b.p2 === a.p2) continue; // they meet: a junction
               if (gap(a, b) >= (a.widthPx + b.widthPx) / 2 - 0.5 * ppm) continue;
               local ??= around(a, 60 * ppm);
               if (!local.has(b)) others.push(b); // unless they meet nearby: a junction, not a crossing
            }
         }
         if (!others.length) return;
         // Which road is lifted depends on the order pairs are met: segment order, however they were found.
         others.sort((x, y) => index.get(x) - index.get(y));
         crossing.set(a, others);
         found.set(keys[i], search[i] ? others.map(SimulationWorld.#keyOf) : this.#crossing.get(keys[i]));
      });
      this.#crossing = found;

      for (let pass = 0; pass < 3; pass++) {
         let changed = false;
         for (const [a, others] of crossing) {
            for (const b of others) {
               if (b.level !== a.level) continue;
               const da = deckNear(a), db = deckNear(b);
               let lift, level;
               if (da !== null && db === null) [lift, level] = [a, da];
               else if (db !== null && da === null) [lift, level] = [b, db];
               else [lift, level] = rank(a) >= rank(b) ? [a, a.level + 1] : [b, b.level + 1];
               lift.level = level;
               changed = true;
               if (lift === a) break;
            }
         }
         if (!changed) break;
      }
   }

   /**
    * Render the world onto a 2D canvas context.
    * @param ctx {CanvasRenderingContext2D}
    * @param view {{ minX: number, minY: number, maxX: number, maxY: number, zoom: number }}
    * @param theme {object}
    * @param layers {{ buildings3d?: boolean, labels?: boolean, borders?: boolean }}
    */
   draw(ctx, view, theme, layers = {}) {
      if (!ctx || !theme) return;
      const { minX, minY, maxX, maxY, zoom = 1 } = view;

      // 1. Land background
      ctx.fillStyle = theme.land || "#f2efe9";
      ctx.fillRect(minX, minY, maxX - minX, maxY - minY);

      // 2. Landuse & Natural areas (polygons)
      for (let i = 0; i < this.areas.length; i++) {
         const area = this.areas[i];
         const b = area.poly.bbox;
         if (b.maxX < minX || b.minX > maxX || b.maxY < minY || b.minY > maxY) continue;
         const fill = theme[area.kind] || theme.green || "#cdebb0";
         area.poly.draw(ctx, { fill });
      }

      // Helper for segment culling
      const segVisible = (seg) => {
         const sMinX = Math.min(seg.p1.x, seg.p2.x);
         const sMaxX = Math.max(seg.p1.x, seg.p2.x);
         const sMinY = Math.min(seg.p1.y, seg.p2.y);
         const sMaxY = Math.max(seg.p1.y, seg.p2.y);
         return !(sMaxX < minX || sMinX > maxX || sMaxY < minY || sMinY > maxY);
      };

      // 3. Road casings
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      const casingExtra = 2 * this.ppm * 0.4; // ~0.4 m kerb line each side

      // 4. Road fills, lowest level first so bridges cover the roads they cross;
      // mapped tunnels are faded, mapped bridges get a wider casing (a road
      // lifted only to keep it apart from its neighbour looks like any road),
      // and each level carries its own lane markings.
      const levels = this.levels || [{ level: 0, segments: this.roadSegments }];
      for (const { level, segments } of levels) {
         ctx.globalAlpha = level < 0 ? 0.45 : 1;
         ctx.strokeStyle = theme.roadCasing || "#bbb3a6";
         for (const seg of segments) {
            if (!segVisible(seg)) continue;
            ctx.lineWidth = seg.widthPx + casingExtra * ((seg.osmLevel ?? level) > 0 ? 3 : 1);
            ctx.beginPath();
            ctx.moveTo(seg.p1.x, seg.p1.y);
            ctx.lineTo(seg.p2.x, seg.p2.y);
            ctx.stroke();
         }
         for (const seg of segments) {
            if (!segVisible(seg)) continue;
            ctx.strokeStyle = (theme.road && theme.road[seg.highway]) || theme.road?.residential || "#ffffff";
            ctx.lineWidth = seg.widthPx;
            ctx.beginPath();
            ctx.moveTo(seg.p1.x, seg.p1.y);
            ctx.lineTo(seg.p2.x, seg.p2.y);
            ctx.stroke();
         }
         // Lane markings: a dashed centre line on two-way roads when a driving side is set.
         if (layers.lanes) {
            ctx.strokeStyle = theme.laneMark || "rgba(255, 255, 255, 0.9)";
            ctx.lineWidth = 0.15 * this.ppm;
            ctx.setLineDash([3 * this.ppm, 3 * this.ppm]);
            ctx.beginPath();
            for (const seg of segments) {
               if (seg.oneWay || !segVisible(seg)) continue;
               ctx.moveTo(seg.p1.x, seg.p1.y);
               ctx.lineTo(seg.p2.x, seg.p2.y);
            }
            ctx.stroke();
            ctx.setLineDash([]);
         }
      }
      ctx.globalAlpha = 1;

      // 5. Rails
      if (this.rails && this.rails.length > 0) {
         ctx.strokeStyle = theme.rail || "#9e9e9e";
         ctx.lineWidth = Math.max(2, 2 * this.ppm / 10);
         ctx.beginPath();
         for (let i = 0; i < this.rails.length; i++) {
            const seg = this.rails[i];
            if (!segVisible(seg)) continue;
            ctx.moveTo(seg.p1.x, seg.p1.y);
            ctx.lineTo(seg.p2.x, seg.p2.y);
         }
         ctx.stroke();
      }

      // 6. Buildings
      const is3D = layers.buildings3d;
      const bColor = theme.building || "#d9d0c9";
      const bEdge = theme.buildingEdge || "#c4b6ab";
      const bTop = theme.buildingTop || "#e7e0da";

      for (let i = 0; i < this.buildings.length; i++) {
         const b = this.buildings[i];
         const bbox = b.poly.bbox;
         if (bbox.maxX < minX || bbox.minX > maxX || bbox.maxY < minY || bbox.minY > maxY) continue;

         if (is3D && b.levels && b.levels > 1) {
            const heightPx = b.levels * 3 * this.ppm / 10;
            // Draw sides
            const pts = b.poly.points;
            ctx.fillStyle = bColor;
            ctx.strokeStyle = bEdge;
            ctx.lineWidth = 1;
            for (let j = 0; j < pts.length; j++) {
               const p1 = pts[j];
               const p2 = pts[(j + 1) % pts.length];
               ctx.beginPath();
               ctx.moveTo(p1.x, p1.y);
               ctx.lineTo(p2.x, p2.y);
               ctx.lineTo(p2.x, p2.y - heightPx);
               ctx.lineTo(p1.x, p1.y - heightPx);
               ctx.closePath();
               ctx.fill();
               ctx.stroke();
            }
            // Draw top
            ctx.beginPath();
            ctx.moveTo(pts[0].x, pts[0].y - heightPx);
            for (let j = 1; j < pts.length; j++) {
               ctx.lineTo(pts[j].x, pts[j].y - heightPx);
            }
            ctx.closePath();
            ctx.fillStyle = bTop;
            ctx.fill();
            ctx.stroke();
         } else {
            b.poly.draw(ctx, { fill: bColor, stroke: bEdge, lineWidth: 1 });
         }
      }

      // 6c. Edge of the loaded area: roads are cut here.
      if (layers.boundary && this.mapData?.meta?.radiusM) {
         const r = this.mapData.meta.radiusM * 1.2 * this.ppm;
         ctx.strokeStyle = theme.boundary || "rgba(55, 65, 81, 0.45)";
         ctx.lineWidth = 2 / zoom;
         ctx.setLineDash([12 / zoom, 8 / zoom]);
         ctx.beginPath();
         ctx.arc(0, 0, r, 0, Math.PI * 2);
         ctx.stroke();
         ctx.setLineDash([]);
      }

      // 7. Optional debug borders
      if (layers.borders && this.roadBorders.length > 0) {
         ctx.strokeStyle = theme.border || "rgba(220, 38, 38, 0.55)";
         ctx.lineWidth = 2;
         ctx.beginPath();
         for (let i = 0; i < this.roadBorders.length; i++) {
            const seg = this.roadBorders[i];
            if (!segVisible(seg)) continue;
            ctx.moveTo(seg.p1.x, seg.p1.y);
            ctx.lineTo(seg.p2.x, seg.p2.y);
         }
         ctx.stroke();
      }

      // 8. Labels
      if (layers.labels !== false && zoom >= 0.3 && this.labels && this.labels.length > 0) {
         ctx.font = `600 ${(12 / zoom).toFixed(1)}px Inter, system-ui, sans-serif`;
         ctx.textAlign = "center";
         ctx.textBaseline = "middle";
         const halo = theme.labelHalo || "rgba(255, 255, 255, 0.9)";
         const textCol = theme.label || "#374151";

         // Skip a label that doesn't fit its road piece, overlaps one already
         // placed, or repeats the same name close by (circles of half the width).
         const placed = [];
         for (let i = 0; i < this.labels.length; i++) {
            const lbl = this.labels[i];
            if (lbl.x < minX || lbl.x > maxX || lbl.y < minY || lbl.y > maxY) continue;
            const r = ctx.measureText(lbl.text).width / 2;
            if (lbl.len && 2 * r > lbl.len * 1.2) continue;
            let clash = false;
            for (const p of placed) {
               const d = Math.hypot(p.x - lbl.x, p.y - lbl.y);
               if (d < (p.r + r) * 0.9 || (p.text === lbl.text && d < 3 * (p.r + r))) {
                  clash = true;
                  break;
               }
            }
            if (clash) continue;
            placed.push({ x: lbl.x, y: lbl.y, r, text: lbl.text });
            ctx.save();
            ctx.translate(lbl.x, lbl.y);
            ctx.rotate(lbl.angle);
            ctx.strokeStyle = halo;
            ctx.lineWidth = 3 / zoom;
            ctx.strokeText(lbl.text, 0, 0);
            ctx.fillStyle = textCol;
            ctx.fillText(lbl.text, 0, 0);
            ctx.restore();
         }
      }
   }
}
