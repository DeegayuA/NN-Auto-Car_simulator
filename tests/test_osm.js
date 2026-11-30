/**
 * OSM ingestion: Overpass query, compaction, road-graph import, cache,
 * search, failure handling, and the bundled Sri Lanka extracts.
 */
const CENTER = { lat: 7, lon: 80 };
/** Web Mercator sphere: 111320 m per degree along the equator. */
const EARTH_R = (111320 * 180) / Math.PI;
/** Local Mercator scales at the centre, metres per degree: x (sphere) and y (real latitude degree, 110574 m). */
const K_M = Math.cos((CENTER.lat * Math.PI) / 180) * 111320;
const KY_M = (K_M * 110574) / 111320;
const mercY = (lat) => (Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) * 180) / Math.PI;
const mercLat = (m) => ((2 * Math.atan(Math.exp((m * Math.PI) / 180)) - Math.PI / 2) * 180) / Math.PI;

/** Ground distance on the WGS84 ellipsoid over a short step (local meridian and normal radii), in metres. */
function groundM(a, b) {
  const A = 6378137, E2 = 0.00669437999014, r = Math.PI / 180;
  const w = 1 - E2 * Math.sin(((a.lat + b.lat) / 2) * r) ** 2;
  const north = (b.lat - a.lat) * r * (A * (1 - E2)) / w ** 1.5;
  const east = (b.lon - a.lon) * r * (A / Math.sqrt(w)) * Math.cos(((a.lat + b.lat) / 2) * r);
  return Math.hypot(north, east);
}

/** Compact extract from local metre coordinates ({id: [east, north]}), laid out in the map's own projection. */
function synth(nodesM, ways) {
  const nodes = [];
  for (const [id, [x, y]] of Object.entries(nodesM)) {
    nodes.push(Number(id), mercLat(mercY(CENTER.lat) + y / KY_M), CENTER.lon + x / K_M);
  }
  return { v: 1, id: "synth", name: "Synthetic", center: CENTER, radiusM: 500, includeService: false, fetchedAt: "2026-09-27T00:00:00.000Z", nodes, ways };
}

const road = (id, nodes, tags = {}) => ({ id, tags: { highway: "residential", ...tags }, nodes });

function isConnected(graph) {
  const adj = new Map(graph.points.map((p) => [p, []]));
  for (const s of graph.segments) {
    adj.get(s.p1).push(s.p2);
    adj.get(s.p2).push(s.p1);
  }
  const seen = new Set([graph.points[0]]);
  const stack = [graph.points[0]];
  while (stack.length) for (const q of adj.get(stack.pop())) if (!seen.has(q)) seen.add(q), stack.push(q);
  return seen.size === graph.points.length;
}

/** Distance from the map centre in metres (MapData built at 10 px/m). */
const distM = (p) => Math.hypot(p.x, p.y) / 10;

/** Distance from the map centre to the closest point of segment s, in metres. */
function segDistM(s) {
  const dx = s.p2.x - s.p1.x, dy = s.p2.y - s.p1.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, -(s.p1.x * dx + s.p1.y * dy) / len2)) : 0;
  return Math.hypot(s.p1.x + t * dx, s.p1.y + t * dy) / 10;
}

function checkMap(t, sim, id, label) {
  const compact = sim.OSM_BUNDLES[id];
  t.assert(compact && compact.v === 1 && compact.source === "bundle", `${label}: bundle present (v1, source=bundle)`);
  const t0 = Date.now();
  const map = sim.OsmImporter.buildMapData(compact, { pixelsPerMeter: 10 });
  const ms = Date.now() - t0;
  const { stats } = map.meta;
  const farM = map.graph.points.reduce((m, p) => Math.max(m, distM(p)), 0);
  t.log(`${label}: buildMapData ${ms} ms`);
  t.log(`${label}: ${stats.segments} segments, ${stats.nodes} nodes, ${stats.roadKm} road km, ${stats.oneWays} one-way, ${stats.buildings} buildings, ${map.areas.length} areas, ${map.rails.length} rail pieces, ${map.labels.length} labels`);
  t.log(`${label}: byClass ${JSON.stringify(stats.byClass)}`);
  t.log(`${label}: farthest road point ${farM.toFixed(0)} m from centre (radius ${compact.radiusM} m)`);
  // Each kept segment touches the 1.2 R clip circle (+3 m for simplification and node merging).
  const clipM = compact.radiusM * 1.2 + 3;
  t.assert(map.graph.segments.every((s) => segDistM(s) <= clipM), `${label}: roads clipped to 1.2 x radius`);
  t.assert(map.rails.every((s) => segDistM(s) <= clipM), `${label}: rails clipped to 1.2 x radius`);

  t.assert(stats.segments >= 100 && map.graph.segments.length === stats.segments, `${label}: >= 100 road segments`, stats.segments);
  t.assert(map.graph.points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y) && p.id !== undefined), `${label}: finite coordinates, OSM ids kept`);
  t.assert(isConnected(map.graph), `${label}: road graph is one connected component`);
  t.assert(Object.keys(stats.byClass).length >= 2, `${label}: >= 2 road classes`, Object.keys(stats.byClass));
  t.assert(stats.buildings >= 50 && map.buildings.length === stats.buildings, `${label}: >= 50 buildings`, stats.buildings);
  t.assert(map.buildings.every((b) => b.poly.points.length >= 3 && (b.levels === null || Number.isFinite(b.levels))), `${label}: building polygons valid`);
  t.assert(map.graph.segments.every((s) => sim.ROAD_CLASSES[s.highway] && s.widthM === sim.ROAD_CLASSES[s.highway].widthM && typeof s.oneWay === "boolean" && typeof s.name === "string"), `${label}: segment attributes per contract`);
  t.assert(map.meta.source === "bundle" && map.meta.pixelsPerMeter === 10 && map.meta.id === id, `${label}: meta filled`);

  let worst = 0;
  for (let i = 0; i < compact.nodes.length; i += 3 * 97) {
    const lat = compact.nodes[i + 1], lon = compact.nodes[i + 2];
    const p = map.project(lat, lon);
    const back = map.unproject(p.x, p.y);
    worst = Math.max(worst, Math.abs(back.lat - lat), Math.abs(back.lon - lon));
  }
  t.assert(worst < 1e-7, `${label}: unproject(project()) round-trip < 1e-7°`, worst);
  return { map, ms, farM };
}

module.exports = {
  name: "OpenStreetMap ingestion",
  async run(t) {
    const sim = t.loadSim({ seed: 3 });
    const { OsmImporter, ROAD_CLASSES } = sim;
    t.assert(OsmImporter && ROAD_CLASSES && ROAD_CLASSES.primary.widthM === 12 && ROAD_CLASSES.service.rank === 7, "ROAD_CLASSES + OsmImporter defined");

    // --- presets ---------------------------------------------------------------
    const presets = sim.MAP_PRESETS;
    t.assert(Array.isArray(presets) && presets.length >= 15 && sim.DEFAULT_PRESET_ID === "kadawatha", "15 presets, Kadawatha default");
    const kad = presets.find((p) => p.id === "kadawatha");
    t.assert(kad && kad.radiusM === 2400 && kad.bundle === "maps/bundled/kadawatha.js", "Kadawatha preset: 2400 m, bundled");
    t.assert(presets.every((p) => p.lat > 5.8 && p.lat < 9.9 && p.lon > 79.5 && p.lon < 82 && p.name && p.region && p.radiusM >= 800), "every preset lies in Sri Lanka");
    t.assert(new Set(presets.map((p) => p.id)).size === presets.length, "preset ids unique");

    // --- query -----------------------------------------------------------------
    const q = OsmImporter.buildQuery({ lat: 7.00207, lon: 79.95169, radiusM: 1000, includeService: false });
    t.assert(q.startsWith("[out:json][timeout:60]") && q.includes("around:1000,7.00207,79.95169"), "query uses JSON output and the around filter");
    t.assert(/residential/.test(q) && /trunk_link|_link/.test(q) && !/service/.test(q) && q.includes('["building"]') && /paddy/.test(q) && /riverbank/.test(q) && /light_rail/.test(q), "query covers roads, buildings, landuse, rail; service excluded");
    t.assert(/service/.test(OsmImporter.buildQuery({ lat: 7, lon: 80, radiusM: 500, includeService: true })), "includeService adds service roads");
    t.assert(q.trim().endsWith("out body;\n>;\nout skel qt;"), "query recurses to way nodes");

    // --- toCompact -------------------------------------------------------------
    const overpass = {
      elements: [
        { type: "node", id: 1, lat: 7.000000012345, lon: 80.0 },
        { type: "node", id: 2, lat: 7.001, lon: 80.001 },
        { type: "node", id: 3, lat: 7.002, lon: 80.002 },
        { type: "node", id: 4, lat: 7.003, lon: 80.003 },
        { type: "node", id: 5, lat: 7.004, lon: 80.004 },
        { type: "node", id: 6, lat: 7.01, lon: 80.01, tags: { amenity: "cafe" } },
        { type: "node", id: 7, lat: 7.0, lon: 80.0001 },
        { type: "node", id: 8, lat: 7.0001, lon: 80.0001 },
        { type: "node", id: 9, lat: 7.0001, lon: 80.0 },
        { type: "way", id: 10, nodes: [1, 2, 3], tags: { highway: "residential", name: "A Road", surface: "asphalt", oneway: "yes" } },
        { type: "way", id: 11, nodes: [4, 5], tags: { highway: "footway" } },
        { type: "way", id: 12, nodes: [7, 8, 9, 7], tags: { building: "yes", "building:levels": "2", amenity: "school" } },
        { type: "way", id: 13, nodes: [4, 5, 3], tags: { landuse: "grass" } },
        { type: "way", id: 14, nodes: [4, 5], tags: { highway: "service" } },
      ],
    };
    const meta = { id: "t", name: "Test", lat: 7, lon: 80, radiusM: 300, includeService: false };
    const c = OsmImporter.toCompact(overpass, meta);
    const keptIds = c.nodes.filter((_, i) => i % 3 === 0);
    t.assert(c.v === 1 && c.id === "t" && c.name === "Test" && c.center.lat === 7 && c.radiusM === 300 && c.includeService === false && !isNaN(Date.parse(c.fetchedAt)), "toCompact header");
    t.assert(c.ways.map((w) => w.id).join() === "10,12", "toCompact keeps drivable roads + closed features, drops footway/service/unclosed area", c.ways.map((w) => w.id));
    t.assert(keptIds.join() === "1,2,3,7,8,9", "toCompact drops untagged/unreferenced nodes", keptIds);
    t.assert(c.nodes[1] === 7.0000000 && !("surface" in c.ways[0].tags) && !("amenity" in c.ways[1].tags) && c.ways[0].tags.oneway === "yes", "toCompact rounds to 7 dp and whitelists tags");
    const cSvc = OsmImporter.toCompact(overpass, { ...meta, includeService: true });
    t.assert(cSvc.ways.some((w) => w.id === 14) && cSvc.includeService === true, "toCompact keeps service roads when requested");

    // --- buildMapData on a synthetic network -----------------------------------
    //   a --e-- b --f-- c        (way 1; e, f colinear filler nodes)
    //           |       |
    //           g       h        (way 2 b-g-d straight north; way 3 c-h-i bends)
    //           d       i ---- j (way 4 [i, j] with oneway=-1  => j -> i)
    //                   m        (way 6 starts 0.94 m from i => merged)
    //   far away: x -- y -- z    (way 5, disconnected => dropped)
    const nodesM = {
      1: [0, 0], 5: [25, 0], 2: [50, 0], 6: [75, 0], 3: [100, 0],
      7: [50, 30], 4: [50, 60],
      8: [110, 60], 9: [100, 120], 10: [0, 120],
      20: [2000, 2000], 21: [2050, 2000], 22: [2100, 2000],
      30: [100.8, 120.5], 31: [100.8, 220],
    };
    const ways = [
      road(1, [1, 5, 2, 6, 3], { name: "Main Street" }),
      road(2, [2, 7, 4], { name: "North Lane" }),
      road(3, [3, 8, 9], { highway: "tertiary_link" }),
      road(4, [9, 10], { oneway: "-1" }),
      road(5, [20, 21, 22]),
      road(6, [30, 31], { junction: "roundabout" }),
      road(7, [1, 3], { highway: "footway" }),
      { id: 50, tags: { building: "yes", "building:levels": "3" }, nodes: [1, 5, 7, 1] },
      { id: 51, tags: { building: "house" }, nodes: [20, 21, 22, 20] },
      { id: 60, tags: { landuse: "paddy" }, nodes: [1, 3, 9, 10, 1] },
      { id: 61, tags: { leisure: "park" }, nodes: [5, 2, 7, 5] },
      { id: 62, tags: { natural: "water" }, nodes: [2, 6, 7, 2] },
      { id: 70, tags: { railway: "rail" }, nodes: [10, 1, 20] },
    ];
    const md = OsmImporter.buildMapData(synth(nodesM, ways), { pixelsPerMeter: 10 });
    const ids = new Set(md.graph.points.map((p) => p.id));
    const segsOf = (way) => md.graph.segments.filter((s) => s.wayId === way);
    t.assert(ids.has(2) && ids.has(3) && ids.has(9), "Douglas-Peucker keeps junction nodes (T-junction b)");
    t.assert(!ids.has(5) && !ids.has(6) && !ids.has(7), "Douglas-Peucker drops colinear non-junction nodes");
    t.assert(ids.has(8), "Douglas-Peucker keeps the bend node h");
    const b = md.graph.points.find((p) => p.id === 2);
    t.assert(md.graph.segments.filter((s) => s.p1 === b || s.p2 === b).length === 3, "junction b has 3 road segments");
    const w4 = segsOf(4);
    t.assert(w4.length === 1 && w4[0].oneWay === true && w4[0].p1.id === 10 && w4[0].p2.id === 9, "oneway=-1 reverses the way direction", w4.map((s) => `${s.p1.id}->${s.p2.id}`));
    t.assert(segsOf(6).length === 1 && segsOf(6)[0].oneWay === true, "junction=roundabout implies one-way");
    t.assert(segsOf(1).every((s) => s.oneWay === false && s.name === "Main Street" && s.highway === "residential" && s.link === false && s.widthM === 9), "residential segment attributes");
    t.assert(segsOf(3).every((s) => s.highway === "tertiary" && s.link === true && s.widthM === 10), "*_link maps to base class with link=true");
    t.assert(segsOf(6)[0].p1 === md.graph.points.find((p) => p.id === 9), "nodes closer than 1.5 m merge (way 6 joins at i)");
    t.assert(segsOf(5).length === 0 && !ids.has(21), "disconnected component dropped");
    t.assert(segsOf(7).length === 0, "footway ignored");
    t.assert(md.graph.segments.length === 7 && md.meta.stats.segments === 7 && md.meta.stats.oneWays === 2, "synthetic graph has 7 segments, 2 one-way", md.graph.segments.length);
    t.approx(md.graph.segments.find((s) => s.wayId === 1 && s.p1.id === 1).length(), 500, 1e-3, "projection: 50 m = 500 px at 10 px/m");
    t.approx(md.meta.stats.roadKm, 0.5, 1e-9, "roadKm from segment lengths (481.7 m -> 0.5)");
    t.assert(md.meta.stats.byClass.residential === 5 && md.meta.stats.byClass.tertiary === 2, "byClass counts", JSON.stringify(md.meta.stats.byClass));
    t.assert(md.buildings.length === 1 && md.buildings[0].levels === 3, "building kept with levels; far building dropped");
    t.assert(md.areas.map((a) => a.kind).sort().join() === "farmland,park,water", "areas classified (paddy=farmland, park, water)");
    t.assert(md.rails.length === 2 && md.rails.every((s) => s instanceof sim.LineSegment), "rail way split into LineSegments");
    const northLabel = md.labels.find((l) => l.text === "North Lane");
    t.assert(md.labels.length === 2 && northLabel && northLabel.rank === 5, "one label per named way");
    t.approx(northLabel.angle, Math.PI / 2, 1e-9, "label angle normalized upright into (-π/2, π/2]");
    t.approx(northLabel.y, -300, 1e-6, "label at the longest segment midpoint");
    t.assert(md.meta.source === "live" && md.meta.center.lat === 7 && md.meta.radiusM === 500, "meta.source defaults to live");
    const p = md.project(7.001, 80.002);
    const back = md.unproject(p.x, p.y);
    t.assert(Math.abs(back.lat - 7.001) < 1e-9 && Math.abs(back.lon - 80.002) < 1e-9, "project/unproject inverse");
    t.assert(md.project(7, 80).x === 0 && md.project(7, 80).y === 0 && md.project(7.001, 80).y < 0, "centre maps to (0,0), north is up (y < 0)");

    // --- local Web Mercator ------------------------------------------------------
    const proj = md.meta.projection;
    t.assert(proj && proj.lat0 === 7 && proj.lon0 === 80 && Math.abs(proj.k - K_M * 10) < 1e-9 && Math.abs(proj.ky - KY_M * 10) < 1e-9, "meta.projection = { lat0, lon0, k, ky }", JSON.stringify(proj));
    let trip = 0;
    for (let dLat = -0.5; dLat <= 0.5; dLat += 0.0625) {
      for (let dLon = -0.5; dLon <= 0.5; dLon += 0.0625) {
        const q = md.project(7 + dLat, 80 + dLon);
        const g = md.unproject(q.x, q.y);
        trip = Math.max(trip, Math.abs(g.lat - 7 - dLat), Math.abs(g.lon - 80 - dLon));
      }
    }
    t.assert(trip < 1e-7, "unproject(project()) round trip < 1e-7° over ±0.5°", trip);
    const yLat = mercLat(mercY(7) + 0.3);
    t.approx(md.project(yLat, 80).y, -0.3 * proj.ky, 1e-6, "y is linear in Mercator (slippy tiles need only scale + offset)");
    // Local scale: world px per metre along a 100 m step, north and east, at the centre and 40 km out.
    const scaleAt = (lat, lon) => {
      const a = md.project(lat, lon);
      return [[100 / 111320, 0], [0, 100 / 111320]].map(([dLat, dLon]) => {
        const b = md.project(lat + dLat, lon + dLon);
        return Math.hypot(b.x - a.x, b.y - a.y) / 10 / groundM({ lat, lon }, { lat: lat + dLat, lon: lon + dLon });
      });
    };
    const at40 = (bearing) => ({ lat: 7 + (40000 / EARTH_R) * (180 / Math.PI) * Math.cos(bearing), lon: 80 + (40000 / (EARTH_R * Math.cos((7 * Math.PI) / 180))) * (180 / Math.PI) * Math.sin(bearing) });
    // 110574 m per degree of latitude is the equator's; at 7°N the real degree is 0.015 % longer.
    t.assert(scaleAt(7, 80).every((s) => Math.abs(s - 1) < 2e-4), "1 world px = 1/ppm ground m at the centre, north and east", scaleAt(7, 80));
    const worst40 = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => at40((i * Math.PI) / 4)).flatMap((g) => scaleAt(g.lat, g.lon)).reduce((m, s) => Math.max(m, Math.abs(s - 1)), 0);
    t.assert(worst40 < 0.001, `scale 40 km from the centre within 0.1 % (worst ${(worst40 * 100).toFixed(3)} %)`, worst40);

    // --- numeric centre (form values and hand-edited caches may hold strings) ----
    const cStr = OsmImporter.toCompact(overpass, { ...meta, lat: "7", lon: "80", radiusM: "300" });
    t.assert(cStr.center.lat === 7 && cStr.center.lon === 80 && cStr.radiusM === 300, "toCompact stores a numeric centre and radius", JSON.stringify(cStr.center));
    const mdStr = OsmImporter.buildMapData({ ...synth(nodesM, ways), center: { lat: "7", lon: "80" }, radiusM: "500" }, { pixelsPerMeter: 10 });
    const u = mdStr.unproject(10, 10);
    t.assert(typeof u.lon === "number" && Math.abs(u.lon - 80) < 1e-4 && mdStr.meta.center.lon === 80 && mdStr.meta.radiusM === 500, "buildMapData coerces a string centre", JSON.stringify(u));

    // --- too few roads ---------------------------------------------------------
    const tiny = synth({ 1: [0, 0], 2: [100, 0], 3: [100, 100], 4: [0, 100] }, [road(1, [1, 2]), road(2, [2, 3]), road(3, [3, 4])]);
    let tinyErr = null;
    try {
      OsmImporter.buildMapData(tiny);
    } catch (e) {
      tinyErr = e;
    }
    t.assert(tinyErr && /too few roads/.test(tinyErr.message), "3-road area throws 'too few roads'", tinyErr && tinyErr.message);

    // --- clipping to 1.2 x radius (Overpass `around` returns whole ways) --------
    //   square 1-2-3-4 (50 m); way 5 leaves at 2, runs out past the 120 m rim to
    //   12 (400 m) and 13 (566 m), then comes back in via 15 to 3. Way 6 (16-17)
    //   and rail 71 cross the circle 25 m from the centre with both ends ~200 m out.
    const clipNodes = { 1: [0, 0], 2: [50, 0], 3: [50, 50], 4: [0, 50], 10: [100, 0], 11: [140, 0], 12: [400, 0], 13: [400, 400], 15: [40, 100], 16: [-200, 25], 17: [200, 25] };
    const clipMap = OsmImporter.buildMapData(
      {
        ...synth(clipNodes, [
          road(1, [1, 2]), road(2, [2, 3]), road(3, [3, 4]), road(4, [4, 1]), road(5, [2, 10, 11, 12, 13, 15, 3]), road(6, [16, 17]), road(7, [1, 16]),
          { id: 70, tags: { railway: "rail" }, nodes: [1, 12, 13] },
          { id: 71, tags: { railway: "rail" }, nodes: [16, 17] },
        ]),
        radiusM: 100,
      },
      { pixelsPerMeter: 10 }
    );
    const clipIds = new Set(clipMap.graph.points.map((p) => p.id));
    t.assert(!clipIds.has(12) && clipIds.has(11) && clipIds.has(13), "road cut where both ends lie beyond 1.2 R; one node past the rim kept", [...clipIds]);
    t.assert(clipMap.graph.segments.every((s) => segDistM(s) <= 120), "every clipped road segment passes within 1.2 R");
    t.assert(clipMap.graph.segments.some((s) => s.wayId === 6), "a road segment crossing the clip circle with both ends outside is kept");
    t.assert(clipMap.graph.segments.length === 9 && isConnected(clipMap.graph), "clipped way splits into two runs that both stay connected", clipMap.graph.segments.length);
    t.assert(clipMap.rails.length === 2 && clipMap.rails.every((s) => segDistM(s) <= 120), "rail pieces beyond 1.2 R dropped, crossing piece kept", clipMap.rails.length);

    // --- near-miss onto another road's interior node ----------------------------
    //   pentagon 1-2-3-6-7-8 where 2 is a colinear interior node of way 1 (1-2-3);
    //   spur way 6 starts 0.86 m from 2 and dead-ends at 5 inside the pentagon.
    const nearNodes = { 1: [0, 0], 2: [50, 0], 3: [100, 0], 6: [100, 100], 7: [50, 150], 8: [0, 100], 4: [50.5, 0.7], 5: [50, 60] };
    const nearMap = OsmImporter.buildMapData(
      synth(nearNodes, [road(1, [1, 2, 3]), road(2, [3, 6]), road(3, [6, 7]), road(4, [7, 8]), road(5, [8, 1]), road(6, [4, 5])]),
      { pixelsPerMeter: 10 }
    );
    const spur = nearMap.graph.segments.filter((s) => s.wayId === 6);
    const joint = spur.length === 1 && (spur[0].p1.id === 5 ? spur[0].p2 : spur[0].p1);
    const jointDegree = nearMap.graph.segments.filter((s) => s.p1 === joint || s.p2 === joint).length;
    t.assert(spur.length === 1 && jointDegree === 3 && nearMap.graph.segments.length === 7 && isConnected(nearMap.graph), "a way ending 0.9 m from another road's interior node joins it", `${nearMap.graph.segments.length} segments, joint degree ${jointDegree}`);

    // --- node merging does not chain -------------------------------------------
    //   five way ends c0..c4 in a row 1.4 m apart; each spoke ck -> fk, far road f0..f4.
    const chainNodes = {}, chainWays = [];
    for (let k = 0; k < 5; k++) {
      chainNodes[40 + k] = [1.4 * k, 0];
      chainNodes[50 + k] = [20 * k, 100];
      chainWays.push(road(40 + k, [40 + k, 50 + k]));
    }
    chainWays.push(road(50, [50, 51, 52, 53, 54]));
    const chain = OsmImporter.buildMapData(synth(chainNodes, chainWays), { pixelsPerMeter: 10 });
    const shiftM = [0, 1, 2, 3, 4].map((k) => {
      const s = chain.graph.segments.find((seg) => seg.wayId === 40 + k);
      const near = s.p2.id >= 50 ? s.p1 : s.p2;
      return Math.hypot(near.x / 10 - 1.4 * k, near.y / 10);
    });
    t.assert(shiftM.every((d) => d < 1.5), "merged way ends move < 1.5 m (no chained merges)", shiftM.map((d) => d.toFixed(2)).join());
    t.assert(chain.graph.points.length === 8, "nodes 1.4 m apart still merge in pairs (5 ends -> 3 points)", chain.graph.points.length);

    // --- fetchCompact ----------------------------------------------------------
    const tried = [];
    const status = [];
    sim.set("fetch", async (url) => {
      tried.push(url);
      throw new TypeError("Failed to fetch");
    });
    let fetchErr = null;
    try {
      await OsmImporter.fetchCompact({ id: "x", name: "X", lat: 7, lon: 80, radiusM: 500 }, { onStatus: (s) => status.push(s) });
    } catch (e) {
      fetchErr = e;
    }
    t.assert(fetchErr instanceof sim.Error && /OpenStreetMap/.test(fetchErr.message), "failing fetch rejects with a readable Error mentioning OpenStreetMap", fetchErr && fetchErr.message);
    t.assert(tried.join() === OsmImporter.OVERPASS_ENDPOINTS.join() && tried.length === 3, "every Overpass endpoint tried in order");
    t.assert(status[0] === "Contacting overpass-api.de…", "onStatus reports progress", status[0]);

    const calls = [];
    sim.set("fetch", async (url, opts) => {
      calls.push({ url, opts });
      if (calls.length === 1) return { ok: false, status: 429, json: async () => ({}) };
      if (calls.length === 2) return { ok: true, status: 200, json: async () => { throw new SyntaxError("Unexpected token <"); } };
      return { ok: true, status: 200, json: async () => overpass };
    });
    status.length = 0;
    const got = await OsmImporter.fetchCompact({ ...meta }, { onStatus: (s) => status.push(s) });
    t.assert(calls.length === 3 && got.ways.length === 2, "HTTP 429 and invalid JSON fall through to the next endpoint");
    t.assert(calls[0].opts.method === "POST" && calls[0].opts.body.startsWith("data=") && calls[0].opts.signal, "POST form-encoded data= with an abort signal");
    t.assert(status.some((s) => /^Parsing 14 elements/.test(s)), "parsing status reported", status);

    const seq = [];
    sim.set("fetch", async (url) => {
      seq.push(url);
      if (seq.length === 1) return { ok: true, status: 200, json: async () => ({ elements: [], remark: "runtime error: Query timed out in \"query\" at line 3 after 60 seconds." }) };
      if (seq.length === 2) return { ok: false, status: 504, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => overpass };
    });
    const got2 = await OsmImporter.fetchCompact({ ...meta });
    t.assert(seq.length === 3 && got2.ways.length === 2, "Overpass error remark and HTTP 504 fall through to the next endpoint", seq.length);

    const ctrl = new sim.AbortController();
    let abortCalls = 0;
    sim.set("fetch", (url, opts) => {
      abortCalls++;
      return new Promise((_, reject) => opts.signal.addEventListener("abort", () => reject(opts.signal.reason)));
    });
    const pending = OsmImporter.fetchCompact({ ...meta }, { signal: ctrl.signal });
    ctrl.abort();
    let abortErr = null;
    try {
      await pending;
    } catch (e) {
      abortErr = e;
    }
    t.assert(abortErr && abortErr.name === "AbortError" && abortCalls === 1, "caller abort stops the fetch (AbortError, no fallback)", `${abortErr && abortErr.name}, ${abortCalls} calls`);

    // A mirror that never answers is abandoned after the 60 s timeout (timers made instant here).
    const delays = [];
    sim.set("setTimeout", (fn, ms) => {
      delays.push(ms);
      queueMicrotask(fn);
      return 0;
    });
    const hung = [];
    sim.set("fetch", (url, opts) => {
      hung.push(url);
      if (hung.length > 1) return Promise.resolve({ ok: true, status: 200, json: async () => overpass });
      if (opts.signal.aborted) return Promise.reject(opts.signal.reason);
      return new Promise((_, reject) => opts.signal.addEventListener("abort", () => reject(opts.signal.reason)));
    });
    let timedOut = null;
    try {
      timedOut = await OsmImporter.fetchCompact({ ...meta });
    } catch (e) {
      timedOut = e;
    }
    sim.set("setTimeout", setTimeout);
    // The server that answered last is tried first, so the order depends on the tests before; two different servers, though.
    t.assert(hung.length === 2 && hung[0] !== hung[1] && hung.every((u) => OsmImporter.OVERPASS_ENDPOINTS.includes(u)) && timedOut && Array.isArray(timedOut.ways) && delays[0] === 60000, "a hung mirror times out after 60 s and the next one answers", `${hung.length} tried, delay ${delays[0]}, ${timedOut && timedOut.message}`);

    // --- search ----------------------------------------------------------------
    const urls = [];
    sim.set("fetch", async (url) => {
      urls.push({ url, at: Date.now() });
      return { ok: true, status: 200, json: async () => [{ place_id: 99, osm_type: "node", osm_id: 123, name: "Kadawatha", display_name: "Kadawatha, Gampaha District, Western Province, Sri Lanka", lat: "7.0021370", lon: "79.9512274", category: "place", type: "town" }] };
    });
    t.assert((await OsmImporter.search("K")).length === 0 && urls.length === 0, "short query returns [] without a request");
    const hits = await OsmImporter.search("Kadawatha");
    await OsmImporter.search("Kandy");
    t.assert(/countrycodes=lk/.test(urls[0].url) && /format=jsonv2/.test(urls[0].url) && /q=Kadawatha/.test(urls[0].url), "search hits Nominatim restricted to Sri Lanka");
    t.assert(hits.length === 1 && hits[0].name === "Kadawatha" && hits[0].lat === 7.002137 && hits[0].lon === 79.9512274 && hits[0].kind === "town" && hits[0].displayName.includes("Gampaha") && hits[0].id, "search result mapped", JSON.stringify(hits[0]));
    // 1100 ms gap in code; allow a few ms of timer/clock granularity here.
    t.assert(urls[1].at - urls[0].at >= 1090, "search waits ~1100 ms between Nominatim calls", urls[1].at - urls[0].at);
    sim.set("fetch", async () => ({ ok: false, status: 503, json: async () => ({}) }));
    let searchErr = null;
    try {
      await OsmImporter.search("Galle");
    } catch (e) {
      searchErr = e;
    }
    t.assert(searchErr && /search/i.test(searchErr.message), "search HTTP failure -> readable Error", searchErr && searchErr.message);

    // Cancelled searches must not hold a rate-limit slot.
    const sent = [];
    sim.set("fetch", async (url, opts) => {
      if (opts && opts.signal && opts.signal.aborted) throw opts.signal.reason;
      sent.push(Date.now());
      return { ok: true, status: 200, json: async () => [] };
    });
    const first = OsmImporter.search("Gampaha");
    const stale = [1, 2, 3].map((i) => {
      const c = new sim.AbortController();
      const p = OsmImporter.search(`Gampaha ${i}`, { signal: c.signal });
      c.abort();
      return p;
    });
    const settled = await Promise.allSettled([first, ...stale, OsmImporter.search("Galle Fort")]);
    t.assert(sent.length === 2 && settled.slice(1, 4).every((s) => s.status === "rejected" && s.reason.name === "AbortError"), "cancelled searches reject with AbortError and send nothing", sent.length);
    // Held slots would push the next search to >= 4400 ms; < 2000 leaves room for a loaded machine.
    t.assert(sent[1] - sent[0] >= 1090 && sent[1] - sent[0] < 2000, "cancelled searches don't delay the next one (~1100 ms)", sent[1] - sent[0]);

    // --- cache -----------------------------------------------------------------
    const key = OsmImporter.cacheKey({ lat: 7.0020731, lon: 79.9516883, radiusM: 1000, includeService: false });
    t.assert(key === OsmImporter.cacheKey({ lat: 7.002073, lon: 79.951688, radiusM: 1000, includeService: false }) && key !== OsmImporter.cacheKey({ lat: 7.0020731, lon: 79.9516883, radiusM: 1000, includeService: true }), "cacheKey rounds to 5 dp and includes options", key);
    t.assert(OsmImporter.cacheGet(key) === null, "cache miss -> null");
    OsmImporter.cachePut(key, c);
    t.assert(JSON.stringify(OsmImporter.cacheGet(key)) === JSON.stringify(c), "cache round-trip");
    const mini = (extra) => ({ v: 1, center: CENTER, radiusM: 500, nodes: [], ways: [], ...extra });
    for (let i = 0; i < 7; i++) OsmImporter.cachePut(`k${i}`, mini({ i }));
    const readIndex = () => JSON.parse(sim.localStorage.getItem("nnac.osm.index"));
    const index = readIndex();
    t.assert(index.length === 6 && index[5] === "k6" && OsmImporter.cacheGet(key) === null && sim.localStorage.getItem(`nnac.osm.${key}`) === null, "LRU keeps at most 6 entries", index);
    OsmImporter.cacheGet("k1");
    OsmImporter.cachePut("k7", mini({ i: 7 }));
    t.assert(OsmImporter.cacheGet("k1") !== null && OsmImporter.cacheGet("k2") === null, "cacheGet refreshes recency");

    sim.localStorage.setItem("nnac.osm.corrupt", '{"v":1,"nodes":[1,');
    sim.localStorage.setItem("nnac.osm.old", JSON.stringify({ v: 0, points: [] }));
    sim.localStorage.setItem("nnac.osm.strcentre", JSON.stringify(mini({ center: { lat: "7", lon: "80" } })));
    t.assert(OsmImporter.cacheGet("corrupt") === null && OsmImporter.cacheGet("old") === null && OsmImporter.cacheGet("strcentre") === null, "corrupt, old-format or non-numeric-centre cache entry -> null");
    t.assert(sim.localStorage.getItem("nnac.osm.corrupt") === null && sim.localStorage.getItem("nnac.osm.old") === null && sim.localStorage.getItem("nnac.osm.strcentre") === null, "bad cache entries are removed");
    sim.localStorage.setItem("nnac.osm.orphan", JSON.stringify(mini()));
    t.assert(OsmImporter.cacheGet("orphan") !== null && readIndex().length === 6 && !readIndex().includes("orphan"), "cacheGet never grows the index past 6", readIndex());

    const store = new Map();
    const bytes = () => [...store.values()].reduce((n, v) => n + v.length, 0);
    let failIndex = false;
    sim.set("localStorage", {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem(k, v) {
        if ((failIndex && k === "nnac.osm.index") || bytes() - (store.get(k) || "").length + v.length > 250) {
          const e = new Error("quota");
          e.name = "QuotaExceededError";
          throw e;
        }
        store.set(k, String(v));
      },
      removeItem: (k) => store.delete(k),
    });
    // Each entry is ~165 bytes, so the 250-byte store holds one at a time.
    OsmImporter.cachePut("a", mini({ pad: "x".repeat(100) }));
    OsmImporter.cachePut("b", mini({ pad: "y".repeat(100) }));
    t.assert(OsmImporter.cacheGet("a") === null && OsmImporter.cacheGet("b") !== null, "quota exceeded -> oldest evicted, retry succeeds");

    // A failed put must leave every stored extract indexed (so it can be evicted) and index nothing missing.
    const consistent = () => {
      const listed = JSON.parse(store.get("nnac.osm.index") || "[]");
      const stored = [...store.keys()].filter((k) => k !== "nnac.osm.index").map((k) => k.slice("nnac.osm.".length));
      return stored.every((k) => listed.includes(k)) && listed.every((k) => stored.includes(k));
    };
    OsmImporter.cachePut("huge", mini({ pad: "z".repeat(400) }));
    t.assert(!store.has("nnac.osm.huge") && consistent(), "extract too big even after eviction -> nothing stored, index consistent", [...store.keys()]);
    failIndex = true;
    OsmImporter.cachePut("c", mini());
    failIndex = false;
    t.assert(!store.has("nnac.osm.c") && consistent(), "index write failure -> extract not stored", [...store.keys()]);

    const boom = () => {
      throw new Error("SecurityError");
    };
    sim.set("localStorage", { getItem: boom, setItem: boom, removeItem: boom });
    let threw = false;
    try {
      OsmImporter.cachePut("z", { a: 1 });
      threw = OsmImporter.cacheGet("z") !== null;
    } catch {
      threw = true;
    }
    t.assert(!threw, "cache silently no-ops when localStorage throws");

    // --- loadBundle (already-registered bundle, no DOM needed) ------------------
    sim.eval('window.OSM_BUNDLES = { demo: { v: 1, id: "demo" } }');
    const lb = await OsmImporter.loadBundle({ id: "demo", bundle: "maps/bundled/demo.js" });
    t.assert(lb && lb.id === "demo", "loadBundle resolves a registered bundle");
    t.assert((await OsmImporter.loadBundle({ id: "nope" })) === null, "loadBundle without bundle -> null");

    // --- loadBundle script injection (fake document) ---------------------------
    const scripts = [];
    sim.set("document", {
      createElement: () => ({ remove() { this.removed = true; } }),
      head: { appendChild: (s) => scripts.push(s) },
    });
    const late = { id: "late", name: "Late", bundle: "maps/bundled/late.js" };
    const p1 = OsmImporter.loadBundle(late);
    const p2 = OsmImporter.loadBundle(late);
    sim.eval('window.OSM_BUNDLES.late = { v: 1, id: "late" }');
    for (const s of scripts) s.onload();
    const [b1, b2] = await Promise.all([p1, p2]);
    t.assert(scripts.length === 1 && scripts[0].src === late.bundle && b1 === b2 && b1.id === "late", "concurrent loadBundle calls inject one script and share the result", scripts.length);
    const bad = { id: "bad", name: "Bad Place", bundle: "maps/bundled/bad.js" };
    const before = scripts.length;
    const failing = OsmImporter.loadBundle(bad);
    scripts[before].onerror();
    let bundleErr = null;
    try {
      await failing;
    } catch (e) {
      bundleErr = e;
    }
    t.assert(bundleErr && /offline map for Bad Place/.test(bundleErr.message) && scripts[before].removed, "bundle script error -> readable Error, tag removed", bundleErr && bundleErr.message);
    OsmImporter.loadBundle(bad).catch(() => {});
    t.assert(scripts.length === before + 2, "a failed bundle load can be retried", scripts.length - before);

    // --- real Sri Lanka extracts -------------------------------------------------
    const real = t.loadSim({ seed: 3, bundles: ["kadawatha", "colombo"] });
    const k = checkMap(t, real, "kadawatha", "Kadawatha");
    t.assert(k.ms < 1500, `Kadawatha buildMapData in ${k.ms} ms (< 1500)`);
    t.assert(k.farM < 1.3 * k.map.meta.radiusM, "Kadawatha: every road point within 1.3 x radius", k.farM);
    t.assert(k.map.meta.stats.byClass.trunk > 0, "Kadawatha includes the A1 trunk road");
    t.assert(k.map.labels.some((l) => /Kandy/i.test(l.text)), "Kadawatha labels include the Colombo-Kandy road");
    checkMap(t, real, "colombo", "Colombo Fort");
  },
};
