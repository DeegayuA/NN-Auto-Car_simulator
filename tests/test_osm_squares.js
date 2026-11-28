/**
 * Map squares: full-detail and main-road square downloads (query, cache
 * keys), merging squares into the first area, and keeping the roads the cars
 * are on when a grown map has pieces that don't join.
 */
module.exports = {
   name: "map squares",
   async run(t) {
      const sim = t.loadSim({ seed: 3 });
      const O = sim.OsmImporter;

      // --- downloads -----------------------------------------------------------
      const queries = [];
      sim.set("fetch", async (url, opts) => {
         queries.push(decodeURIComponent(String(opts.body).slice("data=".length)));
         const elements = [
            { type: "node", id: 1, lat: 7.01, lon: 80.01 },
            { type: "node", id: 2, lat: 7.011, lon: 80.011 },
            { type: "way", id: 10, nodes: [1, 2], tags: { highway: "residential" } },
         ];
         return { ok: true, json: async () => ({ elements }) };
      });
      const tile = O.tileOf(7.01, 80.01);
      const [full] = await O.fetchTiles([tile], { level: "full" });
      t.assert(full.key === `full:${tile.ix}:${tile.iy}` && full.tile === tile && full.compact.ways.length === 1, "a full-detail square comes back under its own key", full.key);
      t.assert(/"building"/.test(queries[0]) && /residential/.test(queries[0]) && !/service/.test(queries[0]), "full detail asks for every street, building and area", queries[0]);
      await O.fetchTiles([tile], { level: "full" });
      t.assert(queries.length === 1, "a loaded square comes from the cache the second time", queries.length);
      await O.fetchTiles([tile], { level: "full", includeService: true });
      t.assert(queries.length === 2 && /service/.test(queries[1]), "with service roads it is a separate download", queries.length);
      const [main] = await O.fetchTiles([tile]);
      t.assert(main.key === `main:${tile.ix}:${tile.iy}` && queries.length === 3 && !/"building"/.test(queries[2]) && !/residential/.test(queries[2]), "a main-road square asks for main roads only", queries[2]);

      // Every server busy: the download waits to retry, and stopping it then ends it at once.
      sim.set("fetch", async () => ({ ok: false, status: 504 }));
      const stop = new AbortController();
      const t0 = Date.now();
      setTimeout(() => stop.abort(), 50);
      let why = null;
      try {
         await O.fetchTiles([O.tileOf(7.2, 80.2)], { level: "full", signal: stop.signal });
      } catch (err) {
         why = err;
      }
      t.assert(why?.name === "AbortError" && Date.now() - t0 < 2000, "a download stopped while it waits to retry ends at once", `${why?.name} after ${Date.now() - t0} ms`);

      // --- road budget ---------------------------------------------------------
      const oneKm = { nodes: [1, 7, 80, 2, 7.009, 80, 3, 7, 80.001], ways: [{ id: 1, tags: { highway: "residential" }, nodes: [1, 2] }, { id: 2, tags: { building: "yes" }, nodes: [1, 3, 2, 1] }] };
      t.approx(O.roadKm(oneKm), (0.009 * 110574) / 1000, 1e-9, "road km counts drivable ways only");

      // --- merging -------------------------------------------------------------
      const a = { v: 1, center: { lat: 7, lon: 80 }, radiusM: 500, nodes: [1, 7, 80, 2, 7.001, 80], ways: [{ id: 10, nodes: [1, 2], tags: {} }] };
      const b = { center: { lat: 7.01, lon: 80 }, radiusM: 100, nodes: [2, 7.001, 80, 3, 7.002, 80], ways: [{ id: 10, nodes: [1, 2], tags: {} }, { id: 11, nodes: [2, 3], tags: {} }] };
      const c = { center: { lat: 7.02, lon: 80 }, radiusM: 100, nodes: [3, 7.002, 80, 4, 7.003, 80], ways: [{ id: 11, nodes: [2, 3], tags: {} }, { id: 12, nodes: [3, 4], tags: {} }] };
      const m = O.mergeCompact(a, [b, c]);
      t.assert(m.nodes.length === 12 && m.ways.map((w) => w.id).join() === "10,11,12", "merging keeps every node and way once", `${m.nodes.length / 3} nodes, ways ${m.ways.map((w) => w.id)}`);
      t.assert(m.center === a.center && a.nodes.length === 6 && a.ways.length === 1, "the first area keeps its centre and is left unchanged");
      t.approx(m.radiusM, O.distanceM(a.center, c.center) + 100, 1e-6, "the merged radius reaches the farthest square");

      // --- which roads a grown map keeps -------------------------------------------
      // A 5 × 5 street grid at the centre and a 3 × 2 one ~440 m east, not joined.
      const grid = (id0, lat0, lon0, nx, ny) => {
         const nodes = [], ways = [];
         const dLat = 50 / 110574, dLon = 50 / (111320 * Math.cos((lat0 * Math.PI) / 180));
         const id = (i, j) => id0 + i * ny + j;
         for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) nodes.push(id(i, j), lat0 + j * dLat, lon0 + i * dLon);
         for (let j = 0; j < ny; j++) ways.push({ id: id0 + 100 + j, tags: { highway: "residential" }, nodes: [...Array(nx).keys()].map((i) => id(i, j)) });
         for (let i = 0; i < nx; i++) ways.push({ id: id0 + 200 + i, tags: { highway: "residential" }, nodes: [...Array(ny).keys()].map((j) => id(i, j)) });
         return { nodes, ways };
      };
      const big = grid(1000, 7, 80, 5, 5), small = grid(2000, 7, 80.004, 3, 2);
      const two = { v: 1, id: "two", name: "Two", center: { lat: 7, lon: 80 }, radiusM: 1000, nodes: [...big.nodes, ...small.nodes], ways: [...big.ways, ...small.ways] };
      const largest = O.buildMapData(two, { pixelsPerMeter: 10 });
      t.assert(largest.graph.segments.length === 40, "without an anchor the largest road network is kept", largest.graph.segments.length);
      const anchored = O.buildMapData(two, { pixelsPerMeter: 10, anchor: { lat: 7.0002, lon: 80.0041 } });
      t.assert(anchored.graph.segments.length === 7, "with an anchor the road network reaching it is kept", anchored.graph.segments.length);
   },
};
