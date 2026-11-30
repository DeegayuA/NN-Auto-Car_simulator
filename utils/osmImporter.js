/**
 * osmImporter.js — OpenStreetMap (Sri Lanka) ingestion.
 *
 * Place search (Nominatim) -> area download (Overpass) -> compact extract
 * (the format bundles and the localStorage cache hold) -> MapData: a
 * projected, simplified, connected road NodeGraph plus buildings, landuse
 * areas, rails and street labels. Map data © OpenStreetMap contributors, ODbL.
 */

/** Drivable road classes: carriageway width (m) and importance (0 = highest). *_link ways use their base class. */
// speedKmh: default limit when OSM has no maxspeed tag (Sri Lankan practice:
// expressways 100, A-roads 70, built-up roads 50 and below).
const ROAD_CLASSES = {
   motorway: { widthM: 16, rank: 0, speedKmh: 100 },
   trunk: { widthM: 14, rank: 1, speedKmh: 70 },
   primary: { widthM: 12, rank: 2, speedKmh: 60 },
   secondary: { widthM: 11, rank: 3, speedKmh: 50 },
   tertiary: { widthM: 10, rank: 4, speedKmh: 50 },
   unclassified: { widthM: 9, rank: 5, speedKmh: 40 },
   residential: { widthM: 9, rank: 5, speedKmh: 40 },
   living_street: { widthM: 8, rank: 6, speedKmh: 20 },
   service: { widthM: 8, rank: 7, speedKmh: 20 },
};

/**
 * Sri Lankan name for a road's type: the route number decides first (E =
 * expressway, A and B = national highways), then the OSM class.
 * @param seg {{highway: string, link?: boolean, ref?: string}}
 */
function roadKind(seg) {
   const ref = String(seg.ref || "").trim().toUpperCase();
   const ramp = seg.link ? " ramp" : "";
   if (/^E\d/.test(ref) || seg.highway === "motorway") return `Expressway${ramp}`;
   if (/^A\d/.test(ref)) return `A-road${ramp}`;
   if (/^B\d/.test(ref)) return `B-road${ramp}`;
   const byClass = { trunk: "Trunk road", primary: "Main road", secondary: "Secondary road", tertiary: "Minor road", unclassified: "Local road", residential: "Residential road", living_street: "Lane", service: "Service road" };
   return (byClass[seg.highway] || "Road") + ramp;
}

/** OSM maxspeed ("50", "30 mph", "LK:urban") -> km/h, or null when not numeric. */
function parseMaxSpeed(tag) {
   const m = /^\s*(\d+(?:\.\d+)?)\s*(mph)?/i.exec(String(tag ?? ""));
   if (!m) return null;
   const v = parseFloat(m[1]) * (m[2] ? 1.609 : 1);
   return v > 0 && v < 200 ? Math.round(v) : null;
}

const OsmImporter = (() => {
   const LINKABLE = ["motorway", "trunk", "primary", "secondary", "tertiary"];
   const RAILWAYS = ["rail", "light_rail"];
   /** Closed-way landuse kinds, first match wins. */
   const AREA_KINDS = [
      ["water", { natural: ["water"], waterway: ["riverbank"], landuse: ["reservoir", "basin"] }],
      ["park", { leisure: ["park", "garden", "pitch", "playground"] }],
      ["green", { landuse: ["grass", "meadow", "forest", "village_green", "recreation_ground"], natural: ["wood", "scrub", "grassland", "wetland"] }],
      ["farmland", { landuse: ["farmland", "orchard", "plantation", "allotments", "paddy"] }],
   ];
   const KEEP_TAGS = ["highway", "name", "name:en", "ref", "oneway", "junction", "maxspeed", "bridge", "tunnel", "layer", "building", "building:levels", "landuse", "natural", "leisure", "waterway", "railway", "crop", "lanes"];

   const M_PER_DEG_LAT = 110574;
   const M_PER_DEG_LON = 111320;
   const SIMPLIFY_M = 1.5;
   const MERGE_M = 1.5;
   const SNAP_M = 8; // dead-end road ends this close to another road are joined to it
   const BUILDING_MARGIN_M = 150;
   const CLIP_FACTOR = 1.2; // roads and rails are cut at CLIP_FACTOR x radiusM from the centre
   const MIN_SEGMENTS = 5;
   const NOMINATIM = "https://nominatim.openstreetmap.org/search";
   const SEARCH_GAP_MS = 1100;
   const FETCH_TIMEOUT_MS = 60000;
   const SKELETON_TRY_MS = 12000; // per server, for the optional expressway lookup
   const LK_BOX = { s: 5.85, w: 79.5, n: 9.9, e: 81.95 }; // Sri Lanka: its expressways are bundled (maps/bundled/expressways-lk.js)
   let lastGood = null; // the Overpass server that answered last
   const CACHE_PREFIX = "nnac.osm.";
   const CACHE_INDEX = "nnac.osm.index";
   const CACHE_MAX = 6;

   let nextSearchAt = 0;
   const bundleLoads = new Map(); // preset id -> Promise of the injected bundle script

   /**
    * Vertical level of a road: 0 at grade, above 0 on bridges, below 0 in
    * tunnels. Roads on different levels cross without meeting.
    */
   function roadLevel(t) {
      const layer = parseInt(t.layer, 10);
      if (t.bridge && t.bridge !== "no") return Math.max(1, Number.isFinite(layer) ? layer : 1);
      if (t.tunnel && t.tunnel !== "no") return Math.min(-1, Number.isFinite(layer) ? layer : -1);
      return Number.isFinite(layer) ? clamp(layer, -3, 3) : 0;
   }

   /** {base, link} for a drivable highway tag, else null. */
   function roadClass(highway, includeService) {
      if (typeof highway !== "string") return null;
      const link = highway.endsWith("_link");
      const base = link ? highway.slice(0, -5) : highway;
      if (link ? !LINKABLE.includes(base) : !Object.hasOwn(ROAD_CLASSES, base)) return null;
      if (base === "service" && !includeService) return null;
      return { base, link };
   }

   /** One-way as the map reads a way's tags, for its base class: {oneWay, reverse} (reverse: drawn against the traffic). */
   function oneWayOf(t, base) {
      const reverse = t.oneway === "-1";
      const oneWay = reverse || ["yes", "1", "true"].includes(t.oneway) || (t.oneway !== "no" && (base === "motorway" || t.junction === "roundabout"));
      return { oneWay, reverse };
   }

   function areaKind(tags) {
      for (const [kind, rules] of AREA_KINDS) {
         for (const key in rules) if (rules[key].includes(tags[key])) return kind;
      }
      return null;
   }

   /** 'road' | 'rail' | 'building' | area kind | null. */
   function wayKind(tags, includeService) {
      if (roadClass(tags.highway, includeService)) return "road";
      if (tags.building && tags.building !== "no") return "building";
      if (RAILWAYS.includes(tags.railway)) return "rail";
      return areaKind(tags);
   }

   const isClosed = (ids) => ids.length >= 4 && ids[0] === ids[ids.length - 1];
   const isLinear = (kind) => kind === "road" || kind === "rail";
   const round7 = (v) => Math.round(v * 1e7) / 1e7;

   /** Overpass clauses for every road, building, rail and area way matching `filter` (an around or bbox filter). */
   function detailClauses(filter, includeService) {
      const roads = Object.keys(ROAD_CLASSES)
         .filter((c) => includeService || c !== "service")
         .concat(LINKABLE.map((c) => `${c}_link`));
      const areaValues = {};
      for (const [, rules] of AREA_KINDS) {
         for (const key in rules) (areaValues[key] = areaValues[key] || []).push(...rules[key]);
      }
      return [
         `way${filter}["highway"~"^(${roads.join("|")})$"];`,
         `way${filter}["building"];`,
         `way${filter}["railway"~"^(${RAILWAYS.join("|")})$"];`,
         ...Object.entries(areaValues).map(([key, values]) => `way${filter}["${key}"~"^(${values.join("|")})$"];`),
      ];
   }

   function buildQuery({ lat, lon, radiusM, includeService = false }) {
      const clauses = detailClauses(`(around:${Math.round(radiusM)},${+lat},${+lon})`, includeService);
      return `[out:json][timeout:60];\n(\n  ${clauses.join("\n  ")}\n);\nout body;\n>;\nout skel qt;`;
   }

   /** Overpass JSON -> compact extract: kept ways (whitelisted tags) and only the nodes they use. */
   function toCompact(json, meta) {
      const includeService = !!meta.includeService;
      const coords = new Map();
      const candidates = [];
      for (const el of json.elements || []) {
         if (el.type === "node") coords.set(el.id, el);
         else if (el.type === "way" && el.tags && Array.isArray(el.nodes)) candidates.push(el);
      }
      const used = new Set();
      const ways = [];
      for (const way of candidates) {
         const kind = wayKind(way.tags, includeService);
         if (!kind) continue;
         const ids = way.nodes.filter((id) => coords.has(id));
         if (isLinear(kind) ? ids.length < 2 : !isClosed(ids)) continue;
         const tags = {};
         for (const key of KEEP_TAGS) if (way.tags[key] !== undefined) tags[key] = way.tags[key];
         ways.push({ id: way.id, tags, nodes: ids });
         for (const id of ids) used.add(id);
      }
      const nodes = [];
      for (const [id, n] of coords) if (used.has(id)) nodes.push(id, round7(n.lat), round7(n.lon));
      return {
         v: 1,
         id: meta.id,
         name: meta.name,
         center: { lat: parseFloat(meta.lat), lon: parseFloat(meta.lon) },
         radiusM: parseFloat(meta.radiusM),
         includeService,
         fetchedAt: new Date().toISOString(),
         nodes,
         ways,
      };
   }

   /** Mercator y of a latitude, in degree-equivalents: ln(tan(π/4 + φ/2)) · 180/π. */
   const mercY = (lat) => (Math.asinh(Math.tan((lat * Math.PI) / 180)) * 180) / Math.PI;
   /** Inverse of mercY. */
   const mercLat = (m) => (Math.atan(Math.sinh((m * Math.PI) / 180)) * 180) / Math.PI;

   function distToSegmentSq(p, a, b) {
      const dx = b.x - a.x, dy = b.y - a.y;
      const len2 = dx * dx + dy * dy;
      const t = len2 ? clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / len2, 0, 1) : 0;
      const ex = a.x + t * dx - p.x, ey = a.y + t * dy - p.y;
      return ex * ex + ey * ey;
   }

   function segDistPx(p1, p2) {
      if (!p1 || !p2) return Infinity;
      const dx = p2.x - p1.x, dy = p2.y - p1.y;
      const len2 = dx * dx + dy * dy;
      const t = len2 ? Math.max(0, Math.min(1, -(p1.x * dx + p1.y * dy) / len2)) : 0;
      return Math.hypot(p1.x + t * dx, p1.y + t * dy);
   }

   /** Douglas-Peucker over a polyline of node ids; both ends are always kept. */
   function simplify(ids, pos, tol) {
      if (ids.length < 3) return ids;
      const keep = new Uint8Array(ids.length);
      keep[0] = keep[ids.length - 1] = 1;
      const stack = [0, ids.length - 1];
      while (stack.length) {
         const j = stack.pop(), i = stack.pop();
         const a = pos.get(ids[i]), b = pos.get(ids[j]);
         let worst = tol * tol, at = -1;
         for (let k = i + 1; k < j; k++) {
            const d = distToSegmentSq(pos.get(ids[k]), a, b);
            if (d > worst) {
               worst = d;
               at = k;
            }
         }
         if (at >= 0) {
            keep[at] = 1;
            stack.push(i, at, at, j);
         }
      }
      return ids.filter((_, k) => keep[k]);
   }

   /** Split a polyline into runs of segments passing within clipRadiusPx. */
   function nearRuns(ids, pos, clipRadiusPx) {
      const runs = [];
      let run = null;
      for (let k = 1; k < ids.length; k++) {
         const p1 = pos.get(ids[k - 1]), p2 = pos.get(ids[k]);
         if (p1 && p2 && segDistPx(p1, p2) <= clipRadiusPx) {
            if (run) run.push(ids[k]);
            else runs.push((run = [ids[k - 1], ids[k]]));
         } else {
            run = null;
         }
      }
      return runs;
   }

   /**
    * Road ways -> {points, segments} of the largest connected component, or of
    * the one nearest `anchor` ({x, y}) when given.
    * Ways are clipped to the clip circle (one node past the rim is kept).
    * Nodes closer than MERGE_M are fused before simplification so near-miss OSM joins connect.
    * Junctions survive Douglas-Peucker simplification.
    */
   function roadGraph(roadWays, pos, ppm, clipRadiusPx, anchor) {
      const initialRefs = new Map();
      const nodeLevels = new Map(); // OSM node -> levels of the roads through it
      let lines = [];
      for (const { way, cls } of roadWays) {
         const t = way.tags;
         const { oneWay, reverse } = oneWayOf(t, cls.base);
         const ids = way.nodes.filter((id) => pos.has(id));
         if (reverse) ids.reverse();
         const attrs = {
            highway: cls.base, link: cls.link, name: t["name:en"] || t.name || "", wayId: way.id, oneWay,
            widthM: ROAD_CLASSES[cls.base].widthM,
            speedLimitKmh: parseMaxSpeed(t.maxspeed) || ROAD_CLASSES[cls.base].speedKmh,
            speedTagged: parseMaxSpeed(t.maxspeed) !== null,
            ref: t.ref || "",
            level: roadLevel(t),
         };
         for (const run of nearRuns(ids, pos, clipRadiusPx)) {
            lines.push({ ids: run, attrs });
            for (const id of run) {
               initialRefs.set(id, (initialRefs.get(id) || 0) + 1);
               if (!nodeLevels.has(id)) nodeLevels.set(id, new Set());
               nodeLevels.get(id).add(attrs.level);
            }
         }
      }

      // Merge clusters: most-shared node first, each takes the free nodes within
      // MERGE_M of itself, so no merged node moves more than MERGE_M (no chaining).
      const osmId = [];
      const index = new Map();
      for (const { ids } of lines) {
         for (const id of ids) if (!index.has(id)) index.set(id, osmId.push(id) - 1);
      }
      const tol = MERGE_M * ppm;
      const grid = new SpatialGrid(64 * ppm);
      osmId.forEach((id, i) => {
         const p = pos.get(id);
         grid.insert(i, p.x, p.y, p.x, p.y);
      });
      const parent = new Int32Array(osmId.length).fill(-1);
      const byShare = osmId.map((_, i) => i).sort((a, b) => (initialRefs.get(osmId[b]) || 0) - (initialRefs.get(osmId[a]) || 0));
      for (const i of byShare) {
         if (parent[i] >= 0) continue;
         parent[i] = i;
         const p = pos.get(osmId[i]);
         const levels = nodeLevels.get(osmId[i]);
         for (const j of grid.queryRadius(p, tol)) {
            // A bridge never fuses with the road it crosses.
            if (parent[j] < 0 && calcDistSq(p, pos.get(osmId[j])) < tol * tol && [...nodeLevels.get(osmId[j])].some((l) => levels.has(l))) parent[j] = i;
         }
      }
      const find = (i) => {
         while (parent[i] !== i) i = parent[i] = parent[parent[i]];
         return i;
      };

      for (const line of lines) {
         const remapped = [];
         for (const id of line.ids) {
            const mId = osmId[find(index.get(id))];
            if (!remapped.length || remapped[remapped.length - 1] !== mId) {
               remapped.push(mId);
            }
         }
         line.ids = remapped;
      }
      lines = lines.filter((l) => l.ids.length >= 2);

      const refs = new Map();
      for (const { ids } of lines) {
         for (const id of ids) refs.set(id, (refs.get(id) || 0) + 1);
      }

      const pieces = [];
      for (const { ids, attrs } of lines) {
         let start = 0;
         for (let k = 1; k < ids.length; k++) {
            if (k === ids.length - 1 || refs.get(ids[k]) > 1) {
               pieces.push({ ids: simplify(ids.slice(start, k + 1), pos, SIMPLIFY_M * ppm), attrs });
               start = k;
            }
         }
      }

      const points = new Map();
      const pointOf = (id) => {
         let p = points.get(id);
         if (!p) {
            const q = pos.get(id);
            p = new GeoPoint(q.x, q.y);
            p.id = id;
            points.set(id, p);
         }
         return p;
      };
      const edges = new Map();
      const segments = [];
      for (const { ids, attrs } of pieces) {
         for (let k = 1; k < ids.length; k++) {
            const a = ids[k - 1], b = ids[k];
            if (a === b) continue;
            const key = a < b ? `${a}:${b}` : `${b}:${a}`;
            const prev = edges.get(key);
            if (prev) {
               if (prev.oneWay && !(attrs.oneWay && prev.p1 === points.get(a))) prev.oneWay = false;
               continue;
            }
            const seg = Object.assign(new LineSegment(pointOf(a), pointOf(b)), attrs);
            edges.set(key, seg);
            segments.push(seg);
         }
      }

      const repaired = repairNearMisses(segments, points, ppm, clipRadiusPx);

      // Largest connected component, or the anchor's (so a map grown with pieces that don't join keeps the roads the cars are on)
      const adj = new Map();
      for (const p of points.values()) adj.set(p, []);
      for (const seg of segments) {
         adj.get(seg.p1).push(seg.p2);
         adj.get(seg.p2).push(seg.p1);
      }
      let near = null;
      if (anchor) {
         let bestD = Infinity;
         for (const p of points.values()) {
            const d = (p.x - anchor.x) ** 2 + (p.y - anchor.y) ** 2;
            if (d < bestD) {
               bestD = d;
               near = p;
            }
         }
      }
      const visited = new Set();
      let bestComp = [];
      for (const startPoint of near ? [near] : points.values()) {
         if (visited.has(startPoint)) continue;
         const comp = [];
         const q = [startPoint];
         visited.add(startPoint);
         while (q.length) {
            const curr = q.pop();
            comp.push(curr);
            for (const neighbor of adj.get(curr)) {
               if (!visited.has(neighbor)) {
                  visited.add(neighbor);
                  q.push(neighbor);
               }
            }
         }
         if (comp.length > bestComp.length) bestComp = comp;
      }
      const keptSet = new Set(bestComp);
      return {
         points: bestComp,
         segments: segments.filter((s) => keptSet.has(s.p1) && keptSet.has(s.p2)),
         repaired,
      };
   }

   /**
    * Join near-miss junctions (Milestone 1 preprocessing): a road that dead-ends
    * within SNAP_M of another road it does not touch is connected to it, either
    * at that road's nearer node or by splitting it at the closest point. OSM
    * often has such unjoined T and Y junctions; left alone, the two surfaces
    * overlap on the ground but the route graph treats them as unconnected.
    * Ends cut off at the rim of the loaded area are left alone.
    * @returns {number} junctions repaired
    */
   function repairNearMisses(segments, points, ppm, clipRadiusPx) {
      const degree = new Map();
      const incident = new Map();
      for (const seg of segments) {
         for (const p of [seg.p1, seg.p2]) {
            degree.set(p, (degree.get(p) || 0) + 1);
            incident.set(p, seg);
         }
      }
      const grid = SpatialGrid.fromSegments(segments, 64 * ppm);
      const snapPx = SNAP_M * ppm;
      const nodeSnapPx = 2 * ppm;
      let repaired = 0;
      for (const [p, d] of degree) {
         if (d !== 1 || Math.hypot(p.x, p.y) > clipRadiusPx * 0.97) continue;
         const own = incident.get(p);
         const touchesOwn = (q) => q === own.p1 || q === own.p2;
         let best = null;
         let bestD = snapPx;
         for (const s of grid.queryRadius(p, snapPx)) {
            if (s === own || touchesOwn(s.p1) || touchesOwn(s.p2) || (s.level || 0) !== (own.level || 0)) continue;
            const dx = s.p2.x - s.p1.x, dy = s.p2.y - s.p1.y;
            const lenSq = dx * dx + dy * dy;
            const t = lenSq > 0 ? clamp(((p.x - s.p1.x) * dx + (p.y - s.p1.y) * dy) / lenSq, 0, 1) : 0;
            const x = s.p1.x + t * dx, y = s.p1.y + t * dy;
            const dist = Math.hypot(p.x - x, p.y - y);
            if (dist < bestD) {
               bestD = dist;
               best = { s, t, x, y, len: Math.sqrt(lenSq) };
            }
         }
         if (!best) continue;

         let q;
         if (best.t * best.len < nodeSnapPx) q = best.s.p1;
         else if ((1 - best.t) * best.len < nodeSnapPx) q = best.s.p2;
         else {
            // Split the target road at the closest point.
            q = new GeoPoint(best.x, best.y);
            q.id = `join-${p.id}`;
            points.set(q.id, q);
            const tail = Object.assign(new LineSegment(q, best.s.p2), best.s);
            tail.p1 = q;
            tail.p2 = best.s.p2;
            best.s.p2 = q;
            segments.push(tail);
            grid.insertSegment(tail);
         }
         const link = Object.assign(new LineSegment(p, q), own, { oneWay: false });
         link.p1 = p;
         link.p2 = q;
         segments.push(link);
         grid.insertSegment(link);
         degree.set(p, 2);
         repaired++;
      }
      return repaired;
   }

   /** Closed ring of node ids -> GeoPolygon (closing node dropped), null if degenerate. */
   function polygonOf(ids, pos) {
      const ring = ids.slice(0, -1).filter((id) => pos.has(id));
      if (new Set(ring).size < 3) return null;
      return new GeoPolygon(ring.map((id) => pos.get(id)));
   }

   /** One upright label per named way, on its longest segment. */
   function makeLabels(segments) {
      const longest = new Map();
      for (const s of segments) {
         const text = [s.ref, s.name].filter(Boolean).join(" ");
         if (!text) continue;
         const key = `${text}\n${s.wayId}`;
         const len = s.length();
         const prev = longest.get(key);
         if (!prev || len > prev.len) longest.set(key, { s, len, text });
      }
      // Most important roads first: the renderer places labels in this order and skips clashes.
      return [...longest.values()].map(({ s, len, text }) => {
         let angle = Math.atan2(s.p2.y - s.p1.y, s.p2.x - s.p1.x);
         if (angle > Math.PI / 2) angle -= Math.PI;
         else if (angle <= -Math.PI / 2) angle += Math.PI;
         return { text, x: (s.p1.x + s.p2.x) / 2, y: (s.p1.y + s.p2.y) / 2, angle, len, rank: ROAD_CLASSES[s.highway].rank };
      }).sort((a, b) => a.rank - b.rank || b.len - a.len);
   }

   /**
    * Compact extract -> MapData.
    * @param opts.anchor {{lat: number, lon: number}=} keep the road network reaching this point instead of the largest
    */
   function buildMapData(compact, { pixelsPerMeter = 10, includeService = false, anchor = null } = {}) {
      const ppm = pixelsPerMeter;
      const lat0 = parseFloat(compact.center.lat), lon0 = parseFloat(compact.center.lon);
      const radiusM = parseFloat(compact.radiusM);
      // Local Web Mercator: linear in Mercator on each axis, so slippy-map tiles line up with a
      // plain scale + offset. The Mercator sphere's degree is 111.32 km, but a real degree of
      // latitude is ~110.57 km, so y gets its own scale: 1 px = 1/ppm ground metre at the centre.
      const k = Math.cos((lat0 * Math.PI) / 180) * M_PER_DEG_LON * ppm;
      const ky = (k * M_PER_DEG_LAT) / M_PER_DEG_LON;
      const my0 = mercY(lat0);
      const project = (lat, lon) => ({ x: (lon - lon0) * k, y: -(mercY(lat) - my0) * ky });
      const unproject = (x, y) => ({ lat: mercLat(my0 - y / ky), lon: lon0 + x / k });

      // Shared vertices for buildings, areas and rails; road nodes get their own points.
      const pos = new Map();
      const n = compact.nodes;
      for (let i = 0; i + 2 < n.length; i += 3) {
         const p = project(n[i + 1], n[i + 2]);
         pos.set(n[i], new GeoPoint(p.x, p.y));
      }

      const roadWays = [], buildingWays = [], areaWays = [], railWays = [];
      for (const way of compact.ways) {
         const kind = wayKind(way.tags, includeService);
         if (kind === "road") roadWays.push({ way, cls: roadClass(way.tags.highway, includeService) });
         else if (kind === "rail") railWays.push(way);
         else if (kind && isClosed(way.nodes)) (kind === "building" ? buildingWays : areaWays).push({ way, kind });
      }

      // Overpass `around` returns whole ways, which can run kilometres past the
      // requested radius; keep only segments passing within the clip circle.
      const clipRadiusPx = radiusM * CLIP_FACTOR * ppm;
      const { points, segments, repaired } = roadGraph(roadWays, pos, ppm, clipRadiusPx, anchor && project(anchor.lat, anchor.lon));
      if (segments.length < MIN_SEGMENTS) {
         throw new Error("This area has too few roads to drive on — try a larger radius or another place.");
      }

      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const p of points) {
         if (p.x < minX) minX = p.x;
         if (p.x > maxX) maxX = p.x;
         if (p.y < minY) minY = p.y;
         if (p.y > maxY) maxY = p.y;
      }
      const margin = BUILDING_MARGIN_M * ppm;
      const buildings = [];
      for (const { way } of buildingWays) {
         const poly = polygonOf(way.nodes, pos);
         if (!poly) continue;
         let cx = 0, cy = 0;
         for (const p of poly.points) {
            cx += p.x;
            cy += p.y;
         }
         cx /= poly.points.length;
         cy /= poly.points.length;
         if (cx < minX - margin || cx > maxX + margin || cy < minY - margin || cy > maxY + margin) continue;
         const levels = parseFloat(way.tags["building:levels"]);
         buildings.push({ poly, levels: levels >= 0 ? levels : null });
      }

      const areas = [];
      for (const { way, kind } of areaWays) {
         const poly = polygonOf(way.nodes, pos);
         if (poly) areas.push({ kind, poly });
      }

      const rails = [];
      for (const way of railWays) {
         const pts = way.nodes.filter((id) => pos.has(id)).map((id) => pos.get(id));
         for (let k = 1; k < pts.length; k++) {
            if (segDistPx(pts[k - 1], pts[k]) <= clipRadiusPx) rails.push(new LineSegment(pts[k - 1], pts[k]));
         }
      }

      let lengthPx = 0, oneWays = 0;
      const byClass = {};
      for (const s of segments) {
         lengthPx += s.length();
         if (s.oneWay) oneWays++;
         byClass[s.highway] = (byClass[s.highway] || 0) + 1;
      }

      return {
         meta: {
            id: compact.id,
            name: compact.name,
            center: { lat: lat0, lon: lon0 },
            radiusM: radiusM,
            pixelsPerMeter: ppm,
            projection: { lat0, lon0, k, ky },
            source: compact.source || "live",
            fetchedAt: compact.fetchedAt,
            stats: {
               nodes: points.length,
               segments: segments.length,
               roadKm: Math.round(lengthPx / ppm / 100) / 10,
               buildings: buildings.length,
               oneWays,
               byClass,
               repairedJunctions: repaired,
            },
         },
         graph: new NodeGraph(points, segments),
         buildings,
         areas,
         rails,
         labels: makeLabels(segments),
         project,
         unproject,
      };
   }

   /** Nominatim place search limited to Sri Lanka; at most one request per SEARCH_GAP_MS. */
   async function search(query, { signal, worldwide = false } = {}) {
      const q = String(query ?? "").trim();
      if (q.length < 2) return [];
      // The slot is booked only when the request goes out, so cancelled searches never delay later ones.
      for (;;) {
         if (signal?.aborted) throw signal.reason;
         const wait = nextSearchAt - Date.now();
         if (wait <= 0) break;
         await new Promise((resolve) => setTimeout(resolve, wait));
      }
      nextSearchAt = Date.now() + SEARCH_GAP_MS;
      const scope = worldwide ? "" : "&countrycodes=lk";
      const url = `${NOMINATIM}?format=jsonv2&addressdetails=1${scope}&accept-language=en&limit=8&q=${encodeURIComponent(q)}`;
      let rows;
      try {
         const res = await fetch(url, { signal });
         if (!res.ok) throw new Error(`HTTP ${res.status}`);
         rows = await res.json();
      } catch (err) {
         if (signal?.aborted) throw err;
         throw new Error(`Place search failed (${err.message}). Check your connection or try again in a moment.`);
      }
      return (Array.isArray(rows) ? rows : [])
         .map((r) => ({
            id: `${r.osm_type}/${r.osm_id}`,
            name: r.name || String(r.display_name || "").split(",")[0],
            displayName: r.display_name || "",
            lat: Number(r.lat),
            lon: Number(r.lon),
            kind: r.type || r.category || "place",
            countryCode: (r.address && r.address.country_code) || (worldwide ? "" : "lk"),
         }))
         .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon));
   }

   /** Download an area from the first Overpass endpoint that answers with valid JSON. */
   /** @param tryMs {number=} time each server gets before the next one is tried */
   async function fetchCompact(place, { signal, onStatus, query, tryMs = FETCH_TIMEOUT_MS } = {}) {
      const body = `data=${encodeURIComponent(query || buildQuery(place))}`;
      // Opened as a file the page has no origin, and overpass-api.de turns such requests away: try the mirrors first.
      // The server that answered last goes first, since the public mirrors are often busy.
      const fromFile = typeof location !== "undefined" && location.protocol === "file:";
      const order = fromFile ? api.OVERPASS_ENDPOINTS.slice(1).concat(api.OVERPASS_ENDPOINTS[0]) : api.OVERPASS_ENDPOINTS;
      const endpoints = lastGood && order.includes(lastGood) ? [lastGood, ...order.filter((u) => u !== lastGood)] : order;
      for (const url of endpoints) {
         if (signal?.aborted) throw signal.reason;
         onStatus?.(`Contacting ${url.split("/")[2]}…`);
         const ctrl = new AbortController();
         const forward = () => ctrl.abort(signal.reason);
         signal?.addEventListener("abort", forward);
         const timer = setTimeout(() => ctrl.abort(), tryMs);
         try {
            const res = await fetch(url, {
               method: "POST",
               body,
               headers: { "Content-Type": "application/x-www-form-urlencoded" },
               signal: ctrl.signal,
            });
            if (!res.ok) continue; // 429 rate limit, 5xx overload: try the next mirror
            onStatus?.("Downloading map data…");
            const json = await res.json();
            if (!Array.isArray(json?.elements) || /error/i.test(json.remark || "")) continue;
            onStatus?.(`Parsing ${json.elements.length.toLocaleString("en-US")} elements…`);
            lastGood = url;
            return toCompact(json, place);
         } catch (err) {
            if (signal?.aborted) throw err;
         } finally {
            clearTimeout(timer);
            signal?.removeEventListener("abort", forward);
         }
      }
      throw new Error("Couldn't reach OpenStreetMap (Overpass). Check your connection or try again in a minute.");
   }

   function cacheKey({ lat, lon, radiusM, includeService }) {
      return `${(+lat).toFixed(5)},${(+lon).toFixed(5)},${Math.round(radiusM)}${includeService ? ",svc" : ""}`;
   }

   function readIndex() {
      const index = JSON.parse(localStorage.getItem(CACHE_INDEX) || "[]");
      return Array.isArray(index) ? index : [];
   }

   /** Parsed v1 extract, or null when the text is corrupt or another format. */
   function parseCompact(raw) {
      try {
         const c = JSON.parse(raw);
         return c && c.v === 1 && c.center && typeof c.center.lat === "number" && typeof c.center.lon === "number" && typeof c.radiusM === "number" && c.radiusM > 0 && Array.isArray(c.nodes) && Array.isArray(c.ways) &&
            c.ways.every((w) => w && w.tags && typeof w.tags === "object" && Array.isArray(w.nodes)) ? c : null;
      } catch {
         return null;
      }
   }

   function cacheGet(key) {
      try {
         const raw = localStorage.getItem(CACHE_PREFIX + key);
         if (raw === null) return null;
         const compact = parseCompact(raw);
         if (!compact) {
            localStorage.removeItem(CACHE_PREFIX + key);
            return null;
         }
         const index = readIndex();
         const at = index.indexOf(key);
         if (at >= 0) {
            index.push(...index.splice(at, 1));
            localStorage.setItem(CACHE_INDEX, JSON.stringify(index));
         }
         return compact;
      } catch {
         return null;
      }
   }

   /** Store an extract, keeping the CACHE_MAX most recently used (oldest evicted first). */
   function cachePut(key, compact) {
      try {
         const raw = JSON.stringify(compact);
         const index = readIndex().filter((k) => k !== key);
         while (index.length >= CACHE_MAX) localStorage.removeItem(CACHE_PREFIX + index.shift());
         let stored = false;
         try {
            localStorage.setItem(CACHE_PREFIX + key, raw);
            stored = true;
         } catch {
            // Quota exceeded: evict oldest extracts and retry
            while (index.length > 0) {
               localStorage.removeItem(CACHE_PREFIX + index.shift());
               try {
                  localStorage.setItem(CACHE_PREFIX + key, raw);
                  stored = true;
                  break;
               } catch {
                  // continue evicting
               }
            }
         }
         if (!stored) {
            localStorage.setItem(CACHE_INDEX, JSON.stringify(index));
            return;
         }
         index.push(key);
         try {
            localStorage.setItem(CACHE_INDEX, JSON.stringify(index));
         } catch (e) {
            localStorage.removeItem(CACHE_PREFIX + key);
            throw e;
         }
      } catch {
         // Storage unavailable or still full: caching is best-effort.
      }
   }

   /** Resolve a preset's offline extract, injecting its bundle <script> on first use (concurrent calls share one load). */
   function loadBundle(preset) {
      const loaded = () => (window.OSM_BUNDLES && window.OSM_BUNDLES[preset.id]) || null;
      if (loaded() || !preset.bundle) return Promise.resolve(loaded());
      if (!bundleLoads.has(preset.id)) {
         bundleLoads.set(preset.id, new Promise((resolve, reject) => {
            const script = document.createElement("script");
            script.src = preset.bundle;
            script.onload = () => resolve(loaded());
            script.onerror = () => {
               script.remove();
               bundleLoads.delete(preset.id); // allow a retry
               reject(new Error(`Couldn't load the offline map for ${preset.name}.`));
            };
            document.head.appendChild(script);
         }));
      }
      return bundleLoads.get(preset.id);
   }

   /**
    * Union of an extract and map pieces (the first one's centre is kept, so
    * every coordinate already in the world stays where it is). The radius
    * grows to reach every piece.
    * @param a {object} first extract
    * @param pieces {object[]} extracts to add (map squares)
    */
   function mergeCompact(a, pieces) {
      const nodes = a.nodes.slice();
      const ways = a.ways.slice();
      const seen = new Set();
      for (let i = 0; i < a.nodes.length; i += 3) seen.add(a.nodes[i]);
      const wayIds = new Set(a.ways.map((w) => w.id));
      let radiusM = a.radiusM;
      for (const b of pieces) {
         for (let i = 0; i < b.nodes.length; i += 3) {
            if (seen.has(b.nodes[i])) continue;
            seen.add(b.nodes[i]);
            nodes.push(b.nodes[i], b.nodes[i + 1], b.nodes[i + 2]);
         }
         for (const w of b.ways) {
            if (wayIds.has(w.id)) continue;
            wayIds.add(w.id);
            ways.push(w);
         }
         radiusM = Math.max(radiusM, distanceM(a.center, b.center) + b.radiusM);
      }
      return { ...a, nodes, ways, radiusM };
   }

   // ---- map tiles -----------------------------------------------------------
   //
   // Beyond the first area the map is loaded in fixed squares of TILE_DEG
   // degrees (about 2.8 km in Sri Lanka), like a web map, at two levels:
   // "main" (motorway to secondary roads and their links, for trips) and
   // "full" (every drivable road, building and land use, where people look or
   // drive). Every piece is cached in IndexedDB (far more room than
   // localStorage), so it loads instantly the second time.

   const TILE_DEG = 0.025;
   const TILE_BATCH = { main: 24, full: 4 }; // squares per Overpass request
   const MAIN_ROADS = ["motorway", "trunk", "primary", "secondary"];
   const MEM_PIECES = 64; // pieces kept parsed in memory, most recently used
   const memPieces = new Map();
   let pieceDb = null;

   function memPut(key, compact) {
      memPieces.delete(key);
      memPieces.set(key, compact);
      if (memPieces.size > MEM_PIECES) memPieces.delete(memPieces.keys().next().value);
   }

   function openPieceDb() {
      if (!pieceDb) {
         pieceDb = new Promise((resolve) => {
            try {
               const req = indexedDB.open("nnac-map-pieces", 1);
               req.onupgradeneeded = () => req.result.createObjectStore("pieces");
               req.onsuccess = () => resolve(req.result);
               req.onerror = () => resolve(null);
            } catch {
               resolve(null); // no IndexedDB (Node, some private windows): memory only
            }
         });
      }
      return pieceDb;
   }

   /** A cached map piece (tile or circle extract), or null. */
   async function pieceGet(key) {
      if (memPieces.has(key)) {
         const c = memPieces.get(key);
         memPut(key, c);
         return c;
      }
      const db = await openPieceDb();
      if (!db) return null;
      return new Promise((resolve) => {
         try {
            const req = db.transaction("pieces").objectStore("pieces").get(key);
            req.onsuccess = () => {
               const c = typeof req.result === "string" ? parseCompact(req.result) : null;
               if (c) memPut(key, c);
               resolve(c);
            };
            req.onerror = () => resolve(null);
         } catch {
            resolve(null);
         }
      });
   }

   async function piecePut(key, compact) {
      memPut(key, compact);
      const db = await openPieceDb();
      if (!db) return;
      try {
         db.transaction("pieces", "readwrite").objectStore("pieces").put(JSON.stringify(compact), key);
      } catch {
         // Storage full or unavailable: the memory copy still serves this session.
      }
   }

   /**
    * Kilometres of drivable road in an extract. Ways are whole, so squares
    * sharing a way both count it: an upper bound, for budgets.
    */
   function roadKm(compact, includeService = false) {
      const n = compact.nodes, at = new Map();
      for (let i = 0; i + 2 < n.length; i += 3) at.set(n[i], i);
      let m = 0;
      for (const w of compact.ways) {
         if (!roadClass(w.tags.highway, includeService)) continue;
         for (let k = 1; k < w.nodes.length; k++) {
            const a = at.get(w.nodes[k - 1]), b = at.get(w.nodes[k]);
            if (a !== undefined && b !== undefined) m += distanceM({ lat: n[a + 1], lon: n[a + 2] }, { lat: n[b + 1], lon: n[b + 2] });
         }
      }
      return m / 1000;
   }

   /** Metres between two {lat, lon} points (equirectangular; fine at these distances). */
   function distanceM(a, b) {
      const kx = Math.cos((((+a.lat + +b.lat) / 2) * Math.PI) / 180) * M_PER_DEG_LON;
      return Math.hypot((b.lon - a.lon) * kx, (b.lat - a.lat) * M_PER_DEG_LAT);
   }

   function tileOf(lat, lon) {
      return { ix: Math.floor(lon / TILE_DEG), iy: Math.floor(lat / TILE_DEG) };
   }

   /** @param level {"main"|"full"} */
   function tileKey(t, level = "main") {
      return `${level}:${t.ix}:${t.iy}`;
   }

   function tileBox(t) {
      return { s: t.iy * TILE_DEG, w: t.ix * TILE_DEG, n: (t.iy + 1) * TILE_DEG, e: (t.ix + 1) * TILE_DEG };
   }

   /** Squares whose centre lies within bufferM (plus half a square) of the straight line a → b. */
   function tilesAlong(a, b, bufferM) {
      const kx = Math.cos((a.lat * Math.PI) / 180) * M_PER_DEG_LON, ky = M_PER_DEG_LAT;
      const xy = (lat, lon) => ({ x: (lon - a.lon) * kx, y: (lat - a.lat) * ky });
      const pa = xy(a.lat, a.lon), pb = xy(b.lat, b.lon);
      const reach = bufferM + (Math.SQRT2 / 2) * TILE_DEG * ky;
      const padLat = reach / ky, padLon = reach / kx;
      const t0 = tileOf(Math.min(a.lat, b.lat) - padLat, Math.min(a.lon, b.lon) - padLon);
      const t1 = tileOf(Math.max(a.lat, b.lat) + padLat, Math.max(a.lon, b.lon) + padLon);
      const out = [];
      for (let ix = t0.ix; ix <= t1.ix; ix++) {
         for (let iy = t0.iy; iy <= t1.iy; iy++) {
            const c = xy((iy + 0.5) * TILE_DEG, (ix + 0.5) * TILE_DEG);
            if (distToSegmentSq(c, pa, pb) <= reach * reach) out.push({ ix, iy });
         }
      }
      return out;
   }

   function tileQuery(boxes, level, includeService) {
      const roads = MAIN_ROADS.concat(MAIN_ROADS.map((c) => `${c}_link`)).join("|");
      const clauses = boxes.flatMap((b) => {
         const bbox = `(${b.s},${b.w},${b.n},${b.e})`;
         return level === "full" ? detailClauses(bbox, includeService) : [`way["highway"~"^(${roads})$"]${bbox};`];
      });
      return `[out:json][timeout:90];\n(\n  ${clauses.join("\n  ")}\n);\nout body;\n>;\nout skel qt;`;
   }

   /**
    * The part of an extract whose ways touch box (whole ways, so roads stay connected across squares).
    * @param coords {Map} node id -> index into compact.nodes
    */
   function clipToBox(compact, coords, box, meta) {
      const inside = (id) => {
         const i = coords.get(id);
         if (i === undefined) return false;
         const lat = compact.nodes[i + 1], lon = compact.nodes[i + 2];
         return lat >= box.s && lat <= box.n && lon >= box.w && lon <= box.e;
      };
      const ways = compact.ways.filter((w) => w.nodes.some(inside));
      const used = new Set();
      for (const w of ways) for (const id of w.nodes) used.add(id);
      const nodes = [];
      for (const id of used) {
         const i = coords.get(id);
         if (i !== undefined) nodes.push(id, compact.nodes[i + 1], compact.nodes[i + 2]);
      }
      return { ...compact, ...meta, nodes, ways };
   }

   /** fetchCompact, waiting and trying again (twice) when no server answers: the public servers limit requests per user. */
   async function fetchRetry(place, query, { signal, onStatus } = {}) {
      for (let attempt = 0; ; attempt++) {
         try {
            return await fetchCompact(place, { signal, query });
         } catch (err) {
            if (signal?.aborted || attempt >= 2) throw err;
            onStatus?.("OpenStreetMap is busy, retrying in a few seconds…");
            await new Promise((r) => {
               setTimeout(r, 8000 * (attempt + 1));
               signal?.addEventListener("abort", r, { once: true }); // the next attempt then stops at once
            });
         }
      }
   }

   /**
    * Extracts for the given squares at one level, from the cache where
    * possible; the rest is downloaded TILE_BATCH squares per request and cached.
    * @param opts.level {"main"|"full"} main roads only, or everything a full area has
    * @param opts.includeService {boolean} full level: service roads too
    * @returns {Promise<Array<{key: string, tile: {ix: number, iy: number}, compact: object}>>}
    */
   async function fetchTiles(tiles, { level = "main", includeService = false, signal, onStatus } = {}) {
      const name = level === "full" ? "Streets" : "Main roads";
      const store = (t) => tileKey(t, level) + (level === "full" && includeService ? ":svc" : "");
      const out = [];
      const missing = [];
      for (const t of tiles) {
         const c = await pieceGet(store(t));
         if (c) out.push({ key: tileKey(t, level), tile: t, compact: c });
         else missing.push(t);
      }
      const batchSize = TILE_BATCH[level];
      for (let i = 0; i < missing.length; i += batchSize) {
         const batch = missing.slice(i, i + batchSize);
         onStatus?.(`Downloading ${name.toLowerCase()}: ${i + batch.length} of ${missing.length} map squares…`);
         const boxes = batch.map(tileBox);
         const mid = boxes[0];
         const place = { id: "tiles", name, lat: (mid.s + mid.n) / 2, lon: (mid.w + mid.e) / 2, radiusM: 1, includeService };
         const all = await fetchRetry(place, tileQuery(boxes, level, includeService), { signal, onStatus });
         const coords = new Map();
         for (let j = 0; j + 2 < all.nodes.length; j += 3) coords.set(all.nodes[j], j);
         for (let k = 0; k < batch.length; k++) {
            const box = boxes[k];
            const center = { lat: (box.s + box.n) / 2, lon: (box.w + box.e) / 2 };
            const piece = clipToBox(all, coords, box, { id: tileKey(batch[k], level), name, center, radiusM: distanceM(center, { lat: box.n, lon: box.e }) });
            await piecePut(store(batch[k]), piece);
            out.push({ key: tileKey(batch[k], level), tile: batch[k], compact: piece });
         }
      }
      return out;
   }

   // ---- expressway skeleton ---------------------------------------------------
   //
   // Directions load main roads only near the straight line of each leg, so an
   // expressway a few kilometres to the side never loaded. Before a trip loads,
   // one light request gets just the motorway and trunk ways (and their links)
   // over the whole trip, for planExpressway to judge a detour over them.

   const SKELETON_ROADS = ["motorway", "motorway_link", "trunk", "trunk_link"];

   /**
    * Motorway, trunk and link ways over the box around `points` ({lat, lon}),
    * marginM wider on every side and snapped out to whole map squares (the
    * cache key), from the cache or one Overpass request.
    * @returns {Promise<object>} compact extract
    */
   async function fetchSkeleton(points, { marginM = 5000, signal, onStatus } = {}) {
      const lats = points.map((p) => +p.lat), lons = points.map((p) => +p.lon);
      const midLat = (Math.min(...lats) + Math.max(...lats)) / 2;
      const padLat = marginM / M_PER_DEG_LAT, padLon = marginM / (Math.cos((midLat * Math.PI) / 180) * M_PER_DEG_LON);
      const t0 = tileOf(Math.min(...lats) - padLat, Math.min(...lons) - padLon), t1 = tileOf(Math.max(...lats) + padLat, Math.max(...lons) + padLon);
      const key = `skeleton:${t0.ix}:${t0.iy}:${t1.ix}:${t1.iy}`;
      const cached = await pieceGet(key);
      if (cached) return cached;
      // Sri Lanka's expressways ship with the app (tools/fetchExpressways.js): a trip inside the island
      // plans its expressway without a request, offline too. Elsewhere, or if the bundle fails, Overpass.
      const inLk = points.every((p) => +p.lat > LK_BOX.s && +p.lat < LK_BOX.n && +p.lon > LK_BOX.w && +p.lon < LK_BOX.e);
      if (inLk && typeof location !== "undefined") {
         const bundle = loadBundle({ id: "expressways-lk", name: "Sri Lanka expressways", bundle: "maps/bundled/expressways-lk.js" }).catch(() => null);
         const bundled = await Promise.race([bundle, new Promise((r) => setTimeout(() => r(null), 8000))]);
         if (bundled) return bundled;
      }
      const box = { s: t0.iy * TILE_DEG, w: t0.ix * TILE_DEG, n: (t1.iy + 1) * TILE_DEG, e: (t1.ix + 1) * TILE_DEG };
      const center = { lat: (box.s + box.n) / 2, lon: (box.w + box.e) / 2 };
      const place = { id: key, name: "Expressways", ...center, radiusM: distanceM(center, { lat: box.n, lon: box.e }) };
      const query = `[out:json][timeout:90];\nway["highway"~"^(${SKELETON_ROADS.join("|")})$"](${box.s},${box.w},${box.n},${box.e});\nout body;\n>;\nout skel qt;`;
      onStatus?.("Looking for expressways on the way…");
      // Optional, so each server gets a short try (about 24 s at worst over the three): a busy mirror
      // must not cost the trip its expressway when the next server would answer at once.
      const compact = await fetchCompact(place, { signal, query, tryMs: SKELETON_TRY_MS });
      await piecePut(key, compact);
      return compact;
   }

   /** ISO country codes that drive on the left (Sri Lanka, UK, India, Japan, …). */
   const LEFT_HAND_TRAFFIC = new Set(["lk", "in", "gb", "ie", "jp", "au", "nz", "za", "pk", "bd", "np", "bt", "mv", "my", "sg", "th", "id", "hk", "mo", "ke", "tz", "ug", "zm", "zw", "mw", "mz", "bw", "na", "sz", "ls", "mu", "sc", "cy", "mt", "jm", "tt", "bb", "bs", "gy", "sr", "fj", "pg", "ws", "to", "tl", "bn"]);

   const api = {
      LEFT_HAND_TRAFFIC,
      mergeCompact,
      TILE_DEG,
      tileOf,
      tileKey,
      tileBox,
      tilesAlong,
      fetchTiles,
      fetchSkeleton,
      roadKm,
      distanceM,
      oneWayOf,
      OVERPASS_ENDPOINTS: [
         "https://overpass-api.de/api/interpreter",
         "https://maps.mail.ru/osm/tools/overpass/api/interpreter", // VK Maps mirror; answers pages opened as a file
         "https://overpass.kumi.systems/api/interpreter",
      ],
      buildQuery,
      search,
      fetchCompact,
      toCompact,
      buildMapData,
      cacheKey,
      cacheGet,
      cachePut,
      loadBundle,
   };
   return api;
})();
