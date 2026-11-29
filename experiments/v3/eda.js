/**
 * eda.js — Exploratory data analysis for the Technical Checkpoint.
 *
 *   preprocessing  the bundled Kadawatha extract before and after the app's
 *                  own import, with every parameter read from the sources
 *   network        road-network statistics, Kadawatha against Colombo Fort
 *   poses          the 20 validation and 40 test poses, and how the road
 *                  around each one relates to test progress (v4_heldout.json)
 *   sensors        beam readings and actuator choices of the tuned FSM, the
 *                  autopilot and a random network on the validation poses
 *   dictionary     every input, action and metric, with units and ranges
 *
 * The simulator runs from the app sources (experiments/v3/harness.js) and is
 * only observed from outside, never edited. Seeded and dependency-free;
 * about half a minute on one core.
 *
 * Usage:  node experiments/v3/eda.js   (writes experiments/results_v3/v8_eda.json)
 */
const fs = require("fs");
const path = require("path");
const H = require("./harness");
const { ROOT, SIM_SOURCES } = require("../../tests/headless");
const { describe, quantile } = require("../harness/stats");

const RESULTS = path.join(__dirname, "..", "results_v3");
const OUT = path.join(RESULTS, "v8_eda.json");
const SEED = 2026; // context seed of every evaluation in run.js (CONFIG.masterSeed)
const RANDOM_NET_SEED = 11; // the first random network of V1 and V4
const PERM_SEED = 0x8eda;
const PERMUTATIONS = 10000;
const SAMPLE_EVERY = 3; // frames between sensor samples
const MILESTONE1_BORDERS = 33487; // Milestone 1: Project Definition Document, section 2
const ACTS = ["forward", "left", "right", "reverse"];

const read = (name) => JSON.parse(fs.readFileSync(path.join(RESULTS, name), "utf8"));
const sum = (a) => a.reduce((s, x) => s + x, 0);
const rnd = (x, d = 2) => (Number.isFinite(x) ? +x.toFixed(d) : null);
const int = (x) => Math.round(x).toLocaleString("en-US");
const toDeg = (rad) => (rad * 180) / Math.PI;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const lengthPx = (s) => Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y);

/** A value in an app source and where it is: { value, at: "path:line" }. */
function constant(rel, re) {
  const lines = fs.readFileSync(path.join(ROOT, rel), "utf8").split("\n");
  const i = lines.findIndex((l) => re.test(l));
  if (i < 0) throw new Error(`eda: ${re} no longer matches ${rel}; update the pattern`);
  const m = lines[i].match(re);
  const v = Number(m[1]);
  return { value: m[1] === undefined ? null : Number.isNaN(v) ? m[1] : v, at: `${rel}:${i + 1}` };
}

/** Counts of values in [edges[k], edges[k + 1]); the last bin is open. */
function histogram(values, edges) {
  const bins = edges.map((from, k) => ({ from, to: edges[k + 1] ?? null, n: 0 }));
  for (const v of values) {
    let k = edges.length - 1;
    while (k > 0 && v < edges[k]) k--;
    bins[k].n++;
  }
  for (const b of bins) b.share = rnd(b.n / Math.max(1, values.length), 4);
  return bins;
}

/** describe() plus the 5th and 95th percentiles, rounded. */
function summary(values, d = 2) {
  const s = values.filter(Number.isFinite).sort((a, b) => a - b);
  const out = {};
  for (const [k, v] of Object.entries(describe(s))) out[k] = k === "n" ? v : rnd(v, d);
  if (s.length) Object.assign(out, { p05: rnd(quantile(s, 0.05), d), p95: rnd(quantile(s, 0.95), d) });
  return out;
}

/** Segments and kilometres per key(segment), keys in descending km. */
function tally(segments, ppm, key) {
  const out = {};
  for (const s of segments) {
    const t = (out[key(s)] ||= { segments: 0, km: 0 });
    t.segments++;
    t.km += lengthPx(s) / ppm / 1000;
  }
  for (const t of Object.values(out)) t.km = rnd(t.km, 3);
  return Object.fromEntries(Object.entries(out).sort((a, b) => b[1].km - a[1].km));
}

/** point -> [{ q, seg, m }]: the neighbours of every endpoint, m = segment length in metres. */
function adjacency(segments, ppm) {
  const adj = new Map();
  const add = (p, e) => (adj.get(p) || adj.set(p, []).get(p)).push(e);
  for (const seg of segments) {
    const m = lengthPx(seg) / ppm;
    add(seg.p1, { q: seg.p2, seg, m });
    add(seg.p2, { q: seg.p1, seg, m });
  }
  return adj;
}

/** Connected components of an adjacency, as arrays of points. */
function components(adj) {
  const seen = new Set();
  const out = [];
  for (const p of adj.keys()) {
    if (seen.has(p)) continue;
    seen.add(p);
    const nodes = [p];
    for (let i = 0; i < nodes.length; i++) {
      for (const { q } of adj.get(nodes[i])) {
        if (seen.has(q)) continue;
        seen.add(q);
        nodes.push(q);
      }
    }
    out.push(nodes);
  }
  return out;
}

/** Area of the convex hull of the points (monotone chain), in px². */
function hullArea(points) {
  const P = points.map((p) => [p.x, p.y]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (pts) => {
    const h = [];
    for (const p of pts) {
      while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], p) <= 0) h.pop();
      h.push(p);
    }
    h.pop();
    return h;
  };
  const hull = [...half(P), ...half(P.slice().reverse())];
  let a = 0;
  hull.forEach(([x1, y1], i) => {
    const [x2, y2] = hull[(i + 1) % hull.length];
    a += x1 * y2 - x2 * y1;
  });
  return Math.abs(a) / 2;
}

/** Pearson correlation; null when either variable is constant. */
function pearson(x, y) {
  const n = x.length;
  const mx = sum(x) / n, my = sum(y) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i] - mx, dy = y[i] - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null;
}

/** Mid-ranks (ties share their mean rank). */
function ranks(v) {
  const order = v.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]);
  const out = new Array(v.length);
  for (let i = 0; i < order.length;) {
    let j = i;
    while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j++;
    for (let k = i; k <= j; k++) out[order[k][1]] = (i + j) / 2 + 1;
    i = j + 1;
  }
  return out;
}

/**
 * Spearman's rho over the complete pairs, with a two-sided permutation
 * p-value: valid with ties, and needs no large-sample approximation at n = 40.
 */
function spearman(x, y, rand) {
  const keep = x.map((_, i) => i).filter((i) => Number.isFinite(x[i]) && Number.isFinite(y[i]));
  const rx = ranks(keep.map((i) => x[i])), ry = ranks(keep.map((i) => y[i]));
  const rho = pearson(rx, ry);
  if (rho === null) return { n: keep.length, rho: null, p: null };
  let extreme = 0;
  const perm = ry.slice();
  for (let b = 0; b < PERMUTATIONS; b++) {
    for (let i = perm.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [perm[i], perm[j]] = [perm[j], perm[i]];
    }
    if (Math.abs(pearson(rx, perm)) >= Math.abs(rho) - 1e-12) extreme++;
  }
  return { n: keep.length, rho: rnd(rho, 3), p: rnd((extreme + 1) / (PERMUTATIONS + 1), 4) };
}

/* ------------------------------------------------------------------ *
 * 1. Preprocessing
 * ------------------------------------------------------------------ */

/** Preprocessing and world parameters, read from the sources so each carries its path:line. */
function parameters() {
  const imp = "utils/osmImporter.js", world = "simulation/simulationWorld.js", config = "core/config.js";
  return {
    pixelsPerMetre: { ...constant(config, /key: "world\.pixelsPerMeter".*?default: ([\d.]+)/), unit: "px/m" },
    clipFactor: { ...constant(imp, /const CLIP_FACTOR = ([\d.]+)/), unit: "x area radius", note: "road segments passing within this circle are kept, one node past the rim" },
    nodeMergeM: { ...constant(imp, /const MERGE_M = ([\d.]+)/), unit: "m", note: "OSM nodes this close are fused, only when they share a road level" },
    mergeGridM: { ...constant(imp, /const grid = new SpatialGrid\((\d+) \* ppm\)/), unit: "m", note: "spatial grid cell of the node merge and the near-miss repair" },
    simplifyM: { ...constant(imp, /const SIMPLIFY_M = ([\d.]+)/), unit: "m", note: "Douglas-Peucker tolerance; junctions always survive" },
    nearMissSnapM: { ...constant(imp, /const SNAP_M = ([\d.]+)/), unit: "m", note: "a dead end this close to a road it does not touch is joined to it" },
    nearMissNodeSnapM: { ...constant(imp, /const nodeSnapPx = ([\d.]+) \* ppm/), unit: "m", note: "the join goes to the other road's node when one is this close, else the road is split" },
    nearMissRimShare: { ...constant(imp, /clipRadiusPx \* ([\d.]+)\) continue/), unit: "x clip radius", note: "dead ends beyond this are cut by the clip circle and left alone" },
    largestComponent: { ...constant(imp, /\/\/ Largest connected component/), rule: "only the largest connected component (by node count) is kept; an anchor point overrides this, the bundled maps use none" },
    minSegments: { ...constant(imp, /const MIN_SEGMENTS = (\d+)/), unit: "segments", note: "fewer and the import fails" },
    buildingMarginM: { ...constant(imp, /const BUILDING_MARGIN_M = (\d+)/), unit: "m", note: "buildings whose centroid lies further outside the road bounds are dropped" },
    roadWidthM: { ...constant(config, /key: "world\.roadWidthM".*?default: ([\d.]+)/), unit: "m", note: "uniform road width (Milestone 1)" },
    minRoadWidthCarWidths: { ...constant(world, /const minWidthM = ([\d.]+) \*/), unit: "x car width", note: "envelope width = max(this x car width, road width) x px per metre" },
    envelopeRoundness: { ...constant(world, /new GeoEnvelope\(s, s\.widthPx, (\d+)\)/), unit: "steps per half circle", note: "each envelope is a stadium of 2 x (steps + 1) vertices" },
    geometryCellM: { ...constant(world, /static #CELL_M = (\d+)/), unit: "m", note: "border union is built and clipped per square cell of this side" },
    stubM: { ...constant(world, /const STUB_M = (\d+)/), unit: "m", note: "ramp-join stubs: each surface runs on this far onto the other level's road" },
    borderGridPx: { ...constant(world, /this\.borderGrid = new SpatialGrid\((\d+)\)/), unit: "px", note: "spatial grid cell of the border index used by LiDAR and collision" },
    routeGridPx: { ...constant("utils/pathfinder.js", /this\.segmentGrid = new SpatialGrid\((\d+)\)/), unit: "px", note: "spatial grid cell of the route field's segment and node indexes" },
  };
}

/** Element and tag counts of a bundled extract (already reduced to the ways the app keeps, with whitelisted tags). */
function rawExtract(sim, compact) {
  const n = compact.nodes;
  const at = new Map();
  for (let i = 0; i + 2 < n.length; i += 3) at.set(n[i], i);
  const metres = (w) => {
    let m = 0;
    for (let k = 1; k < w.nodes.length; k++) {
      const a = at.get(w.nodes[k - 1]), b = at.get(w.nodes[k]);
      if (a !== undefined && b !== undefined) m += sim.OsmImporter.distanceM({ lat: n[a + 1], lon: n[a + 2] }, { lat: n[b + 1], lon: n[b + 2] });
    }
    return m;
  };
  // The extract holds only drivable classes (no service roads: includeService is false), so every highway way is a road.
  const roads = compact.ways.filter((w) => w.tags.highway);
  const rest = compact.ways.filter((w) => !w.tags.highway);
  const byHighway = {};
  const roadNodes = new Set();
  let km = 0;
  for (const w of roads) {
    const m = metres(w) / 1000;
    const c = (byHighway[w.tags.highway] ||= { ways: 0, km: 0 });
    c.ways++;
    c.km += m;
    km += m;
    for (const id of w.nodes) roadNodes.add(id);
  }
  for (const c of Object.values(byHighway)) c.km = rnd(c.km, 3);
  const cover = (f) => {
    const k = roads.filter((w) => f(w.tags)).length;
    return { ways: k, share: rnd(k / roads.length, 4) };
  };
  const yes = (v) => v !== undefined && v !== "no";
  const isBuilding = (w) => yes(w.tags.building);
  return {
    source: compact.source || null, fetchedAt: compact.fetchedAt, centre: compact.center, radiusM: compact.radiusM, includeService: !!compact.includeService,
    nodes: n.length / 3,
    ways: compact.ways.length,
    roadWays: roads.length,
    buildingWays: rest.filter(isBuilding).length,
    railWays: rest.filter((w) => !isBuilding(w) && w.tags.railway).length,
    areaWays: rest.filter((w) => !isBuilding(w) && !w.tags.railway).length,
    roadNodes: roadNodes.size,
    roadKmWholeWays: rnd(km, 2),
    roadWaysByHighway: Object.fromEntries(Object.entries(byHighway).sort((a, b) => b[1].ways - a[1].ways)),
    tagCoverage: {
      maxspeed: cover((t) => t.maxspeed !== undefined),
      maxspeedNumeric: cover((t) => sim.parseMaxSpeed(t.maxspeed) !== null),
      oneway: cover((t) => t.oneway !== undefined),
      onewayYes: cover((t) => ["yes", "1", "true", "-1"].includes(t.oneway)),
      roundabout: cover((t) => t.junction === "roundabout"),
      name: cover((t) => t.name || t["name:en"]),
      ref: cover((t) => t.ref),
      bridge: cover((t) => yes(t.bridge)),
      tunnel: cover((t) => yes(t.tunnel)),
      layer: cover((t) => t.layer !== undefined),
      bridgeTunnelOrLayer: cover((t) => yes(t.bridge) || yes(t.tunnel) || t.layer !== undefined),
      lanes: cover((t) => t.lanes !== undefined),
    },
  };
}

/**
 * One buildMapData call watched from outside. SpatialGrid is wrapped for the
 * length of the call: the node-merge grid (numeric items, mergeGridM cells)
 * gets one insert per clipped road node and one radius query per node that
 * survives the merge, and the segment list handed to the near-miss repair
 * (SpatialGrid.fromSegments) is the graph before the repair when the call
 * is made, and after it (before the largest component is cut out) once
 * buildMapData returns, since the repair appends to that same array.
 */
function observeImport(sim, compact, ppm, mergeGridM) {
  const SG = sim.SpatialGrid, proto = SG.prototype;
  const { insert, queryRadius } = proto;
  const { fromSegments } = SG;
  const grids = new Map();
  const stats = (grid, item) => grids.get(grid) || grids.set(grid, { cell: grid.cellSize, numeric: typeof item === "number", inserts: 0, queries: 0 }).get(grid);
  let repair = null;
  proto.insert = function (item, ...box) {
    stats(this, item).inserts++;
    return insert.call(this, item, ...box);
  };
  proto.queryRadius = function (...args) {
    stats(this).queries++;
    return queryRadius.apply(this, args);
  };
  SG.fromSegments = function (segs, cellSize) {
    repair ||= { segs, segments: segs.length, points: new Set(segs.flatMap((s) => [s.p1, s.p2])).size };
    return fromSegments.call(this, segs, cellSize);
  };
  let md;
  try {
    md = sim.OsmImporter.buildMapData(compact, { pixelsPerMeter: ppm });
  } finally {
    proto.insert = insert;
    proto.queryRadius = queryRadius;
    SG.fromSegments = fromSegments;
  }
  const merge = [...grids.values()].filter((g) => g.numeric && g.cell === mergeGridM * ppm);
  if (merge.length !== 1 || !repair) throw new Error("eda: buildMapData no longer works the way observeImport expects");
  return { md, clippedNodes: merge[0].inserts, mergedNodes: merge[0].queries, beforeRepair: repair, afterRepair: repair.segs };
}

/**
 * Ramp-join stubs, restated from SimulationWorld#transitionStubs (private
 * there): where roads of different levels meet at the end of a raised or
 * sunk road, each surface runs on up to STUB_M along the other level's
 * road, stopping short of any road of its own level that one crosses.
 * Same rule, order and de-duplication key as the builder.
 */
function transitionStubs(sim, segs, ppm, stubM) {
  const levelsAt = new Map();
  for (const s of segs) if (s.level !== 0) for (const p of [s.p1, s.p2]) levelsAt.set(p, new Set());
  for (const s of segs) for (const p of [s.p1, s.p2]) levelsAt.get(p)?.add(s.level);
  const reach = stubM * ppm + Math.max(...segs.map((s) => s.widthPx));
  const grid = sim.SpatialGrid.fromSegments(segs, 64 * ppm);
  const stubs = new Map();
  for (const s of segs) {
    for (const [p, q] of [[s.p1, s.p2], [s.p2, s.p1]]) {
      const levels = levelsAt.get(p);
      const segLen = Math.hypot(q.x - p.x, q.y - p.y);
      if (!levels || levels.size < 2 || segLen < 1e-6) continue;
      for (const other of levels) {
        if (other === s.level) continue;
        let len = Math.min(stubM * ppm, segLen);
        const minX = Math.max(Math.min(p.x, q.x), p.x - reach), maxX = Math.min(Math.max(p.x, q.x), p.x + reach);
        const minY = Math.max(Math.min(p.y, q.y), p.y - reach), maxY = Math.min(Math.max(p.y, q.y), p.y + reach);
        for (const c of grid.query(minX, minY, maxX, maxY)) {
          if (c.level !== other || c.p1 === p || c.p2 === p) continue;
          const hit = sim.calculateIntersection(p, q, c.p1, c.p2);
          if (hit) len = Math.min(len, hit.offset * segLen - (s.widthPx + c.widthPx) / 2);
        }
        if (len <= 0) continue;
        const end = new sim.GeoPoint(p.x + ((q.x - p.x) * len) / segLen, p.y + ((q.y - p.y) * len) / segLen);
        stubs.set(`${other},${p.x},${p.y},${end.x},${end.y},${s.widthPx}`, { p1: p, p2: end, widthPx: s.widthPx, level: other });
      }
    }
  }
  return [...stubs.values()];
}

/**
 * Where the border count comes from. The builder unions the envelopes per
 * surface inside each geometry cell and clips the result to the cell, so a
 * border crossing a cell edge is cut in two there: half the border endpoints
 * lying on a cell edge are such cuts. A global union per surface must then
 * give the as-built count minus the cuts (which also checks the restated
 * stub rule), and the same union over the levels as mapped in OSM, before
 * overlapping roads are lifted apart, is the Milestone 1 world.
 */
function borderBreakdown(env, P) {
  const { sim, world } = env;
  const ppm = world.ppm;
  const cell = P.geometryCellM.value * ppm;
  const onEdge = (v) => Math.abs(v - Math.round(v / cell) * cell) < 1e-6;
  let edgeEnds = 0;
  for (const b of world.roadBorders) for (const p of [b.p1, b.p2]) if (onEdge(p.x) || onEdge(p.y)) edgeEnds++;
  const cuts = edgeEnds / 2;
  const globalUnion = (levelOf) => {
    const segs = world.roadSegments.map((s) => ({ p1: s.p1, p2: s.p2, widthPx: s.widthPx, level: levelOf(s) }));
    const stubs = new Set(segs.map((s) => s.level)).size > 1 ? transitionStubs(sim, segs, ppm, P.stubM.value) : [];
    const byLevel = new Map();
    for (const s of [...segs, ...stubs]) (byLevel.get(s.level) || byLevel.set(s.level, []).get(s.level)).push(s);
    let n = 0;
    for (const list of byLevel.values()) n += sim.GeoPolygon.union(list.map((s) => new sim.GeoEnvelope(s, s.widthPx, P.envelopeRoundness.value).poly)).length;
    return { segments: n, levels: byLevel.size, stubs: stubs.length };
  };
  const mapped = globalUnion((s) => s.osmLevel);
  const surfaces = globalUnion((s) => s.level);
  const asBuilt = world.roadBorders.length;
  const separate = constant("simulation/simulationWorld.js", /#separateOverlaps\(segs, keys, search\) \{/).at;
  const cells = constant("simulation/simulationWorld.js", /Each dirty cell: the union of the envelopes/).at;
  return {
    asBuilt,
    km: rnd(sum(world.roadBorders.map(lengthPx)) / ppm / 1000, 2),
    byLevel: Object.fromEntries([...new Set(world.roadBorders.map((b) => b.level))].sort((a, b) => a - b).map((l) => [l, world.roadBorders.filter((b) => b.level === l).length])),
    milestone1Reported: MILESTONE1_BORDERS,
    steps: [
      { stage: "one union per mapped OSM level, ramp-join stubs included (the Milestone 1 world)", segments: mapped.segments, surfaces: mapped.levels, stubs: mapped.stubs },
      { stage: `overlapping roads that do not meet lifted onto surfaces of their own (${world.separated} segments; ${separate})`, segments: surfaces.segments, surfaces: surfaces.levels, stubs: surfaces.stubs, added: surfaces.segments - mapped.segments },
      { stage: `union built per ${P.geometryCellM.value} m geometry cell and clipped to it (${cells})`, segments: asBuilt, cellEdgeCuts: cuts, added: asBuilt - surfaces.segments },
    ],
    explanation: `Milestone 1 reported ${int(MILESTONE1_BORDERS)} road-border segments. The same envelope union taken once per mapped OSM level (bridges and tunnels apart, ramp-join stubs included) gives ${int(mapped.segments)} here, ${int(Math.abs(MILESTONE1_BORDERS - mapped.segments))} from the reported value, so the map and the envelopes are unchanged. Two later changes to the world builder make the ${int(asBuilt)}: road segments whose surface overlaps a road they do not meet (the halves of dual carriageways, bridge approaches) are lifted onto surfaces of their own (${world.separated} segments; ${mapped.levels} mapped levels become ${surfaces.levels} surfaces), adding ${int(surfaces.segments - mapped.segments)} border segments where envelopes no longer merge; and the union is computed per ${P.geometryCellM.value} m geometry cell and clipped to it, so that loading more map only redoes the cells it touches, which cuts every border crossing a cell edge (${int(cuts)} cuts).`,
    method: "Global unions use the app's own GeoEnvelope and GeoPolygon.union on the world's segments; cell cuts are counted as half the border endpoints that lie on a cell edge.",
  };
}

function preprocessing(env, P) {
  const { sim, cfg, world } = env;
  const ppm = cfg.world.pixelsPerMeter;
  const compact = sim.window.OSM_BUNDLES.kadawatha;
  const raw = rawExtract(sim, compact);
  const seen = observeImport(sim, compact, ppm, P.mergeGridM.value);
  const md = seen.md, g = md.graph;
  const kmOf = (segs) => sum(segs.map(lengthPx)) / ppm / 1000;
  const adj = adjacency(g.segments, ppm);
  const degreeHistogram = {};
  for (const p of g.points) degreeHistogram[adj.get(p).length] = (degreeHistogram[adj.get(p).length] || 0) + 1;
  const junctions = g.points.filter((p) => adj.get(p).length >= 3).length;

  const all = adjacency(seen.afterRepair, ppm);
  const comps = components(all).map((nodes) => {
    const set = new Set(nodes);
    const segs = seen.afterRepair.filter((s) => set.has(s.p1));
    return { nodes: nodes.length, segments: segs.length, km: kmOf(segs), set };
  }).sort((a, b) => b.nodes - a.nodes);
  const kept = comps.find((c) => c.set.has(g.points[0]));
  if (kept.nodes !== g.points.length || kept.segments !== g.segments.length) throw new Error("eda: the kept component is not the imported graph");
  const dropped = comps.filter((c) => c !== kept);
  const splits = [...all.keys()].filter((p) => String(p.id).startsWith("join-")).length;
  const joins = md.meta.stats.repairedJunctions;
  const oneWay = g.segments.filter((s) => s.oneWay);
  const km = kmOf(g.segments);
  const clipKm = (raw.radiusM * P.clipFactor.value) / 1000;

  const section = {
    method: [
      "Raw counts are of the bundled extract (maps/bundled/kadawatha.js), which the app's Overpass import (OsmImporter.toCompact) has already cut down to drivable roads, buildings, rails and land-use areas with whitelisted tags; road km there counts whole ways, including the parts beyond the clip circle.",
      "Post-import counts come from the app's own OsmImporter.buildMapData and SimulationWorld.build (Milestone 1 defaults), as experiments/v3/harness.js builds the world.",
      "The intermediate counts (clipped and merged nodes, the graph before and after the near-miss repair, the components before the largest one is kept) are observed during one buildMapData call by wrapping SpatialGrid from outside (see observeImport); nothing is recomputed and no source is edited. The kept component is checked against the imported graph.",
    ],
    parameters: P,
    raw,
    funnel: [
      { stage: "road ways in the extract", ways: raw.roadWays, nodes: raw.roadNodes, km: raw.roadKmWholeWays },
      { stage: `clipped to ${P.clipFactor.value} x the ${raw.radiusM} m radius = ${clipKm} km`, nodes: seen.clippedNodes, removed: raw.roadNodes - seen.clippedNodes },
      { stage: `nodes closer than ${P.nodeMergeM.value} m fused`, nodes: seen.mergedNodes, removed: seen.clippedNodes - seen.mergedNodes },
      { stage: `simplified (Douglas-Peucker ${P.simplifyM.value} m), split at shared nodes, duplicate edges dropped`, nodes: seen.beforeRepair.points, segments: seen.beforeRepair.segments, removed: seen.mergedNodes - seen.beforeRepair.points },
      { stage: `near-miss junctions joined (dead end within ${P.nearMissSnapM.value} m of another road)`, nodes: all.size, segments: seen.afterRepair.length, joins },
      { stage: "largest connected component kept", nodes: g.points.length, segments: g.segments.length, km: rnd(km, 2), removedNodes: all.size - g.points.length, removedSegments: seen.afterRepair.length - g.segments.length },
    ],
    imported: {
      nodes: g.points.length,
      segments: g.segments.length,
      roadKm: rnd(km, 2),
      osmWays: new Set(g.segments.map((s) => s.wayId)).size,
      junctions,
      deadEnds: degreeHistogram[1] || 0,
      degreeHistogram,
      components: {
        beforeCut: comps.length,
        kept: { nodes: kept.nodes, segments: kept.segments, km: rnd(kept.km, 3) },
        dropped: { components: dropped.length, nodes: sum(dropped.map((c) => c.nodes)), segments: sum(dropped.map((c) => c.segments)), km: rnd(sum(dropped.map((c) => c.km)), 3), each: dropped.map((c) => ({ nodes: c.nodes, segments: c.segments, km: rnd(c.km, 3) })) },
      },
      mergedNodes: seen.clippedNodes - seen.mergedNodes,
      nearMissJoins: { total: joins, splittingTheOtherRoad: splits, atAnExistingNode: joins - splits },
      oneWay: { segments: oneWay.length, km: rnd(kmOf(oneWay), 3) },
      speedTaggedSegments: g.segments.filter((s) => s.speedTagged).length,
      rampSegments: g.segments.filter((s) => s.link).length,
      levelsAsMapped: tally(g.segments, ppm, (s) => s.level || 0),
      surfacesAfterSeparation: Object.fromEntries(world.levels.map((l) => [l.level, { segments: l.segments.length, km: rnd(kmOf(l.segments), 3) }])),
      liftedSegments: world.separated,
      liftedByClass: tally(world.roadSegments.filter((s) => s.level !== s.osmLevel), ppm, (s) => `${s.highway}${s.link ? "_link" : ""}${s.oneWay ? " (one-way)" : ""}`),
      envelopeWidthPx: [...new Set(world.roadSegments.map((s) => s.widthPx))],
      borderSegments: world.roadBorders.length,
      buildings: md.buildings.length,
      areas: md.areas.length,
      rails: md.rails.length,
      streetLabels: md.labels.length,
    },
    borders: borderBreakdown(env, P),
  };
  return { section, md };
}

/* ------------------------------------------------------------------ *
 * 2. Network
 * ------------------------------------------------------------------ */

/**
 * Road links between nodes that are not of degree 2 (junctions and dead
 * ends), walked through the degree-2 nodes between them; each link once.
 */
function roadLinks(points, adj) {
  const walked = new Set();
  const out = [];
  for (const p of points) {
    if (adj.get(p).length === 2) continue;
    for (let step of adj.get(p)) {
      if (walked.has(step.seg)) continue;
      let m = 0;
      for (;;) {
        walked.add(step.seg);
        m += step.m;
        const next = adj.get(step.q);
        if (next.length !== 2) {
          out.push({ m, from: adj.get(p).length, to: next.length });
          break;
        }
        step = next[0].seg === step.seg ? next[1] : next[0];
      }
    }
  }
  return out;
}

function network(md, clipFactor) {
  const ppm = md.meta.pixelsPerMeter;
  const g = md.graph;
  const adj = adjacency(g.segments, ppm);
  const degreeOf = (p) => adj.get(p).length;
  const lengths = g.segments.map((s) => lengthPx(s) / ppm);
  const km = sum(lengths) / 1000;

  const degreeHistogram = {};
  for (const p of g.points) degreeHistogram[degreeOf(p)] = (degreeHistogram[degreeOf(p)] || 0) + 1;
  const junctions = g.points.filter((p) => degreeOf(p) >= 3).length;
  const deadEnds = degreeHistogram[1] || 0;

  // Heading change through each degree-2 node: 0 on a straight road.
  const turns = [];
  for (const p of g.points) {
    if (degreeOf(p) !== 2) continue;
    const [a, b] = adj.get(p);
    turns.push(toDeg(Math.abs(wrap(Math.atan2(b.q.y - p.y, b.q.x - p.x) - Math.atan2(p.y - a.q.y, p.x - a.q.x)))));
  }

  const links = roadLinks(g.points, adj);
  const between = links.filter((l) => l.from >= 3 && l.to >= 3).map((l) => l.m);
  const areaKm2 = hullArea(g.points) / ppm ** 2 / 1e6;
  const share = (k, n) => rnd(k / n, 4);
  const level = (s) => s.osmLevel ?? s.level ?? 0;
  const raised = g.segments.filter((s) => level(s) > 0), sunk = g.segments.filter((s) => level(s) < 0);
  const oneWay = g.segments.filter((s) => s.oneWay);
  const kmOf = (segs) => rnd(sum(segs.map(lengthPx)) / ppm / 1000, 3);

  return {
    name: md.meta.name,
    centre: md.meta.center,
    radiusM: md.meta.radiusM,
    fetchedAt: md.meta.fetchedAt,
    nodes: g.points.length,
    segments: g.segments.length,
    roadKm: rnd(km, 2),
    segmentLengthM: {
      histogram: histogram(lengths, [0, 2, 5, 10, 20, 50, 100, 200, 500]),
      ...summary(lengths),
    },
    turnAtDegree2Deg: {
      nodes: turns.length,
      histogram: histogram(turns, [0, 5, 15, 30, 45, 60, 90, 135]),
      shareOver15: share(turns.filter((t) => t > 15).length, turns.length),
      shareOver45: share(turns.filter((t) => t > 45).length, turns.length),
      ...summary(turns, 1),
    },
    degreeHistogram,
    junctions,
    deadEnds,
    deadEndShare: { ofNodes: share(deadEnds, g.points.length), ofJunctionsAndDeadEnds: share(deadEnds, deadEnds + junctions) },
    junctionToJunctionM: {
      links: between.length,
      histogram: histogram(between, [0, 25, 50, 100, 200, 400, 800]),
      ...summary(between, 1),
    },
    linksByEnds: {
      junctionToJunction: between.length,
      junctionToDeadEnd: links.filter((l) => Math.min(l.from, l.to) === 1 && Math.max(l.from, l.to) >= 3).length,
      deadEndToDeadEnd: links.filter((l) => l.from === 1 && l.to === 1).length,
    },
    kmByClass: tally(g.segments, ppm, (s) => s.highway),
    kmBySpeedLimitKmh: tally(g.segments, ppm, (s) => s.speedLimitKmh),
    speedTaggedShare: share(g.segments.filter((s) => s.speedTagged).length, g.segments.length),
    oneWay: { segments: oneWay.length, km: kmOf(oneWay), shareOfKm: share(sum(oneWay.map(lengthPx)) / ppm / 1000, km) },
    gradeSeparated: { raised: { segments: raised.length, km: kmOf(raised) }, sunk: { segments: sunk.length, km: kmOf(sunk) }, byLevel: tally(g.segments, ppm, level) },
    area: { convexHullKm2: rnd(areaKm2, 3), clipCircleKm2: rnd(Math.PI * ((md.meta.radiusM * clipFactor) / 1000) ** 2, 3) },
    density: { roadKmPerKm2: rnd(km / areaKm2, 2), junctionsPerKm2: rnd(junctions / areaKm2, 1), deadEndsPerKm2: rnd(deadEnds / areaKm2, 1) },
  };
}

/* ------------------------------------------------------------------ *
 * 3. Poses
 * ------------------------------------------------------------------ */

/**
 * The road a car meets from each held-out pose. The car sets off along the
 * route the task draws from the pose (DrivingTask: to the farthest node
 * within maxRouteKm), which is how its heading was chosen; "ahead" follows
 * that route node by node.
 */
function poses(env, v0, v4) {
  const { sim, task, world } = env;
  const g = world.graph, ppm = task.ppm;
  const adj = adjacency(g.segments, ppm);
  const degreeOf = (p) => adj.get(p).length;

  const rows = [...v0.poses.val.map((p) => ({ ...p, set: "val" })), ...v0.poses.test.map((p) => ({ ...p, set: "test" }))].map((pose) => {
    task.setStart(pose);
    const f = task.route; // distances to the route's end; prev[] steps towards it
    const path = [task.start];
    let node = f.pointIndex.get(task.start);
    while (node !== f.goalIndex && f.prev[node] >= 0) {
      node = f.prev[node];
      path.push(g.points[node]);
    }
    const at = [0];
    for (let k = 1; k < path.length; k++) at.push(at[k - 1] + Math.hypot(path[k].x - path[k - 1].x, path[k].y - path[k - 1].y) / ppm);
    const k = path.findIndex((p, j) => j > 0 && degreeOf(p) >= 3);
    let turning = 0;
    for (let i = 1; i < path.length - 1 && at[i] < 300; i++) {
      const a1 = Math.atan2(path[i].y - path[i - 1].y, path[i].x - path[i - 1].x);
      const a2 = Math.atan2(path[i + 1].y - path[i].y, path[i + 1].x - path[i].x);
      turning += Math.abs(wrap(a2 - a1));
    }
    let near = 0;
    g.points.forEach((p, j) => {
      const d = task.fromStart.dist[j];
      if (degreeOf(p) >= 3 && d > 0 && d <= 500 * ppm) near++;
    });
    const first = adj.get(path[0]).find((e) => e.q === path[1]).seg;
    return {
      id: pose.id, set: pose.set, degree: degreeOf(task.start),
      highway: first.highway, roadRank: sim.ROAD_CLASSES[first.highway].rank, speedLimitKmh: first.speedLimitKmh,
      distToJunctionM: k > 0 ? rnd(at[k], 1) : null,
      junctionsWithin500m: near,
      turningWithin300mDeg: rnd(toDeg(turning), 1),
      routeM: rnd(at[at.length - 1], 1),
    };
  });
  H.resetStart(env);

  const FEATURES = ["roadRank", "speedLimitKmh", "distToJunctionM", "junctionsWithin500m", "turningWithin300mDeg"];
  const bySet = (set) => {
    const rs = rows.filter((r) => r.set === set);
    const out = { poses: rs.length, highway: {} };
    for (const r of rs) out.highway[r.highway] = (out.highway[r.highway] || 0) + 1;
    for (const f of FEATURES) out[f] = summary(rs.map((r) => r[f]), 1);
    return out;
  };

  // poseMeans arrays follow config.testPoses.
  const fsm = v4.poseMeans["FSM (tuned)"], ga = v4.poseMeans["GA roulette (Milestone 1)"];
  const targets = { "FSM (tuned)": fsm, "GA roulette (Milestone 1)": ga, "GA roulette - FSM (tuned)": ga.map((m, i) => m - fsm[i]) };
  const test = v4.config.testPoses.map((id) => rows.find((r) => r.id === id));
  const rand = H.mulberry32(PERM_SEED);
  const correlations = {};
  for (const [arm, y] of Object.entries(targets)) {
    correlations[arm] = {};
    for (const f of FEATURES) correlations[arm][f] = spearman(test.map((r) => r[f]), y, rand);
  }
  const tests = Object.values(correlations).flatMap((c) => Object.values(c));
  H.holm(tests.map((t) => t.p)).forEach((p, i) => (tests[i].pHolm = rnd(p, 4)));
  return {
    method: [
      "Each pose is set as the task's start (DrivingTask.setStart, Milestone 1 defaults), which draws the route the start heading follows. Road class and speed limit are those of the route's first segment; roadRank is ROAD_CLASSES rank (0 motorway ... 7 service). At a junction pose this class can differ from v0_world.json's highway field, which takes the first segment touching the node (T30: residential there, tertiary here).",
      "distToJunctionM: road distance along that route to the first node of degree >= 3 after the pose. junctionsWithin500m: nodes of degree >= 3 within 500 m of road distance in any direction (the task's two-way distance field), the pose itself excluded. turningWithin300mDeg: sum of absolute heading changes at the route's nodes within its first 300 m.",
      `Correlations use the 40 test poses and the per-pose means of v4_heldout.json (config.testPoses order); rho is Spearman's (mid-ranks), p a two-sided permutation p-value (${PERMUTATIONS} permutations, seed ${PERM_SEED}), pHolm the Holm adjustment over all 15 tests. "GA roulette - FSM (tuned)" is the per-pose difference of the two.`,
    ],
    validation: bySet("val"),
    test: bySet("test"),
    correlations,
    poses: rows,
  };
}

/* ------------------------------------------------------------------ *
 * 4. Sensors
 * ------------------------------------------------------------------ */

/** Readings and applied actuator states of one driver, every SAMPLE_EVERY-th frame. */
function sensorStats(beams, codes) {
  const n = codes.length, B = beams.length;
  const bit = (k) => codes.map((c) => (c >> k) & 1);
  const mean = beams.map((b) => sum(b) / n);
  const sd = beams.map((b, i) => Math.sqrt(sum(b.map((v) => (v - mean[i]) ** 2)) / (n - 1)));
  const share = (k) => rnd(sum(bit(k)) / n, 4);
  const combos = {};
  for (const c of codes) {
    const name = ACTS.filter((_, k) => (c >> k) & 1).join("+") || "none";
    combos[name] = (combos[name] || 0) + 1;
  }
  const left = sum(bit(1)), right = sum(bit(2));
  const half = Math.floor(B / 2);
  const imbalance = codes.map((_, t) => sum(beams.slice(0, half).map((b) => b[t])) - sum(beams.slice(Math.ceil(B / 2)).map((b) => b[t])));
  return {
    samples: n,
    beams: beams.map((b, i) => {
      const hist = new Array(20).fill(0);
      for (const v of b) hist[Math.min(19, Math.floor(v * 20))]++;
      return { beam: i, mean: rnd(mean[i], 4), sd: rnd(sd[i], 4), zeroShare: rnd(b.filter((v) => v === 0).length / n, 4), histogram: hist };
    }),
    beamCorrelation: beams.map((x) => beams.map((y) => rnd(pearson(x, y), 3))),
    actionShare: Object.fromEntries(ACTS.map((a, k) => [a, share(k)])),
    combinations: Object.fromEntries(Object.entries(combos).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, { n: v, share: rnd(v / n, 4) }])),
    imbalance: {
      action: left + right ? rnd((left - right) / (left + right), 4) : null,
      beams: rnd(sum(imbalance) / n, 4),
    },
    pointBiserial: Object.fromEntries(["left", "right"].map((a) => [a, beams.map((b) => rnd(pearson(b, bit(ACTS.indexOf(a))), 3))])),
  };
}

function sensors(env, v0, v1) {
  const arms = [
    { arm: "FSM (tuned)", spec: { kind: "fsm", params: v1.tuned.fsm.params } },
    { arm: "Autopilot (privileged)", spec: { kind: "autopilot" } },
    { arm: "Random network", seed: RANDOM_NET_SEED, spec: { kind: "random", seed: RANDOM_NET_SEED } },
  ];
  const nBeams = env.cfg.sensors.rays;
  const out = {};
  for (const a of arms) {
    const drive = H.makeDriver(env, a.spec);
    const beams = Array.from({ length: nBeams }, () => []);
    const codes = [];
    const runs = [];
    for (const pose of v0.poses.val) {
      let frame = 0;
      // Called once per frame (decision interval 1): inputs are what the driver saw, controls what the car then applied.
      const record = (ag, x) => {
        drive(ag, x);
        if (frame++ % SAMPLE_EVERY) return;
        for (let i = 0; i < nBeams; i++) beams[i].push(x[i]);
        const c = ag.vehicle.controls;
        codes.push(+c.forward | (+c.left << 1) | (+c.right << 2) | (+c.reverse << 3));
      };
      const r = H.runFromPose(env, pose, record, H.EVAL_SECONDS);
      const ref = v1.records.find((x) => x.arm === a.arm && x.pose === pose.id && (a.seed === undefined || x.seed === a.seed));
      runs.push({ pose: pose.id, progressM: r.progressM, frames: r.frames, cause: r.cause, sameAsV1: !!ref && ref.progressM === r.progressM && ref.frames === r.frames });
    }
    out[a.arm] = {
      spec: a.spec,
      runs: runs.length,
      frames: sum(runs.map((r) => r.frames)),
      meanProgressM: rnd(sum(runs.map((r) => r.progressM)) / runs.length, 2),
      ...sensorStats(beams, codes),
      perPose: runs,
    };
  }
  return {
    method: [
      `Drivers run from the 20 validation poses with the ${H.EVAL_SECONDS} s cap through experiments/v3/harness.js (makeEnv(${SEED}), makeDriver, runFromPose), as V1 runs them; each run is checked against its record in v1_baselines.json.`,
      `One frame in ${SAMPLE_EVERY}, from the first, is sampled: the beam readings the driver saw, and the actuators the car applied after Milestone 1's conflict rules (left with right cancels, forward overrides reverse).`,
      "Histograms have 20 equal bins over [0, 1]; bin 0 includes the exact zeros (no border within range), whose share is given separately. Beam 0 is the leftmost. Correlations are Pearson; point-biserial r is Pearson against an actuator's 0/1 state (null when it never changes). Action imbalance = (left - right) / (left + right) over samples; beam imbalance = mean of (left-half sum - right-half sum), > 0 when borders are nearer on the left.",
    ],
    sampleEvery: SAMPLE_EVERY,
    arms: out,
  };
}

/* ------------------------------------------------------------------ *
 * 5. Dictionary
 * ------------------------------------------------------------------ */

function dictionary(cfg) {
  const s = cfg.sensors, ppm = cfg.world.pixelsPerMeter, v = cfg.vehicle, ep = cfg.episode;
  const offset = (i) => (s.rays > 1 ? (i / (s.rays - 1) - 0.5) * s.spreadDeg : 0);
  const entry = (name, unit, range, definition) => ({ name, unit, range, definition });
  return {
    inputs: Array.from({ length: s.rays }, (_, i) => entry(`beam${i}`, "1", "[0, 1]",
      `LiDAR beam at ${offset(i) > 0 ? "+" : ""}${offset(i)} deg from the heading (negative = left): 1 - t for the nearest road-border hit at fraction t of the ${s.rangeM} m (${s.rangeM * ppm} px) beam, 0 when no border of the car's own level is within range. Network input ${i}.`)),
    actions: [
      entry("forward", "binary", "{0, 1}", `Accelerate at ${v.accelMps2} m/s2 up to the top speed: the road's limit with speed limits on (default), else ${v.maxSpeedKmh} km/h.`),
      entry("left", "binary", "{0, 1}", `Steer left (heading decreases) at ${v.turnRateDegS} deg/s while moving, reversed when reversing; cancelled when right is on too.`),
      entry("right", "binary", "{0, 1}", `Steer right at ${v.turnRateDegS} deg/s while moving; cancelled when left is on too.`),
      entry("reverse", "binary", "{0, 1}", `Brake at ${v.brakeMps2} m/s2 while moving forward, then reverse at half the acceleration up to ${v.maxReverseKmh} km/h; overridden by forward. With neither pedal the car rolls down at ${v.dragMps2} m/s2.`),
    ],
    fitness: entry("fitness", "m", "[0, inf); about 1.65 km at most in a 120 s training run",
      "GA fitness of a run (EvolutionTrainer.fitness): peak progress x (1 + evo.speedReward x speedRatio), plus an arrival bonus on the destination task. With the Milestone 1 defaults (explore task, speedReward 0) it is the progress: the furthest road-network distance from the start node reached."),
    metrics: [
      entry("progressM", "m", `[0, ~3,000] at the ${H.EVAL_SECONDS} s cap`, "Furthest road-network distance from the start node reached in a run (EpisodeTracker.peakProgress): Dijkstra distances of the nearest centreline segment's ends, interpolated at the car's projection; a frame's gain is capped at 1.5 x the distance driven + 0.5 m so a projection jumping to another road never counts. The primary metric."),
      entry("cause", "category", "collision | timeout | stall | lost | reverse | oscillation | goal", `Why a run ended: car polygon touched a border of its level; time cap; stopped (under 8 % of the car's ${v.maxSpeedKmh} km/h for 0.5 s after a 0.5 s grace, or under ${ep.minProgressM} m driven in a ${ep.stallSeconds} s window after the first second); no new progress (0.5 m past the best) for 20 s; reversing over ${ep.maxReverseSeconds} s; 4+ forward/backward flips within 3 s; destination reached (route task).`),
      entry("collision", "binary", "{false, true}", "cause = collision."),
      entry("frames", "frames", `[1, ${H.EVAL_SECONDS * 60}] at the evaluation cap`, "Simulated frames of a run, 60 per simulated second."),
      entry("travelM", "m", "[0, inf)", "Distance driven (odometer), whatever the direction."),
      entry("meanSpeedKmh", "km/h", "[0, 100]", "travelM over the run's simulated time."),
      entry("speedRatio", "1", "[0, 1]", "Mean over frames of min(1, |speed| / top speed), the top speed being the road's limit: the share of the allowed speed used."),
      entry("laneShare", "1", "[0, 1] or null", "Of the frames on two-way roads, the share driven left of the centre line relative to the car's heading (Sri Lanka keeps left); null without such frames."),
      entry("arrived / share / routeKm", "binary / 1 / km", "{0, 1} / [0, 1] / [2, 3]", "Route runs (V6): ended at the destination; progress over route length, capped at 1; route length by road."),
      entry("collisionRate", "1", "[0, 1]", "Share of an arm's runs that ended in a collision."),
      entry("poseMeans", "m", "[0, ~3,000]", "Per arm and pose, the mean progress over training seeds; the unit of every test and interval."),
      entry("progress (describe)", "m", "-", "n, mean, sd, se, min, q1, median, q3, max of the pose means."),
      entry("progressCI", "m", "-", "95 % percentile bootstrap interval of the mean of the pose means (2,000 resamples, seeded)."),
      entry("mannWhitney", "U, z, p", "p in [0, 1]", "Two-sided Mann-Whitney U on two arms' pose means, tie-corrected normal approximation."),
      entry("cliffsDelta", "1", "[-1, 1]", "P(a > b) - P(a < b) over all pairs; |d| of 0.147 / 0.33 / 0.474 marks small / medium / large."),
      entry("pHolm", "1", "[0, 1]", "Holm step-down adjusted p over all pairs of arms."),
      entry("bestFitness / bestEver", "m", "[0, ~1,650]", "Best training fitness of a GA run: kept when a generation's best beats it by more than 1 %."),
      entry("history.best / mean / causes / distinct", "m / m / 1 / count", "-", "Per generation: best and mean fitness, share of cars per termination cause, number of distinct fitness values (0.01 m) among the cars."),
      entry("valMean", "m", "[0, ~3,000]", "Mean progress of a champion over the 20 validation poses."),
    ],
    eda: [
      entry("segmentLengthM", "m", "(0, inf)", "Length of a centreline segment after simplification."),
      entry("turnAtDegree2Deg", "deg", "[0, 180]", "Heading change through a node with exactly two segments: |wrap(direction out - direction in)|, 0 on a straight road."),
      entry("degree / junction / dead end", "count", "1..6", "Segments meeting at a node; a junction has degree >= 3, a dead end degree 1."),
      entry("junctionToJunctionM", "m", "(0, inf)", "Road distance between consecutive junctions, walked through degree-2 nodes."),
      entry("area.convexHullKm2", "km2", "-", "Area of the convex hull of the graph nodes; densities divide by it. The clip circle (1.2 x radius) is given for reference."),
      entry("density", "km/km2, 1/km2", "-", "Road km, junctions and dead ends per km2 of hull."),
      entry("deadEndShare", "1", "[0, 1]", "Dead ends over all nodes, and over junctions plus dead ends (cul-de-sac share)."),
      entry("roadRank / speedLimitKmh / distToJunctionM / junctionsWithin500m / turningWithin300mDeg", "rank / km/h / m / count / deg", "-", "Pose features, see poses.method."),
      entry("rho / p / pHolm", "1", "[-1, 1] / [0, 1] / [0, 1]", "Spearman's rank correlation, its two-sided permutation p-value, and that p Holm-adjusted over the section's tests."),
      entry("zeroShare / beamCorrelation / actionShare / combinations / imbalance / pointBiserial", "1", "-", "Sensor-sample statistics, see sensors.method."),
    ],
  };
}

/* ------------------------------------------------------------------ *
 * Driver
 * ------------------------------------------------------------------ */

function checks(pre, net, sens, v0) {
  const k = net.kadawatha;
  const compare = (name, eda, ref) => ({ name, eda, v0: ref, ok: eda === ref });
  const rows = [
    compare("nodes", k.nodes, v0.nodes),
    compare("segments", k.segments, v0.segments),
    compare("roadKm", k.roadKm, v0.roadKm),
    compare("junctions", k.junctions, sum(Object.entries(v0.degreeHistogram).filter(([d]) => +d >= 3).map(([, n]) => n))),
    compare("deadEnds", k.deadEnds, v0.degreeHistogram[1]),
    compare("oneWaySegments", k.oneWay.segments, v0.oneWay.segments),
    compare("borderSegments", pre.imported.borderSegments, v0.borders.segments),
    compare("buildings", pre.imported.buildings, v0.buildings),
  ];
  const [, perSurface, cells] = pre.borders.steps;
  const borderCuts = { asBuiltMinusCuts: cells.segments - cells.cellEdgeCuts, globalUnionPerSurface: perSurface.segments };
  borderCuts.ok = borderCuts.asBuiltMinusCuts === borderCuts.globalUnionPerSurface;
  const v1Reproduced = Object.fromEntries(Object.entries(sens.arms).map(([arm, a]) => [arm, { runs: a.runs, identical: a.perPose.filter((r) => r.sameAsV1).length }]));
  return {
    v0World: rows,
    v1Reproduced,
    borderCuts,
    allOk: rows.every((r) => r.ok) && Object.values(v1Reproduced).every((x) => x.identical === x.runs) && borderCuts.ok,
  };
}

function main() {
  const t0 = Date.now(), cpu0 = process.cpuUsage();
  const v0 = read("v0_world.json"), v1 = read("v1_baselines.json"), v4 = read("v4_heldout.json");
  const env = H.makeEnv(SEED);
  env.sim.eval(fs.readFileSync(path.join(ROOT, "maps/bundled/colombo.js"), "utf8"));
  const P = parameters();

  const { section: pre, md } = preprocessing(env, P);
  const colombo = env.sim.OsmImporter.buildMapData(env.sim.window.OSM_BUNDLES.colombo, { pixelsPerMeter: env.cfg.world.pixelsPerMeter });
  const net = {
    method: "Both cities through the app's own import (OsmImporter.buildMapData, Milestone 1 defaults, same 2,400 m radius); levels are as mapped in OSM. Kadawatha's graph is the one observed in the preprocessing section.",
    kadawatha: network(md, P.clipFactor.value),
    colombo: network(colombo, P.clipFactor.value),
  };
  const pos = poses(env, v0, v4);
  const sens = sensors(env, v0, v1);
  const cpu = process.cpuUsage(cpu0);
  const out = {
    meta: {
      wallSeconds: rnd((Date.now() - t0) / 1000, 2),
      cpuSeconds: rnd((cpu.user + cpu.system) / 1e6, 2),
      command: "node experiments/v3/eda.js",
      node: process.version,
      seeds: { context: SEED, randomNetwork: RANDOM_NET_SEED, permutations: PERM_SEED },
      sources: {
        app: SIM_SOURCES.filter((s) => s !== "simulation/pretrained.js"),
        maps: ["maps/bundled/kadawatha.js", "maps/bundled/colombo.js"],
        harness: ["experiments/v3/harness.js", "experiments/harness/stats.js", "tests/headless.js"],
        results: ["experiments/results_v3/v0_world.json", "experiments/results_v3/v1_baselines.json", "experiments/results_v3/v4_heldout.json"],
        milestone1: "Milestone 1: Project Definition Document, section 2 (the border count)",
      },
    },
    checks: null,
    preprocessing: pre,
    network: net,
    poses: pos,
    sensors: sens,
    dictionary: dictionary(env.cfg),
  };
  out.checks = checks(pre, net, sens, v0);
  fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
  report(out);
  if (!out.checks.allOk) process.exitCode = 1; // the file is still written, to see what moved
}

/** The short summary printed at the end. */
function report(o) {
  const { raw, funnel, imported: im, borders } = o.preprocessing;
  const [k, c] = [o.network.kadawatha, o.network.colombo];
  const line = (label, text) => console.log(`  ${label.padEnd(13)} ${text}`);
  console.log(`EDA -> ${path.relative(ROOT, OUT)} (${o.meta.wallSeconds} s)`);
  line("extract", `${int(raw.nodes)} nodes, ${int(raw.ways)} ways: ${int(raw.roadWays)} road ways (${raw.roadKmWholeWays} km whole), ${int(raw.buildingWays)} buildings, ${raw.areaWays} areas; maxspeed on ${(raw.tagCoverage.maxspeed.share * 100).toFixed(0)} % of road ways, name ${(raw.tagCoverage.name.share * 100).toFixed(0)} %, oneway ${(raw.tagCoverage.oneway.share * 100).toFixed(0)} %, lanes ${(raw.tagCoverage.lanes.share * 100).toFixed(0)} %`);
  line("import", `${int(raw.roadNodes)} road nodes -> ${int(funnel[1].nodes)} clipped -> ${im.mergedNodes} merged -> ${int(funnel[3].nodes)} after simplification -> ${im.nearMissJoins.total} near-misses joined -> ${int(im.nodes)} nodes, ${int(im.segments)} segments, ${im.roadKm} km (${im.components.dropped.components} components dropped: ${im.components.dropped.nodes} nodes, ${im.components.dropped.km} km)`);
  line("graph", `${int(im.junctions)} junctions, ${im.deadEnds} dead ends, ${im.oneWay.segments} one-way segments (${im.oneWay.km} km), ${im.liftedSegments} lifted to own surfaces, ${int(im.buildings)} buildings, ${im.areas} areas`);
  line("borders", `${int(borders.asBuilt)} = ${int(borders.steps[0].segments)} (Milestone 1 rule; M1 reported ${int(borders.milestone1Reported)}) + ${int(borders.steps[1].added)} (overlap separation) + ${int(borders.steps[2].added)} (${o.preprocessing.parameters.geometryCellM.value} m cell cuts)`);
  for (const n of [k, c]) {
    line(n.name, `${int(n.nodes)} nodes, ${n.roadKm} km over ${n.area.convexHullKm2} km2 (${n.density.roadKmPerKm2} km/km2, ${n.density.junctionsPerKm2} junctions/km2); segment median ${n.segmentLengthM.median} m; junction spacing median ${n.junctionToJunctionM.median} m; dead ends ${(n.deadEndShare.ofNodes * 100).toFixed(1)} % of nodes; one-way ${(n.oneWay.shareOfKm * 100).toFixed(1)} % of km; turns > 15 deg at ${(n.turnAtDegree2Deg.shareOver15 * 100).toFixed(1)} % of degree-2 nodes`);
  }
  const corr = o.poses.correlations;
  for (const arm of Object.keys(corr)) {
    line(arm === Object.keys(corr)[0] ? "pose rho" : "", `${arm}: ${Object.entries(corr[arm]).map(([f, r]) => `${f} ${r.rho} (p ${r.p}, Holm ${r.pHolm})`).join(", ")}`);
  }
  for (const [arm, a] of Object.entries(o.sensors.arms)) {
    line(arm === "FSM (tuned)" ? "sensors" : "", `${arm}: ${int(a.samples)} samples; zero share ${a.beams.map((b) => b.zeroShare).join("/")}; fwd ${a.actionShare.forward} L ${a.actionShare.left} R ${a.actionShare.right} rev ${a.actionShare.reverse}; L/R imbalance ${a.imbalance.action}`);
  }
  const ch = o.checks;
  line("checks", `${ch.allOk ? "all match" : "MISMATCH"}: v0_world ${ch.v0World.filter((r) => r.ok).length}/${ch.v0World.length}; v1 runs reproduced ${Object.values(ch.v1Reproduced).map((x) => `${x.identical}/${x.runs}`).join(", ")}; border cuts ${ch.borderCuts.ok ? "consistent" : "INCONSISTENT"}`);
}

main();
