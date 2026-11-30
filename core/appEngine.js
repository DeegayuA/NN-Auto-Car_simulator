/**
 * appEngine.js — Runs the app: map loading, the driving task, the active
 * trainer, time control, rendering, brain storage and settings.
 *
 * The UI (ui/controlPanel.js) talks to it only through the public methods
 * below and the events: state | map | mode | toast | loading | config.
 */

const BRAIN_MODES = ["evolution", "imitation", "rl", "hybrid"];
const MAX_ROUTE_KM = 80; // setRoute(): no two points of a route farther apart (straight line)
const MAX_STOPS = 8; // setRoute(): stops between the start and the destination
const DETAIL_VIEW_M = 25000; // wider views show only the base map, cars as dots, the route and pins
// Map squares (OsmImporter.TILE_DEG, ~2.8 km) loaded beyond the first area:
const MAX_SQUARES = { full: 40, main: 400 }; // kept loaded; the least recently needed go first…
const ROAD_KM_MAX = 1500; // …and no more road than this in all (estimated), so no step of a grow takes much over 0.2 s
const CAR_REACH_M = 800; // full detail this far around the followed car
const VIEW_LOAD_M = 6000; // views this wide or less load full detail for what they show…
const VIEW_REACH_M = 60000; // …when their centre is this close to the first area; farther, a chip offers to load a new place
const VIEW_REST_MS = 600; // …once the camera has rested this long
const VIEW_STEP = 4; // full-detail squares per view step (one download)
const CORRIDOR_M = [1500, 4000]; // main roads this far either side of each leg of a route; the wider one when the first doesn't connect
const SKELETON_MARGIN_M = 5000; // expressways looked for this far around a trip (or a quarter of its span, if more)…
const DETOUR_M = 1000; // …and main roads this far either side of one the trip is faster over
const RETRY_MS = 60000; // wait after a failed download
const PIN_REACH_M = 300; // a start or destination needs a road this close
const STORE = {
   lastPlace: "nnac.lastPlace",
   mode: "nnac.mode",
   pins: "nnac.pins", // {placeKey: {start?: {lat, lon}, startName?, goal?: {lat, lon}, goalName?, stops?: [{lat, lon, name?}]}}
   brain: (mode) => `nnac.brain.${mode}`,
};

function storageGet(key) {
   try {
      return localStorage.getItem(key);
   } catch {
      return null;
   }
}

function storageSet(key, value) {
   try {
      localStorage.setItem(key, value);
      return true;
   } catch {
      return false;
   }
}

/** Resolves in a later task, so the page can draw in between. */
function nextTask() {
   return new Promise((r) => setTimeout(r, 0));
}

function storageRemove(key) {
   try {
      localStorage.removeItem(key);
   } catch {
      /* storage unavailable */
   }
}

class AppEngine {

   /**
    * @param canvases {{ map: HTMLCanvasElement, minimap: HTMLCanvasElement, network: HTMLCanvasElement }}
    */
   constructor(canvases) {
      this.canvases = canvases;
      this.cfg = Config.load();
      this.listeners = new Map();
      this.camera = new Camera(canvases.map);
      this.baseMap = new BaseMap({ onTrouble: () => this.toast("Base map tiles aren't loading (offline, or the tile server is busy). The roads and cars keep working.", "warn") });
      this.minimap = new Minimap(canvases.minimap);
      this.panel = null;

      this.state = "loading";
      const savedMode = storageGet(STORE.mode);
      this.mode = MODE_INFO.some((m) => m.id === savedMode) ? savedMode : "evolution";
      this.paused = false;
      this.speed = 1;
      this.speeds = [1, 2, 4, 8, 16, "max"];
      this.follow = true;
      this.pickMode = null;

      this.place = null; // {presetId?, name, region, lat, lon, radiusM, source}
      this.compact = null; // the first area's extract, loaded whole
      this.mapData = null;
      this.world = null;
      this.task = null;
      this.trainer = null;
      this.userStart = null; // {lat, lon, name?} the user put the start at
      this.userGoal = null; // {lat, lon, name?} the user put the destination at
      this.userStops = []; // [{lat, lon, name?}] stops on the way there, in order
      this.routeSeq = 0; // counts the user's changes to the route: a job for an older one doesn't apply it
      this.routeCtrl = null; // AbortController of the latest change; the next one stops its downloads
      this.routeCfg = null; // {key: value} settings a route switched, put back when it is cleared
      this.loadingWay = null; // [{lat, lon}] route whose roads are loading: #evict keeps them

      this.frame = 0;
      this.simTime = 0;
      this.perf = { fps: 0, stepsPerSec: 0, simTime: 0 };
      this.loadToken = 0;
      this.abort = null;
      this.pending = null;
      this.pendingTimer = 0;
      this.trainerFailed = false;
      this.chosen = null; // agent the user clicked on
      this.lastLead = null; // agent followed last frame (to linger on a crash)
      this.endedAt = 0;
      this.bestM = 0;
      this.pieces = new Map(); // map squares loaded: "full:ix:iy" | "main:ix:iy" -> {level, tile, compact, km, usedAt}
      this.firstKm = 0; // road in the first area (km)
      this.chunkTail = Promise.resolve(); // map-square jobs run one at a time
      this.chunkJobs = 0;
      this.bgLoad = null; // {ctrl, tiles} of the background download running: user jobs and a moved view stop it
      this.holding = false; // the grown map is being swapped in: the cars wait
      this.pendingPins = null; // {start?, goal?, stops?} saved pins ({lat, lon, name?}) beyond the first area, still loading
      this.chunkStatus = ""; // what the running job is doing, for the loading indicator
      this.chunkRetryAt = 0; // after a failed download, no new one before this (performance.now ms)
      this.camRest = { x: 0, y: 0, zoom: 0, at: 0 }; // camera pose and since when it hasn't moved
      this.farArea = false; // the view is too far from the first area to grow the map there

      this.camera.onClick((p) => this.#handleMapClick(p));
      this.camera.onFollowChange((f) => this.setFollow(f));
      this.minimap.onNavigate((p) => {
         this.camera.x = p.x;
         this.camera.y = p.y;
         this.setFollow(false);
      });
   }

   // ---- events ------------------------------------------------------------

   on(event, fn) {
      if (!this.listeners.has(event)) this.listeners.set(event, []);
      this.listeners.get(event).push(fn);
      return this;
   }

   emit(event, data) {
      for (const fn of this.listeners.get(event) || []) {
         try {
            fn(data);
         } catch (err) {
            console.error(`listener for '${event}' failed`, err);
         }
      }
   }

   toast(message, kind = "info") {
      this.emit("toast", { message, kind });
   }

   get config() {
      return this.cfg;
   }

   get theme() {
      return this.cfg.render.theme;
   }

   get themeObj() {
      return getTheme(this.cfg.render.theme);
   }

   // ---- start-up ------------------------------------------------------------

   async init() {
      this.setTheme(this.cfg.render.theme);
      this.#watchLifecycle();
      requestAnimationFrame((t) => this.#frame(t));

      let last = null;
      try {
         last = JSON.parse(storageGet(STORE.lastPlace) || "null");
      } catch {
         last = null;
      }
      if (last && last.presetId && MAP_PRESETS.some((p) => p.id === last.presetId)) await this.loadPreset(last.presetId);
      else if (last && Number.isFinite(last.lat) && Number.isFinite(last.lon)) await this.loadPlace(last, last.radiusM);
      else await this.loadPreset(DEFAULT_PRESET_ID);
   }

   #watchLifecycle() {
      document.addEventListener("visibilitychange", () => {
         if (document.visibilityState === "hidden") this.#saveBrain(true);
      });
      window.addEventListener("pagehide", () => this.#saveBrain(true));
      setInterval(() => this.#saveBrain(true), 30000);
      window.addEventListener("error", (e) => this.toast(`Error: ${e.message}`, "error"));
      window.addEventListener("unhandledrejection", (e) => this.toast(`Error: ${e.reason?.message || e.reason}`, "error"));
   }

   // ---- maps ----------------------------------------------------------------

   async loadPreset(id) {
      const preset = MAP_PRESETS.find((p) => p.id === id);
      if (!preset) return;
      await this.#load({ presetId: preset.id, name: preset.name, region: preset.region, lat: preset.lat, lon: preset.lon, radiusM: preset.radiusM, bundle: preset.bundle, countryCode: "lk" });
   }

   async loadPlace(place, radiusM) {
      await this.#load({
         presetId: null,
         name: place.name,
         region: place.region || place.displayName || "Sri Lanka",
         lat: +place.lat,
         lon: +place.lon,
         radiusM: +(radiusM || place.radiusM || this.cfg.map.radiusM),
         countryCode: place.countryCode || "lk",
      });
   }

   /**
    * Load a place as the new map.
    * @param accept {function(object): boolean=} keep the new map only if this approves its MapData; the current map carries on otherwise
    * @returns {Promise<boolean>} whether the new map is in place
    */
   async #load(place, accept) {
      const token = ++this.loadToken;
      this.abort?.abort();
      const abort = (this.abort = new AbortController());
      const stage = (text, progress) => this.emit("loading", { visible: true, text, progress });
      this.state = "loading";
      this.farArea = false;
      this.emit("state");

      try {
         stage(`Loading OpenStreetMap data for ${place.name}…`, 0.1);
         const includeService = this.cfg.map.includeService;
         let compact = null;
         let source = "bundled";
         if (place.bundle && !includeService) compact = await OsmImporter.loadBundle({ id: place.presetId, name: place.name, bundle: place.bundle });
         const key = OsmImporter.cacheKey({ lat: place.lat, lon: place.lon, radiusM: place.radiusM, includeService });
         if (!compact) {
            compact = OsmImporter.cacheGet(key);
            source = "cached";
         }
         if (!compact) {
            source = "live";
            compact = await OsmImporter.fetchCompact(
               { id: place.presetId || `${place.lat.toFixed(4)},${place.lon.toFixed(4)}`, name: place.name, lat: place.lat, lon: place.lon, radiusM: place.radiusM, includeService },
               { signal: abort.signal, onStatus: (text) => stage(text, 0.3) }
            );
            OsmImporter.cachePut(key, compact);
         }
         if (token !== this.loadToken) return false;

         stage("Building roads…", 0.55);
         await nextTask();
         const mapData = OsmImporter.buildMapData(compact, { pixelsPerMeter: this.cfg.world.pixelsPerMeter, includeService });
         if (accept && !accept(mapData)) {
            this.state = this.paused ? "paused" : "running";
            return false;
         }
         stage("Placing buildings…", 0.75);
         await nextTask();
         const world = SimulationWorld.build(mapData, this.cfg);
         stage("Routing…", 0.9);
         await nextTask();
         const task = new DrivingTask(world, this.cfg);
         task.countrySide = OsmImporter.LEFT_HAND_TRAFFIC.has(place.countryCode || "lk") ? "left" : "right";
         if (token !== this.loadToken) return false;

         this.#saveBrain(true);
         this.compact = compact;
         this.mapData = mapData;
         this.world = world;
         this.task = task;
         this.userStart = null;
         this.userGoal = null;
         this.userStops = [];
         this.pieces = new Map();
         this.firstKm = OsmImporter.roadKm(compact, includeService);
         const later = this.#restorePins(place);
         this.pendingPins = later.start || later.goal ? later : null;
         this.chunkRetryAt = 0;
         this.place = { presetId: place.presetId, name: place.name, region: place.region, lat: place.lat, lon: place.lon, radiusM: place.radiusM, countryCode: place.countryCode || "lk", source };
         this.chosen = null;
         this.lastLead = null;
         storageSet(STORE.lastPlace, JSON.stringify({ presetId: place.presetId, name: place.name, region: place.region, lat: place.lat, lon: place.lon, radiusM: place.radiusM, countryCode: this.place.countryCode }));

         this.minimap.setWorld(world, this.themeObj);
         this.camera.x = task.startPose.x;
         this.camera.y = task.startPose.y;
         this.setFollow(true);
         this.pending = null; // a restart asked of the old map is done by this one
         clearTimeout(this.pendingTimer);
         this.#startTrainer();
         this.state = this.paused ? "paused" : "running";
         this.emit("map");
         this.toast(`${place.name}: ${mapData.meta.stats.roadKm} km of road, ${mapData.meta.stats.buildings} buildings`, "success");
         // A saved start, stop or destination beyond this area: load the roads there again (instant from the cache).
         if (this.pendingPins) this.#queue(() => this.#restoreLater());
         return true;
      } catch (err) {
         if (err?.name === "AbortError" || token !== this.loadToken) return false;
         console.error(err);
         this.toast(err.message || String(err), "error");
         if (!this.world && place.presetId !== DEFAULT_PRESET_ID) {
            await this.loadPreset(DEFAULT_PRESET_ID);
            return false;
         }
         this.state = this.world ? (this.paused ? "paused" : "running") : "error";
         return false;
      } finally {
         if (token === this.loadToken) this.emit("loading", { visible: false });
         this.emit("state");
      }
   }

   // ---- trainers & brains ------------------------------------------------------

   setMode(id) {
      if (!TRAINERS[id] || id === this.mode) return;
      this.#saveBrain(true);
      this.mode = id;
      storageSet(STORE.mode, id);
      if (this.task) this.#startTrainer();
      this.emit("mode");
      this.emit("state");
   }

   #newTrainer() {
      this.trainer?.dispose();
      this.trainerFailed = false;
      this.trainer = new TRAINERS[this.mode](this.task, this.cfg, { emit: (type, data) => this.emit(type, data) });
      this.trainer.start();
      this.frame = 0;
      this.simTime = 0;
      this.bestM = 0; // farthest any car of this trainer has driven (m)
   }

   #startTrainer() {
      this.#newTrainer();
      this.#restoreBrain();
      this.emit("mode");
   }

   #storedBrain(mode) {
      const raw = storageGet(STORE.brain(mode));
      if (!raw) return null;
      try {
         return NeuralNetwork.fromJSON(JSON.parse(raw));
      } catch {
         return null;
      }
   }

   #pretrained(mode) {
      const json = typeof PRETRAINED_BRAINS !== "undefined" ? PRETRAINED_BRAINS[mode] : null;
      if (!json) return null;
      try {
         return NeuralNetwork.fromJSON(json);
      } catch {
         return null;
      }
   }

   /** Whether `net` was trained with exactly the cars' current inputs. */
   #sameInputs(net) {
      return JSON.stringify(net?.meta?.inputSpec) === JSON.stringify(this.task.inputSpec());
   }

   /**
    * The pretrained route-following champion, for evolution, hybrid and
    * showcase while the cars have exactly the inputs it was trained with
    * (the route input, with speed); else null.
    */
   #routeChampion() {
      if (!["evolution", "hybrid", "showcase"].includes(this.mode) || this.cfg.sensors.guidance !== "route") return null;
      const net = this.#pretrained("route");
      return net && this.#sameInputs(net) ? net : null;
   }

   /**
    * Saved network for this mode, else the pretrained champion, else a fresh
    * start. With the route input, a saved network not trained with exactly
    * these inputs gives way to the route champion; without it, one trained
    * with the route input (lost without it: clearRoute) gives way to the
    * mode's champion.
    */
   #restoreBrain() {
      const t = this.trainer;
      const route = this.#routeChampion();
      if (this.mode === "showcase") {
         const saved = BRAIN_MODES.map((m) => this.#storedBrain(m)).filter(Boolean)
            .sort((a, b) => String(b.meta?.createdAt).localeCompare(String(a.meta?.createdAt)));
         const pre = BRAIN_MODES.map((m) => this.#pretrained(m)).filter(Boolean);
         const first = route ? [...saved.filter((n) => this.#sameInputs(n)), route] : [];
         for (const net of [...first, ...saved, ...pre]) if (t.loadBrain(net)) return;
         return;
      }
      if (!BRAIN_MODES.includes(this.mode)) return;
      const saved = this.#storedBrain(this.mode);
      const stale = route ? !this.#sameInputs(saved) : saved?.meta?.inputSpec?.guidance === "route" && this.cfg.sensors.guidance !== "route";
      if (saved && !stale) {
         const fit = this.#fit(saved);
         if (fit && t.loadBrain(fit)) {
            if (fit !== saved) this.toast("Network adapted to the current inputs and layers — learned weights kept", "info");
            return;
         }
         this.toast("Saved network doesn't fit this mode — starting fresh", "warn");
      }
      const pre = this.#fit(route || this.#pretrained(this.mode));
      if (pre && t.loadBrain(pre)) this.toast(`Loaded the trained ${route ? "route-following " : ""}driver for Kadawatha`, "info");
   }

   /** Layer settings of the current mode's network. */
   #arch() {
      return this.mode === "rl" ? this.cfg.rl : this.cfg.net;
   }

   /**
    * `net` as the current inputs and hidden layers need it: unchanged when it
    * already fits, else resized keeping its weights; null for the wrong head.
    * The activation changes only when asked (imitation keeps its smooth one).
    */
   #fit(net, activation = net?.hidden) {
      if (!net || !this.task) return null;
      const out = net.sizes[net.sizes.length - 1];
      if (out !== (this.mode === "rl" ? DRIVE_ACTIONS.length : ACTUATORS.length)) return null;
      const { hidden } = this.#arch();
      const sizes = [this.task.inputSize(), ...hiddenLayers(hidden, net.sizes.slice(1, -1)), out];
      if (sizes.join() === net.sizes.join() && net.hidden === activation && (this.#sameInputs(net) || !net.meta?.inputSpec)) return net;
      return adaptNet(net, this.task, hidden, activation);
   }

   #saveBrain(silent) {
      if (!this.trainer || !BRAIN_MODES.includes(this.mode)) return false;
      const net = this.trainer.brain();
      if (!net) return false;
      const ok = storageSet(STORE.brain(this.mode), JSON.stringify(net.toJSON()));
      if (!silent) this.toast(ok ? "Network saved in this browser" : "Couldn't save — browser storage is unavailable or full", ok ? "success" : "error");
      return ok;
   }

   saveBrain() {
      if (!BRAIN_MODES.includes(this.mode)) {
         this.toast("This mode has no network to save", "warn");
         return;
      }
      this.#saveBrain(false);
   }

   exportBrain() {
      const net = this.trainer?.brain();
      if (!net) {
         this.toast("This mode has no network to export", "warn");
         return;
      }
      const date = new Date().toISOString().slice(0, 10);
      const place = (this.place?.name || "map").toLowerCase().replace(/[^a-z0-9]+/g, "-");
      const blob = new Blob([JSON.stringify(net.toJSON(), null, 1)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `nnac-${this.mode}-${place}-${date}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
   }

   async importBrain(file) {
      try {
         const net = NeuralNetwork.fromJSON(JSON.parse(await file.text()));
         if (!this.trainer?.loadBrain(net)) {
            throw new Error(`this network has ${net.sizes[0]} inputs and ${net.sizes[net.sizes.length - 1]} outputs; the current mode and sensors need ${this.task.inputSize()} inputs.`);
         }
         this.#saveBrain(true);
         this.toast(`Loaded ${file.name}`, "success");
      } catch (err) {
         this.toast(`Import failed: ${err.message}`, "error");
      }
      this.emit("state");
   }

   /**
    * Start this mode again from its pretrained Kadawatha champion (the route
    * champion when it fits, see #routeChampion), fitted to the current inputs
    * and layers; the saved brain is replaced.
    */
   loadPretrained() {
      if (!this.task || !BRAIN_MODES.includes(this.mode)) {
         this.toast("This mode has no network", "warn");
         return;
      }
      const route = this.#routeChampion();
      const net = this.#fit(route || this.#pretrained(this.mode));
      if (!net) {
         this.toast("No pretrained network fits this mode", "warn");
         return;
      }
      this.#newTrainer();
      if (this.trainer.loadBrain(net)) {
         this.#saveBrain(true);
         this.toast(`Loaded the trained ${route ? "route-following " : ""}driver for Kadawatha`, "success");
      }
      this.emit("state");
   }

   /** Fresh random weights for this mode, keeping the current inputs and layers; the saved brain is forgotten. */
   startFresh() {
      if (!this.task || !BRAIN_MODES.includes(this.mode)) {
         this.toast("This mode has no network", "warn");
         return;
      }
      storageRemove(STORE.brain(this.mode));
      this.#newTrainer();
      const net = this.trainer.brain?.();
      this.toast(net ? `Started fresh: a ${net.sizes.join("-")} network with random weights` : "Started fresh", "info");
      this.emit("state");
   }

   /** Back to the Milestone 1 design (inputs, layers, activation) with fresh random weights. */
   resetBrain() {
      storageRemove(STORE.brain(this.mode));
      const group = this.mode === "rl" ? "rl" : "net";
      const defaults = Config.defaults();
      for (const key of ["sensors.rays", "sensors.spreadDeg", "sensors.rangeM", "sensors.speed", "sensors.guidance", `${group}.hidden`, `${group}.activation`]) {
         Config.set(this.cfg, key, Config.get(defaults, key));
      }
      Config.save(this.cfg);
      this.emit("config");
      if (!this.task) return;
      this.#newTrainer();
      const net = this.trainer.brain?.();
      this.toast(net ? `Network reset to the Milestone 1 design: ${net.sizes.join("-")}, ${net.hidden} units, random weights` : "Network reset", "info");
      this.emit("state");
   }

   setArchitecture(hiddenCsv, activation) {
      if (!Config.parseLayers(hiddenCsv)) {
         this.toast("Hidden layers must look like 12,10 (1–6 layers of 1–256 neurons)", "warn");
         return;
      }
      if (this.mode === "rl" && activation === "step") {
         this.toast("Deep RL needs a smooth activation — choose ReLU, tanh or sigmoid", "warn");
         return;
      }
      const group = this.mode === "rl" ? "rl" : "net";
      const old = BRAIN_MODES.includes(this.mode) ? this.trainer?.brain() : null;
      Config.set(this.cfg, `${group}.hidden`, hiddenCsv);
      Config.set(this.cfg, `${group}.activation`, activation);
      Config.save(this.cfg);
      if (this.task && BRAIN_MODES.includes(this.mode)) {
         this.#newTrainer();
         const fit = this.#fit(old, activation);
         if (fit) this.trainer.loadBrain(fit);
         this.#saveBrain(true);
      }
      this.emit("config");
      this.emit("state");
      this.toast(`Network is now ${this.task?.inputSize() ?? "?"}-${hiddenCsv}-${this.mode === "rl" ? DRIVE_ACTIONS.length : ACTUATORS.length} (${activation}); learned weights kept`, "success");
   }

   command(id, arg) {
      if (id === "randomGoal") {
         if (!this.task) return;
         this.#pinAction("goal");
         this.task.randomizeGoal();
         this.#placePin("goal", this.mapData.unproject(this.task.goal.x, this.task.goal.y));
         return;
      }
      this.trainer?.command(id, arg);
      this.emit("state");
   }

   // ---- time & camera ------------------------------------------------------------

   togglePause() {
      this.paused = !this.paused;
      if (this.world) this.state = this.paused ? "paused" : "running";
      this.emit("state");
   }

   setSpeed(v) {
      if (this.speeds.includes(v)) this.speed = v;
      this.emit("state");
   }

   stepOnce() {
      if (!this.trainer) return;
      this.paused = true;
      this.state = "paused";
      this.#advance(1);
      this.emit("state");
   }

   setFollow(on) {
      this.follow = !!on;
      this.camera.follow = this.follow;
      this.emit("state");
   }

   zoomBy(f) {
      this.camera.zoomBy(f);
   }

   setPickMode(kind) {
      this.pickMode = kind === "start" || kind === "goal" ? kind : null;
      this.emit("state");
   }

   #handleMapClick(p) {
      if (this.pickMode) this.#pinAt(this.pickMode, p);
   }

   /** Put the start at world point p, anywhere; see #pinAt. */
   setStartAt(p) {
      return this.#pinAt("start", p);
   }

   /**
    * Put the start or destination at world point p, anywhere. Where the map
    * has no road within PIN_REACH_M yet, the roads there load first (#reach),
    * or, beyond VIEW_REACH_M from the first area, a new map around p does.
    * Nothing is placed, and a toast says so, when there is no road near p,
    * or when the user changed the route again meanwhile.
    * @param kind {"start"|"goal"}
    * @param p {{x: number, y: number}}
    * @returns {Promise<void>}
    */
   #pinAt(kind, p) {
      if (!this.task) return Promise.resolve();
      const { seq, ctrl } = this.#pinAction(kind);
      this.pickMode = null;
      this.emit("state");
      const g = this.mapData.unproject(p.x, p.y);
      const put = () => {
         if (seq === this.routeSeq) this.#placePin(kind, g);
      };
      const noRoad = () => this.toast("No drivable road near that point", "warn");
      if (this.#roadNear(this.mapData, g)) return Promise.resolve(put());
      return this.#userJob(async () => {
         if (seq !== this.routeSeq) return;
         try {
            if (OsmImporter.distanceM(this.compact.center, g) > VIEW_REACH_M) {
               const place = { presetId: null, name: "Selected point", region: "Picked on the map", lat: g.lat, lon: g.lon, radiusM: this.cfg.map.radiusM, countryCode: this.place?.countryCode || "lk" };
               const hasRoad = (mapData) => {
                  const ok = this.#roadNear(mapData, g);
                  if (!ok) noRoad();
                  return ok;
               };
               if (!(await this.#load(place, hasRoad))) return;
            } else {
               const reached = await this.#reach(kind, g, ctrl.signal);
               if (reached === false) noRoad();
               if (!reached) return;
            }
            put();
         } catch (err) {
            if (err?.name !== "AbortError") this.toast(`Couldn't load the roads there: ${err.message}`, "error");
         }
      });
   }

   /**
    * The user changed the route: jobs for older changes won't apply theirs,
    * and their downloads stop.
    * @returns {{seq: number, ctrl: AbortController}} for the job of this change
    */
   #routeAction() {
      this.routeCtrl?.abort();
      this.routeCtrl = new AbortController();
      return { seq: ++this.routeSeq, ctrl: this.routeCtrl };
   }

   /** #routeAction for a start or destination pin; it wins over the saved one still loading (a destination over its stops too). */
   #pinAction(kind) {
      if (this.pendingPins) {
         delete this.pendingPins[kind];
         if (kind === "goal") delete this.pendingPins.stops;
      }
      return this.#routeAction();
   }

   /** Whether a road of `mapData` passes within PIN_REACH_M of {lat, lon}. */
   #roadNear(mapData, g) {
      const p = mapData.project(g.lat, g.lon), r = PIN_REACH_M * mapData.meta.pixelsPerMeter;
      return mapData.graph.segments.some((s) => s.distanceToGeoPoint(p) <= r);
   }

   /** Put the start (the route's stops stay) or the destination (a route without stops) at g ({lat, lon}). */
   #placePin(kind, g) {
      if (!this.task) return;
      if (kind === "start") {
         this.userStart = g;
      } else {
         this.userGoal = g;
         this.userStops = [];
      }
      this.#applyPins();
      const fixed = this.#routeSettings({ "episode.goalMode": "fixed" }).length ? "; it no longer changes each generation" : "";
      if (kind === "start") this.toast(`Start moved${fixed}`, "success");
      else if (this.cfg.episode.task === "destination") this.toast(`Destination set${fixed}`, "success");
      else this.toast(`Destination set${fixed} — the teacher drives there. Choose the 'Reach a destination' task to score cars by it.`, "success");
      this.#restartRuns();
   }

   /** Put the user's start, stops and destination into the task, projected with the current map. */
   #applyPins() {
      const xy = (g) => ({ ...this.mapData.project(g.lat, g.lon), name: g.name });
      if (this.userStart) this.task.setStart(xy(this.userStart));
      if (this.userGoal) this.task.setGoal(xy(this.userGoal), this.userStops.map(xy));
   }

   /**
    * Switch settings a user route needs, remembering what they were so
    * clearRoute can put them back.
    * @param values {object} key -> value
    * @returns {string[]} the keys that changed
    */
   #routeSettings(values) {
      const changed = Object.keys(values).filter((key) => Config.get(this.cfg, key) !== values[key]);
      if (!changed.length) return changed;
      this.routeCfg ??= {};
      for (const key of changed) {
         if (!(key in this.routeCfg)) this.routeCfg[key] = Config.get(this.cfg, key);
         Config.set(this.cfg, key, values[key]);
      }
      Config.save(this.cfg);
      this.emit("config");
      return changed;
   }

   /** After the start, stops or destination changed: save them and start the runs again, with the same network. */
   #restartRuns() {
      this.pickMode = null;
      this.#savePins();
      this.#saveBrain(true);
      this.#startTrainer();
      this.emit("map");
      this.emit("state");
   }

   /**
    * Forget the user's route (start, stops, destination) for this place and
    * go back to the defaults, with the settings the route switched (unless
    * the user has changed them since). A route still loading won't apply.
    */
   clearRoute() {
      if (!this.task) return;
      this.#forgetRoute();
      if (this.routeCfg) {
         for (const [key, value] of Object.entries(this.routeCfg)) Config.set(this.cfg, key, value);
         this.routeCfg = null;
         Config.save(this.cfg);
         this.emit("config");
      }
      const restart = () => {
         this.pending = "restart";
         this.#applyPending();
      };
      // Settings (maybe the inputs) already changed under the running cars: hold them until the restart.
      this.pending = "restart";
      // A start on roads that don't join the first area's took the map there: back to the first area's roads.
      if (this.#roadNear(this.mapData, this.compact.center)) restart();
      else {
         // Also when the job is dropped (another map was asked for): a failed load leaves this map, and its cars held.
         this.#userJob(async () => {
            const mapData = await this.#build(this.compact.center);
            if (mapData) await this.#commit(mapData);
         }).finally(restart);
      }
      this.toast("Start and destination reset", "info");
   }

   /** Forget the user's start, stops and destination, saved ones too; the runs carry on until the next restart. */
   #forgetRoute() {
      this.#routeAction();
      this.userStart = null;
      this.userGoal = null;
      this.userStops = [];
      this.pendingPins = null;
      this.#savePins();
   }

   #pinKey(place) {
      return place.presetId || `${(+place.lat).toFixed(4)},${(+place.lon).toFixed(4)}`;
   }

   #readPins() {
      try {
         const all = JSON.parse(storageGet(STORE.pins) || "{}");
         return all && typeof all === "object" ? all : {};
      } catch {
         return {};
      }
   }

   /**
    * Pins are stored as latitude/longitude so they survive scale changes and
    * map growth. Saved pins still loading (pendingPins) keep their place.
    */
   #savePins() {
      if (!this.mapData || !this.place) return;
      const all = this.#readPins();
      const key = this.#pinKey(this.place);
      const pend = this.pendingPins || {};
      const start = this.userStart || pend.start;
      const goal = this.userGoal || pend.goal;
      const stops = this.userGoal ? this.userStops : (goal && pend.stops) || [];
      const at = (g) => g && { lat: g.lat, lon: g.lon };
      if (start || goal) all[key] = { start: at(start), startName: start?.name, goal: at(goal), goalName: goal?.name, stops: stops.map((g) => ({ ...at(g), name: g.name })), routeCfg: this.routeCfg || undefined };
      else delete all[key];
      storageSet(STORE.pins, JSON.stringify(all));
   }

   /**
    * Put back this place's saved start, stops and destination (older saves
    * have no stops); those with no road of the first area near them are left
    * for #restoreLater, a destination together with its stops.
    * @returns {{start?: object, goal?: object, stops?: object[]}} pins ({lat, lon, name?}) still to place
    */
   #restorePins(place) {
      const saved = this.#readPins()[this.#pinKey(place)] || {};
      // Settings the saved route switched, so clearing it after a reload puts them back.
      const cfg = saved.routeCfg && typeof saved.routeCfg === "object" ? Object.entries(saved.routeCfg).filter(([key]) => Config.field(key)) : [];
      this.routeCfg = cfg.length ? Object.fromEntries(cfg) : null;
      const geo = (g, name) => (g && Number.isFinite(g.lat) && Number.isFinite(g.lon) ? { lat: g.lat, lon: g.lon, name: typeof name === "string" && name ? name : undefined } : null);
      const start = geo(saved.start, saved.startName), goal = geo(saved.goal, saved.goalName);
      const stops = goal && Array.isArray(saved.stops) ? saved.stops.map((g) => geo(g, g?.name)).filter(Boolean) : [];
      const near = (g) => this.#roadNear(this.mapData, g);
      const later = {};
      if (start && near(start)) this.userStart = start;
      else if (start) later.start = start;
      if (goal && [...stops, goal].every(near)) {
         this.userGoal = goal;
         this.userStops = stops;
      } else if (goal) {
         Object.assign(later, { goal, stops });
      }
      this.#applyPins();
      return later;
   }

   /**
    * Load the roads for the saved pins beyond the first area and put them
    * back quietly: no toasts, one restart of the runs. A pin the user sets
    * meanwhile wins over the saved one.
    */
   async #restoreLater() {
      const token = this.loadToken, saved = this.pendingPins || {};
      const still = (kind) => saved[kind] && this.pendingPins?.[kind] === saved[kind];
      const found = {};
      try {
         if (still("start")) {
            const reached = await this.#reach("start", saved.start);
            if (reached === null) return;
            if (reached) found.start = saved.start;
            else this.toast("No drivable road near your saved start", "warn");
         }
         if (still("goal")) {
            // The destination's roads have to reach the saved start, placed after both load.
            const way = [found.start || this.mapData.unproject(this.task.start.x, this.task.start.y), ...saved.stops, saved.goal];
            const missed = await this.#loadLegs(way, "Loading roads there…");
            if (missed === null) return;
            if (missed.includes(way.length - 1)) this.toast("No drivable road near your saved destination", "warn");
            else found.goal = saved.goal;
         }
      } catch (err) {
         if (err?.name !== "AbortError") this.toast(`Couldn't load the roads for your saved start or destination: ${err.message}`, "warn");
      }
      if (token !== this.loadToken) return;
      let moved = false;
      if (found.start && still("start")) {
         this.userStart = found.start;
         moved = true;
      }
      if (found.goal && still("goal")) {
         this.userGoal = found.goal;
         this.userStops = saved.stops;
         moved = true;
      }
      this.pendingPins = null;
      if (!moved) return;
      this.#applyPins();
      // The runs start again from the restored pins, with the network they had.
      const net = this.trainer?.brain?.() || null;
      this.#newTrainer();
      if (net) this.trainer.loadBrain(net);
      this.emit("map");
      this.emit("state");
   }

   /** Follow the car nearest to a clicked point. @returns {boolean} whether one was close enough */
   selectAgentAt(p) {
      const agents = this.trainer?.agents || [];
      const reach = Math.max(40, 24 / this.camera.zoom);
      let best = null;
      let bestD = reach;
      for (const a of agents) {
         const d = Math.hypot(a.vehicle.x - p.x, a.vehicle.y - p.y);
         if (a.vehicle.alive && d < bestD) {
            bestD = d;
            best = a;
         }
      }
      if (!best) return false;
      this.chosen = best;
      this.endedAt = 0;
      this.setFollow(true);
      return true;
   }

   setTheme(name) {
      Config.set(this.cfg, "render.theme", name);
      Config.save(this.cfg);
      document.documentElement.dataset.theme = this.cfg.render.theme;
      if (this.world) this.minimap.setWorld(this.world, this.themeObj);
      this.emit("config");
      this.emit("state");
   }

   // ---- settings ------------------------------------------------------------------

   setConfig(key, value) {
      const f = Config.field(key);
      Config.set(this.cfg, key, value);
      Config.save(this.cfg);
      if (this.routeCfg && key in this.routeCfg) {
         delete this.routeCfg[key]; // the user's choice now: clearing the route keeps it
         this.#savePins();
      }
      if (key === "render.theme") return this.setTheme(this.cfg.render.theme);
      // A new route each generation replaces the user's (the restart below applies it).
      if (key === "episode.goalMode" && this.cfg.episode.goalMode !== "fixed" && (this.userStart || this.userGoal)) {
         this.#forgetRoute();
         this.toast("Your start and destination are cleared: each generation now gets a new route", "info");
      }
      // Speed limits also choose between the fastest and the shortest legs, so the user's route is placed again.
      const relegs = key === "world.speedLimits" && this.userGoal;
      if ((!f || f.apply === "live") && !relegs) this.task?.refreshParams();
      else this.#schedule(relegs ? "restart" : f.apply);
      this.emit("config");
   }

   resetConfig() {
      this.cfg = Config.defaults();
      this.routeCfg = null;
      Config.save(this.cfg);
      this.setTheme(this.cfg.render.theme);
      this.#schedule("reload");
      this.toast("Every setting is back to its default", "info");
   }

   /** Debounce heavy changes so dragging a slider doesn't rebuild on every tick. */
   #schedule(kind) {
      const order = { restart: 1, rebuild: 2, reload: 3 };
      if (!this.pending || order[kind] > order[this.pending]) this.pending = kind;
      clearTimeout(this.pendingTimer);
      this.pendingTimer = setTimeout(() => this.#applyPending(), 400);
   }

   #applyPending() {
      const kind = this.pending;
      this.pending = null;
      if (!this.world || !this.place) return;
      if (kind === "reload") {
         const p = this.place;
         const preset = MAP_PRESETS.find((x) => x.id === p.presetId);
         if (preset && this.cfg.map.radiusM === preset.radiusM) this.loadPreset(p.presetId);
         else this.loadPlace(p, this.cfg.map.radiusM);
         return;
      }
      this.#saveBrain(true);
      if (kind === "rebuild") {
         this.mapData = this.#buildMap();
         this.world = SimulationWorld.build(this.mapData, this.cfg);
         this.minimap.setWorld(this.world, this.themeObj);
      }
      const side = this.task?.countrySide;
      this.task = new DrivingTask(this.world, this.cfg);
      if (side) this.task.countrySide = side;
      this.#applyPins();
      this.#startTrainer();
      this.emit("map");
      this.emit("state");
   }

   // ---- loop ------------------------------------------------------------------------

   #advance(steps) {
      try {
         for (let i = 0; i < steps; i++) {
            this.trainer.step();
            this.frame++;
         }
         this.simTime = this.frame / 60;
      } catch (err) {
         console.error(err);
         if (!this.trainerFailed) this.toast(`Simulation stopped: ${err.message}`, "error");
         this.trainerFailed = true;
         this.paused = true;
         this.state = "paused";
         this.emit("state");
      }
   }

   #frame(now) {
      requestAnimationFrame((t) => this.#frame(t));
      const p = (this._perf ??= { last: now, frames: 0, steps: 0, lastUi: 0, lastMini: 0, lastNet: 0 });
      p.frames++;

      // A pending restart means the settings already changed under the running trainer: hold until it applies
      // (and while a grown map is swapped in).
      if (this.trainer && !this.paused && this.state !== "loading" && !this.pending && !this.holding) {
         const before = this.frame;
         if (this.speed === "max") {
            const t0 = performance.now();
            do this.#advance(1);
            while (performance.now() - t0 < 12 && !this.paused);
         } else {
            this.#advance(this.speed);
         }
         p.steps += this.frame - before;
      }
      if (now - p.last >= 500) {
         const s = (now - p.last) / 1000;
         this.perf = { fps: Math.round(p.frames / s), stepsPerSec: Math.round(p.steps / s), simTime: this.simTime };
         p.frames = 0;
         p.steps = 0;
         p.last = now;
      }

      this.#render();
      if (now - p.lastMini > 100) {
         p.lastMini = now;
         this.#renderMinimap();
      }
      if (now - p.lastNet > 33 && this.panel?.activeTab === "network") {
         p.lastNet = now;
         this.#renderNetwork();
      }
      if (now - p.lastUi > 100 && this.panel) {
         p.lastUi = now;
         this.panel.update(this.snapshot());
      }
   }

   /**
    * The agent the camera follows: the car the user picked while it runs,
    * otherwise the trainer's lead. When the followed car's run ends the view
    * stays on it for a moment, so it doesn't seem to vanish.
    */
   #followedAgent() {
      const agents = this.trainer?.agents || [];
      const now = performance.now();
      const linger = (agent) => {
         if (!this.endedAt) this.endedAt = now;
         return now - this.endedAt < 1200 ? agent : null;
      };
      if (this.chosen) {
         if (agents.includes(this.chosen) && this.chosen.vehicle.alive) return this.chosen;
         const held = linger(this.chosen);
         if (held) return held;
         this.chosen = null;
         this.endedAt = 0;
      }
      const lead = this.trainer?.lead || null;
      if (this.lastLead && this.lastLead !== lead && !this.lastLead.vehicle.alive) {
         const held = linger(this.lastLead);
         if (held) return held;
      }
      this.lastLead = lead;
      this.endedAt = 0;
      return lead;
   }

   get leadVehicle() {
      return this.#followedAgent()?.vehicle || null;
   }

   #showGoal() {
      return this.cfg.episode.task === "destination" || ["imitation", "hybrid", "autopilot"].includes(this.mode);
   }

   #render() {
      const cam = this.camera;
      const ctx = this.canvases.map.getContext("2d");
      cam.resize();
      const lead = this.leadVehicle;
      this.#chunkTick(lead);
      if (this.follow && lead) {
         // Snap when the car has run out of the middle of the view (high speed, new leader), else ease.
         const v = cam.viewRect();
         const far = Math.abs(lead.x - cam.x) > (v.maxX - v.minX) * 0.3 || Math.abs(lead.y - cam.y) > (v.maxY - v.minY) * 0.3;
         if (far) {
            cam.x = lead.x;
            cam.y = lead.y;
         } else {
            cam.followTo(lead, 0.25);
         }
      }
      const theme = this.themeObj;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = theme.land;
      ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      if (!this.world) return;

      const proj = this.mapData.meta.projection;
      cam.fitWorld(360 * proj.ky);
      const { basemap, cartoKey } = this.cfg.map;
      // The key typed in Settings wins; a host may also inject one as window.NNAC_CARTO_KEY
      // (e.g. Netlify snippet injection), which keeps it out of the public repository.
      const key = cartoKey || (typeof window !== "undefined" && window.NNAC_CARTO_KEY) || "";
      const tiles = this.baseMap.draw(ctx, cam, proj, { source: basemap, dark: theme.name === "dark", key });

      cam.apply(ctx);
      const view = cam.viewRect();
      const r = this.cfg.render;
      const agents = this.trainer?.agents || [];
      if ((view.maxX - view.minX) / this.world.ppm > DETAIL_VIEW_M) {
         // Base map off: the loaded roads as hairlines, so a wide view isn't empty.
         if (!tiles) this.#drawRoadLines(ctx, view, theme);
         this.task.draw(ctx, theme, { zoom: view.zoom, showRoute: r.showRoute, lead, showGoal: this.#showGoal() });
         this.#drawDots(ctx, agents, lead, theme);
         return;
      }
      // The land (and base map) is painted already, so the world's own land fill is left out.
      this.world.draw(ctx, view, { ...theme, land: "transparent" }, {
         buildings3d: r.buildings3d,
         labels: r.showLabels,
         borders: r.showBorders,
         lanes: this.task.side !== "none",
         boundary: r.showBoundary && !this.pieces.size, // a grown map has no single edge
      });
      if (r.showCrashes && this.task.crashes.length) {
         ctx.fillStyle = theme.crash;
         const rad = 0.8 * this.world.ppm; // small marks: the crash map sits on the road surface
         ctx.beginPath();
         for (const c of this.task.crashes) {
            if (c.x < view.minX || c.x > view.maxX || c.y < view.minY || c.y > view.maxY) continue;
            ctx.moveTo(c.x + rad, c.y);
            ctx.arc(c.x, c.y, rad, 0, Math.PI * 2);
         }
         ctx.fill();
      }
      this.task.draw(ctx, theme, { zoom: view.zoom, showRoute: r.showRoute, lead, showGoal: this.#showGoal() });

      const inView = (v) => v.x > view.minX - 60 && v.x < view.maxX + 60 && v.y > view.minY - 60 && v.y < view.maxY + 60;
      if (r.showDead) {
         let drawn = 0;
         for (const a of agents) {
            if (!a.vehicle.alive && drawn < 200 && inView(a.vehicle)) {
               a.vehicle.draw(ctx, theme);
               drawn++;
            }
         }
      }
      for (const a of agents) {
         if (a.vehicle.alive && a.vehicle !== lead && inView(a.vehicle)) a.vehicle.draw(ctx, theme);
      }
      if (lead) lead.draw(ctx, theme, { isLead: true, showSensors: r.showSensors });
   }

   /** Every loaded road as one screen pixel wide line (wide views without a base map). */
   #drawRoadLines(ctx, view, theme) {
      ctx.strokeStyle = theme.minimapRoad;
      ctx.lineWidth = 1 / view.zoom;
      ctx.beginPath();
      for (const s of this.world.roadSegments) {
         ctx.moveTo(s.p1.x, s.p1.y);
         ctx.lineTo(s.p2.x, s.p2.y);
      }
      ctx.stroke();
   }

   /** Wide views: running cars as dots of a fixed screen size, the followed car larger with a ring. */
   #drawDots(ctx, agents, lead, theme) {
      const cam = this.camera;
      ctx.setTransform(cam.dpr, 0, 0, cam.dpr, 0, 0);
      ctx.fillStyle = theme.agentAlive;
      ctx.beginPath();
      for (const a of agents) {
         if (!a.vehicle.alive || a.vehicle === lead) continue;
         const p = cam.worldToScreen(a.vehicle);
         ctx.moveTo(p.x + 3, p.y);
         ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
      }
      ctx.fill();
      if (!lead) return;
      const p = cam.worldToScreen(lead);
      ctx.beginPath();
      ctx.arc(p.x, p.y, 6, 0, Math.PI * 2);
      ctx.fillStyle = theme.lead;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#ffffff";
      ctx.stroke();
   }

   #renderMinimap() {
      if (!this.world) return;
      const lead = this.leadVehicle;
      this.minimap.draw({
         agents: (this.trainer?.agents || []).map((a) => ({ x: a.vehicle.x, y: a.vehicle.y, alive: a.vehicle.alive })),
         lead: lead ? { x: lead.x, y: lead.y } : null,
         start: this.task.start,
         goal: this.#showGoal() ? this.task.goal : null,
         stops: this.#showGoal() ? this.task.stops : [],
         viewRect: this.camera.viewRect(),
         theme: this.themeObj,
      });
   }

   /** Live network of the lead car; every input and output label carries its current value. */
   #renderNetwork() {
      const ctx = this.canvases.network.getContext("2d");
      const net = this.trainer?.leadNet?.() || null;
      if (!net) {
         NetworkView.draw(ctx, null, this.themeObj, {});
         return;
      }
      const lead = this.leadVehicle;
      const s = this.cfg.sensors;
      const names = [];
      for (let i = 0; i < s.rays; i++) {
         const off = (s.rays > 1 ? i / (s.rays - 1) - 0.5 : 0) * s.spreadDeg;
         const deg = Math.sign(off) * Math.round(Math.abs(off)); // symmetric: L23° and R23°, not L22° and R23°
         names.push(`S${i + 1} ${deg < 0 ? "L" : deg > 0 ? "R" : ""}${Math.abs(deg)}°`);
      }
      if (s.speed) names.push("Speed");
      if (s.guidance === "route") names.push("Route sin", "Route cos", "Turn ahead");
      if (s.guidance === "compass") names.push("Goal sin", "Goal cos", "Goal dist");
      const input = net.a[0];
      const out = net.a[net.a.length - 1];
      const inputLabels = names.map((n, i) => `${n}  ${fmt(input[i], 2)}`);

      let outputLabels, highlight;
      if (netHead(net) === "q7") {
         outputLabels = DRIVE_ACTIONS.map((d, i) => `${d.label} ${d.name}  ${fmt(out[i], 2)}`);
         highlight = lead && lead.action >= 0 ? lead.action : NeuralNetwork.argmax(out);
      } else {
         outputLabels = ACTUATORS.map((d, i) => `${d.label} ${d.short}  ${Math.round(100 / (1 + Math.exp(-out[i])))}%`);
         const c = lead?.controls;
         highlight = c ? ACTUATORS.map((d, i) => (c[d.id] ? i : -1)).filter((i) => i >= 0) : [];
      }
      NetworkView.draw(ctx, net, this.themeObj, { inputLabels, outputLabels, highlight });
   }

   // ---- snapshot for the UI -----------------------------------------------------------

   snapshot() {
      const net = this.trainer?.brain?.() || null;
      return {
         state: this.state,
         mode: this.mode,
         modes: MODE_INFO,
         task: this.cfg.episode.task,
         paused: this.paused,
         speed: this.speed,
         speeds: this.speeds,
         follow: this.follow,
         pickMode: this.pickMode,
         theme: this.cfg.render.theme,
         map: this.place
            ? { name: this.place.name, region: this.place.region, source: this.place.source, presetId: this.place.presetId, radiusM: this.place.radiusM, stats: this.mapData?.meta?.stats }
            : { name: "Loading…", region: "", source: null, stats: null },
         stats: this.trainer?.stats() || [],
         series: this.trainer?.series() || [],
         actions: this.trainer?.actions() || [],
         brain: net
            ? { sizes: net.sizes, params: net.paramCount(), trainedBy: net.meta?.trainedBy || this.trainer.label, activation: net.hidden }
            : null,
         perf: { fps: this.perf.fps, stepsPerSec: this.perf.stepsPerSec, simTime: Math.round(this.simTime) },
         lead: this.#leadInfo(),
         cars: { alive: (this.trainer?.agents || []).filter((a) => a.vehicle.alive).length, total: this.trainer?.agents?.length || 0 },
         insights: this.#insights(),
         mapNote: this.#mapNote(),
         chunks: this.chunkStatus || null,
         farArea: this.farArea,
      };
   }

   #leadInfo() {
      const agent = this.#followedAgent();
      if (!agent) return null;
      const v = agent.vehicle, t = agent.tracker;
      const seg = t.segHint >= 0 ? this.world.graph.segments[t.segHint] : null;
      for (const a of this.trainer?.agents || []) this.bestM = Math.max(this.bestM, a.tracker.peakProgress / this.world.ppm);
      return {
         speedKmh: Math.round(v.speedKmh()),
         progressM: Math.round(t.peakProgress / this.world.ppm),
         alive: v.alive,
         cause: v.cause,
         laneSide: this.task.side === "none" ? null : t.wrongSideShare > 0.5 ? "wrong" : "correct",
         chosen: agent === this.chosen,
         limitKmh: this.cfg.world.speedLimits && seg ? seg.speedLimitKmh ?? null : null,
         bestM: Math.round(this.bestM),
         routeM: this.task.legs?.length ? this.task.legs.reduce((s, l) => s + (Number.isFinite(l.px) ? l.px : 0), 0) / this.world.ppm : null, // length of the route the car is on
         road: seg ? { kind: roadKind(seg), ref: seg.ref || "", name: seg.name || "", bridge: (seg.osmLevel ?? seg.level ?? 0) > 0, tunnel: (seg.osmLevel ?? seg.level ?? 0) < 0 } : null,
      };
   }

   #mapNote() {
      if (!this.place || !this.mapData) return null;
      if (this.chunkStatus) return this.chunkStatus;
      const km = (this.compact.radiusM * 1.2 / 1000).toFixed(1);
      const fixed = this.mapData.meta.stats.repairedJunctions;
      const count = { full: 0, main: 0 };
      for (const p of this.pieces.values()) count[p.level]++;
      const squares = [count.full && `${count.full} full-detail`, count.main && `${count.main} main-road`].filter(Boolean).join(" and ");
      let note = `Roads are loaded up to ${km} km from the centre` + (squares ? `, plus ${squares} map square${count.full + count.main > 1 ? "s" : ""}` : "") + ".";
      const stops = this.userStops.length;
      if (this.userGoal?.name) note += ` Trip to ${this.userGoal.name}${stops ? ` with ${stops} stop${stops > 1 ? "s" : ""}` : ""}.`;
      note += this.cfg.map.autoExtend ? " More roads load where you look or drive (needs internet)." : " Runs end where roads leave the loaded area.";
      if (fixed) note += ` ${fixed} unjoined OpenStreetMap junctions were repaired.`;
      return note;
   }

   /** Plain-language observations with one-click fixes. */
   #insights() {
      const out = [];
      const cfg = this.cfg, task = this.task, t = this.trainer;
      if (!task || !t) return out;
      if (cfg.episode.task === "destination" && cfg.sensors.guidance === "none") {
         out.push({ kind: "warn", text: "Destination task, but the cars cannot sense where the destination is.", action: { label: "Give them the best route", key: "sensors.guidance", value: "route" } });
      }
      if (cfg.world.drivingSide === "none") {
         const side = task.countrySide;
         const where = this.place?.countryCode === "lk" ? "Sri Lanka" : "This country";
         out.push({ kind: "tip", text: `${where} drives on the ${side}. Lane driving makes the teacher and the route input keep to that side.`, action: { label: `Drive on the ${side}`, key: "world.drivingSide", value: "auto" } });
      }
      const ends = task.ends.slice(-100);
      if (ends.length >= 30) {
         const share = (c) => ends.filter((x) => x === c).length / ends.length;
         const crash = share("collision"), stuck = share("stall") + share("lost") + share("reverse") + share("oscillation"), late = share("timeout");
         if (crash > 0.7 && !cfg.sensors.speed) {
            out.push({ kind: "tip", text: `${pct(crash)} of runs end in a collision. A speed input lets networks learn to slow down for bends (the network keeps what it has learned).`, action: { label: "Add the speed input", key: "sensors.speed", value: true } });
         }
         if (stuck > 0.4 && !cfg.episode.recovery) {
            out.push({ kind: "tip", text: `${pct(stuck)} of runs end by stalling or reversing, often after a missed turn.`, action: { label: "Allow missed-turn recovery", key: "episode.recovery", value: true } });
         }
         if (late > 0.3 && cfg.episode.maxSeconds > 0) {
            out.push({ kind: "info", text: `${pct(late)} of runs hit the ${cfg.episode.maxSeconds} s time limit.`, action: { label: "Unlimited time", key: "episode.maxSeconds", value: 0 } });
         }
      }
      if (t.id === "evolution" && t.history?.length >= 6) {
         const h = t.history;
         const now = h[h.length - 1].best, before = h[h.length - 6].best;
         if (now > before * 1.02) out.push({ kind: "success", text: `Best fitness up ${Math.round((now / Math.max(1, before) - 1) * 100)}% over the last 5 generations.` });
         else if (cfg.episode.goalMode === "fixed") out.push({ kind: "info", text: `No new best for ${t.stale || 5}+ generations: the cars may have learned this one road. A new route every generation trains them to drive anywhere.`, action: { label: "New route each generation", key: "episode.goalMode", value: "random" } });
         else out.push({ kind: "info", text: `No new best for ${t.stale || 5}+ generations; mutation strength σ is now ${fmt(t.sigma, 2)}.` });
      }
      if (t.id === "rl" && t.epsilon > 0.5) out.push({ kind: "info", text: `DQN is still exploring (ε = ${fmt(t.epsilon, 2)}); returns rise as ε falls.` });
      if (t.id === "imitation" && t.phase === "evaluate") {
         const s = t.studentProgress(), q = t.teacherProgress();
         if (Number.isFinite(s) && Number.isFinite(q)) out.push({ kind: "success", text: `Student drives ${fmt(s)} m per run on its own; the teacher drives ${fmt(q)} m.` });
      }
      return out.slice(0, 4);
   }

   // ---- growing the map ------------------------------------------------------------
   //
   // The first area is loaded whole. Beyond it the map grows in fixed squares
   // (OsmImporter.TILE_DEG, ~2.8 km), like a web map: full detail around the
   // followed car, around a start or destination put beyond the loaded roads
   // and, once the camera rests, for what the view shows; main roads along
   // trips and from the start to those places, so new streets join the roads
   // the cars are on. Squares are cached (IndexedDB), merged with the first
   // area and swapped into the running world without a restart.

   /** Lat/lon box {s, w, n, e} of a world-pixel rectangle. */
   #geoBox(minX, minY, maxX, maxY) {
      const nw = this.mapData.unproject(minX, minY), se = this.mapData.unproject(maxX, maxY);
      return { s: se.lat, w: nw.lon, n: nw.lat, e: se.lon };
   }

   /**
    * Whether square t still has to be loaded at `level` (a full-detail square
    * has the main roads too): not loaded, and its part inside `box` reaches
    * beyond the first area. A loaded square is marked as needed now.
    */
   #needs(t, level, box = OsmImporter.tileBox(t)) {
      const piece = this.pieces.get(OsmImporter.tileKey(t, "full")) || (level === "main" ? this.pieces.get(OsmImporter.tileKey(t, "main")) : null);
      if (piece) {
         piece.usedAt = performance.now();
         return false;
      }
      // The part is a rectangle and the first area a disc: the part lies inside when its four corners do.
      const b = OsmImporter.tileBox(t), { center, radiusM } = this.compact;
      const s = Math.max(box.s, b.s), n = Math.min(box.n, b.n), w = Math.max(box.w, b.w), e = Math.min(box.e, b.e);
      return [[s, w], [s, e], [n, w], [n, e]].some(([lat, lon]) => OsmImporter.distanceM(center, { lat, lon }) > radiusM);
   }

   /** Full-detail squares a lat/lon box still needs, nearest its centre first. */
   #missing(box) {
      const t0 = OsmImporter.tileOf(box.s, box.w), t1 = OsmImporter.tileOf(box.n, box.e);
      const out = [];
      for (let ix = t0.ix; ix <= t1.ix; ix++) {
         for (let iy = t0.iy; iy <= t1.iy; iy++) if (this.#needs({ ix, iy }, "full", box)) out.push({ ix, iy, level: "full" });
      }
      const c = { lat: (box.s + box.n) / 2, lon: (box.w + box.e) / 2 };
      const far = (t) => {
         const b = OsmImporter.tileBox(t);
         return OsmImporter.distanceM(c, { lat: (b.s + b.n) / 2, lon: (b.w + b.e) / 2 });
      };
      return out.sort((a, b) => far(a) - far(b));
   }

   /** Main-road squares still missing within bufferM of the straight line a → b. */
   #corridor(a, b, bufferM) {
      return OsmImporter.tilesAlong(a, b, bufferM).filter((t) => this.#needs(t, "main")).map((t) => ({ ...t, level: "main" }));
   }

   /** Run map-square jobs one at a time, in order; a job queued for a map that has been replaced since is dropped. */
   #queue(job) {
      const token = this.loadToken;
      this.chunkJobs++;
      const run = this.chunkTail.then(() => (token === this.loadToken ? job() : null)).finally(() => {
         if (--this.chunkJobs === 0) this.chunkStatus = "";
      });
      this.chunkTail = run.catch(() => {});
      return run;
   }

   /** Queue a job the user asked for; the background download in progress stops so it goes next. */
   #userJob(job) {
      this.bgLoad?.ctrl.abort();
      return this.#queue(job);
   }

   /**
    * Every frame: load full detail near the followed car and, once the camera
    * rests on a view up to VIEW_LOAD_M wide, for what the view shows. A
    * background download whose squares are neither in view nor near the car
    * any more stops.
    */
   #chunkTick(lead) {
      if (!this.world || this.state === "loading") return;
      const now = performance.now();
      const cam = this.camera, rest = this.camRest;
      if (cam.x !== rest.x || cam.y !== rest.y || cam.zoom !== rest.zoom) Object.assign(rest, { x: cam.x, y: cam.y, zoom: cam.zoom, at: now });
      const view = cam.viewRect();
      const sideM = Math.max(view.maxX - view.minX, view.maxY - view.minY) / this.world.ppm;
      const centre = this.mapData.unproject(cam.x, cam.y);
      const near = OsmImporter.distanceM(this.compact.center, centre) <= VIEW_REACH_M;
      this.farArea = !near && sideM <= DETAIL_VIEW_M;
      const r = CAR_REACH_M * this.world.ppm;
      const boxes = [this.#geoBox(view.minX, view.minY, view.maxX, view.maxY)];
      if (lead) boxes.push(this.#geoBox(lead.x - r, lead.y - r, lead.x + r, lead.y + r));
      const bg = this.bgLoad;
      if (bg && !bg.tiles.some((t) => boxes.some((b) => AppEngine.#overlaps(OsmImporter.tileBox(t), b)))) bg.ctrl.abort();
      if (this.chunkJobs || now < this.chunkRetryAt || !this.cfg.map.autoExtend) return;

      let want = lead ? this.#missing(boxes[1]) : [];
      if (!want.length && near && sideM <= VIEW_LOAD_M && now - rest.at >= VIEW_REST_MS) {
         want = this.#missing(boxes[0]).slice(0, VIEW_STEP);
         if (want.length) want.push(...this.#corridor(this.mapData.unproject(this.task.start.x, this.task.start.y), centre, CORRIDOR_M[0]));
      }
      if (!want.length) return;
      const ctrl = new AbortController();
      this.bgLoad = { ctrl, tiles: want.filter((t) => t.level === "full") };
      this.#queue(async () => {
         try {
            await this.#grow(want, "Loading roads…", ctrl.signal);
         } catch (err) {
            if (err?.name === "AbortError") return;
            if (!this.chunkRetryAt) this.toast(`More roads couldn't load: ${err.message}`, "warn");
            this.chunkRetryAt = performance.now() + RETRY_MS;
         } finally {
            if (this.bgLoad?.ctrl === ctrl) this.bgLoad = null;
         }
      });
   }

   /** Whether two lat/lon boxes {s, w, n, e} overlap. */
   static #overlaps(a, b) {
      return a.s < b.n && a.n > b.s && a.w < b.e && a.e > b.w;
   }

   /**
    * Load the roads around g ({lat, lon}): full detail within CAR_REACH_M and
    * main roads from the start. A start keeps the roads reaching it, swapped
    * in only when one passes within PIN_REACH_M, so a point away from every
    * road never costs the cars theirs. A destination keeps the roads reaching
    * the start, with a wider corridor when they miss it (#loadLegs).
    * @param signal {AbortSignal=} also stops the downloads
    * @returns {Promise<boolean|null>} whether a road now passes within PIN_REACH_M of g; null if a newer map replaced this one meanwhile
    */
   async #reach(kind, g, signal) {
      const text = "Loading roads there…", from = this.mapData.unproject(this.task.start.x, this.task.start.y);
      if (kind === "start") return this.#growTo([...this.#around(g), ...this.#corridor(from, g, CORRIDOR_M[0])], text, [g, from], signal);
      const missed = await this.#loadLegs([from, g], text, signal);
      return missed && !missed.length;
   }

   /**
    * Load the roads for a route through `way` ({lat, lon} points in order).
    * Points with a road of the map near them need nothing; around the others
    * full detail loads, and main roads along the legs to and from them (and
    * along an expressway detour, #viaExpressways), then a wider corridor for
    * the legs whose end still has no road near it. The map keeps the roads
    * reaching way[0].
    * @param signal {AbortSignal=} also stops the downloads
    * @returns {Promise<number[]|null>} indices of the points with no road within PIN_REACH_M ([0]: none near the first point, and the map is as it was); null if a newer map replaced this one meanwhile
    */
   async #loadLegs(way, text, signal) {
      const legs = way.slice(1).map((b, i) => [way[i], b]);
      const missed = () => way.map((_, i) => i).filter((i) => !this.#roadNear(this.mapData, way[i]));
      const out = missed();
      // Every leg is judged for an expressway detour, even when its ends already have roads.
      const via = await this.#viaExpressways(way, legs, signal);
      if (!out.length && !via.length) return out;
      const touching = legs.filter((_, i) => out.includes(i) || out.includes(i + 1));
      const ok = await this.#growTo([...out.flatMap((i) => this.#around(way[i])), ...touching.flatMap(([a, b]) => this.#corridor(a, b, CORRIDOR_M[0])), ...via], text, way, signal);
      if (!ok) return ok === null ? null : out.length ? [0] : out; // a detour that didn't load leaves the trip as it was
      const short = missed();
      const wider = legs.filter((_, i) => short.includes(i + 1)).flatMap(([a, b]) => this.#corridor(a, b, CORRIDOR_M[1]));
      if (!wider.length) return short;
      return (await this.#growTo(wider, text, way, signal)) === null ? null : missed();
   }

   /**
    * Squares for the legs an expressway or trunk road makes faster. Every leg
    * is judged (planExpressway) on the skeleton of motorway and trunk roads
    * over the whole trip, one light request (OsmImporter.fetchSkeleton,
    * cached). For a leg that gains, main roads load from its start to where it
    * gets on, along the skeleton and from where it gets off to its end, with
    * full detail at both interchanges; its direct corridor loads as well, so
    * the fastest route over the roads loaded decides. Offline, or when the
    * skeleton doesn't come, nothing extra loads.
    * @param way {Array<{lat: number, lon: number}>} every point of the trip
    * @param legs {Array<Array<{lat: number, lon: number}>>} [from, to] of the legs that load
    * @returns {Promise<object[]>} squares for #growTo
    */
   async #viaExpressways(way, legs, signal) {
      // Only fastest routing can use a detour; offline there is nothing to fetch.
      const fastest = this.cfg.world.speedLimits && this.cfg.world.routeBy !== "distance";
      if (!legs.length || !fastest || (typeof navigator !== "undefined" && navigator.onLine === false)) return [];
      signal = signal ? AbortSignal.any([this.abort.signal, signal]) : this.abort.signal;
      const spanM = Math.max(...way.flatMap((a) => way.map((b) => OsmImporter.distanceM(a, b))));
      const want = [];
      try {
         this.chunkStatus = "Looking for expressways on the way…";
         const skeleton = await OsmImporter.fetchSkeleton(way, { marginM: Math.max(SKELETON_MARGIN_M, 0.25 * spanM), signal, onStatus: (s) => (this.chunkStatus = s) });
         for (const [a, b] of legs) {
            const plan = planExpressway(skeleton, a, b);
            if (!plan) continue;
            want.push(...this.#corridor(a, plan.entry, CORRIDOR_M[0]), ...this.#corridor(plan.exit, b, CORRIDOR_M[0]), ...this.#around(plan.entry), ...this.#around(plan.exit));
            const line = AppEngine.#thin(plan.path, DETOUR_M);
            for (let i = 1; i < line.length; i++) want.push(...this.#corridor(line[i - 1], line[i], DETOUR_M));
         }
      } catch (err) {
         if (signal.aborted) throw err;
         console.warn("Expressway check skipped:", err); // the trip loads as it would without one
      }
      return want;
   }

   /** `path` ({lat, lon} points) with points at least stepM apart, both ends kept. */
   static #thin(path, stepM) {
      const out = path.slice(0, 1);
      for (let i = 1; i < path.length - 1; i++) if (OsmImporter.distanceM(out[out.length - 1], path[i]) >= stepM) out.push(path[i]);
      if (path.length > 1) out.push(path[path.length - 1]);
      return out;
   }

   /** Full-detail squares still missing within CAR_REACH_M of g ({lat, lon}). */
   #around(g) {
      const at = this.mapData.project(g.lat, g.lon), r = CAR_REACH_M * this.world.ppm;
      return this.#missing(this.#geoBox(at.x - r, at.y - r, at.x + r, at.y + r));
   }

   /**
    * Load squares for a route through `way` ({lat, lon} points), which
    * #evict keeps meanwhile, and swap the grown map, kept to the roads
    * reaching way[0], into the running world; unless no road of it passes
    * within PIN_REACH_M of way[0]: then the map stays as it was.
    * @returns {Promise<boolean|null>} whether a road passes near way[0]; null if a newer map replaced this one meanwhile
    */
   async #growTo(want, text, way, signal) {
      this.loadingWay = way;
      // Every square this trip asked for stays until its map is built, even over the road budget:
      // an expressway detour runs far from the straight legs that loadingWay keeps.
      this.loadingKeys = new Set(want.map((t) => OsmImporter.tileKey(t, t.level)));
      try {
         const added = await this.#fetchSquares(want, text, signal);
         if (added === null) return null;
         if (!added && this.#roadNear(this.mapData, way[0])) return true;
         const mapData = await this.#build(way[0]);
         if (!mapData) return null;
         if (!this.#roadNear(mapData, way[0])) return false;
         return (await this.#commit(mapData)) === null ? null : true;
      } finally {
         this.loadingWay = null;
         this.loadingKeys = null;
      }
   }

   /**
    * Take squares from the cache or OpenStreetMap into this.pieces; the world
    * is left as it is.
    * @param want {Array<{ix: number, iy: number, level: "main"|"full"}>}
    * @param text {string} what the loading indicator says meanwhile
    * @param signal {AbortSignal=} stops the downloads, as a new place does
    * @returns {Promise<number|null>} squares added, null if a newer map replaced this one meanwhile
    */
   async #fetchSquares(want, text, signal) {
      const token = this.loadToken;
      signal = signal ? AbortSignal.any([this.abort.signal, signal]) : this.abort.signal;
      this.chunkStatus = text;
      const onStatus = (s) => (this.chunkStatus = s);
      const { includeService } = this.cfg.map;
      want = [...new Map(want.map((t) => [OsmImporter.tileKey(t, t.level), t])).values()]; // squares near two points or legs once
      const full = new Set(want.filter((t) => t.level === "full").map((t) => OsmImporter.tileKey(t)));
      const got = await Promise.all(["full", "main"].map((level) => {
         const tiles = want.filter((t) => t.level === level && !(level === "main" && full.has(OsmImporter.tileKey(t))));
         return tiles.length ? OsmImporter.fetchTiles(tiles, { level, includeService, signal, onStatus }) : [];
      }));
      if (token !== this.loadToken) return null;
      this.chunkRetryAt = 0;
      const now = performance.now();
      got.forEach((pieces, i) => {
         for (const { key, tile, compact } of pieces) this.pieces.set(key, { level: i ? "main" : "full", tile, compact, km: OsmImporter.roadKm(compact, includeService), usedAt: now });
      });
      this.#evict();
      return got[0].length + got[1].length;
   }

   /**
    * Load squares and swap the grown map (kept to the roads reaching the start) into the running world.
    * @returns {Promise<number|null>} km of road added (0 when nothing new loaded), null if a newer map replaced this one meanwhile
    */
   async #grow(want, text, signal) {
      const added = await this.#fetchSquares(want, text, signal);
      if (!added) return added;
      this.chunkStatus = "Adding the new roads…";
      const mapData = await this.#build();
      return mapData && this.#commit(mapData);
   }

   /**
    * Drop the least recently needed squares while a level has more than
    * MAX_SQUARES, or all together more than ROAD_KM_MAX of road; never those
    * under a running car, in a view that loads roads, or on the way from the
    * start through the stops to the destination, of the route the cars drive
    * (along its legs and along the roads it takes) or of one still loading
    * (main roads there within the wider corridor too).
    */
   #evict() {
      const cell = (t) => `${t.ix}:${t.iy}`;
      const keep = new Set();
      const keepBox = (b) => {
         const t0 = OsmImporter.tileOf(b.s, b.w), t1 = OsmImporter.tileOf(b.n, b.e);
         for (let ix = t0.ix; ix <= t1.ix; ix++) for (let iy = t0.iy; iy <= t1.iy; iy++) keep.add(cell({ ix, iy }));
      };
      for (const a of this.trainer?.agents || []) {
         if (!a.vehicle.alive) continue;
         const p = this.mapData.unproject(a.vehicle.x, a.vehicle.y);
         keep.add(cell(OsmImporter.tileOf(p.lat, p.lon)));
      }
      const view = this.camera.viewRect();
      if ((view.maxX - view.minX) / this.world.ppm <= VIEW_LOAD_M) keepBox(this.#geoBox(view.minX, view.minY, view.maxX, view.maxY));
      const keepMain = new Set();
      const keepWay = (way) => way.forEach((g, i) => {
         const a = way[Math.max(0, i - 1)];
         for (const t of OsmImporter.tilesAlong(a, g, CORRIDOR_M[0])) keep.add(cell(t));
         for (const t of OsmImporter.tilesAlong(a, g, CORRIDOR_M[1])) keepMain.add(cell(t));
      });
      const geo = (p) => this.mapData.unproject(p.x, p.y);
      keepWay([this.task.start, ...this.task.stops, this.task.goal].map(geo));
      // An expressway detour takes the route kilometres off those straight lines.
      keepWay(AppEngine.#thin(this.task.routeAhead(this.task.startPose).map(geo), DETOUR_M));
      if (this.loadingWay) keepWay(this.loadingWay);
      const count = { full: 0, main: 0 };
      let km = this.firstKm;
      for (const p of this.pieces.values()) {
         count[p.level]++;
         km += p.km;
      }
      const old = [...this.pieces].filter(([key, p]) => !keep.has(cell(p.tile)) && !(p.level === "main" && keepMain.has(cell(p.tile))) && !this.loadingKeys?.has(key)).sort((a, b) => a[1].usedAt - b[1].usedAt);
      for (const [key, p] of old) {
         if (count[p.level] <= MAX_SQUARES[p.level] && km <= ROAD_KM_MAX) continue;
         this.pieces.delete(key);
         count[p.level]--;
         km -= p.km;
      }
   }

   /**
    * MapData of the first area plus the loaded squares, at the scale
    * (pixels per metre) given; a grown map keeps the roads reaching `anchor`
    * ({lat, lon}), by default the start.
    */
   #buildMap(anchor = null, pixelsPerMeter = this.cfg.world.pixelsPerMeter) {
      const opts = { pixelsPerMeter, includeService: this.cfg.map.includeService };
      if (!this.pieces.size) return OsmImporter.buildMapData(this.compact, opts);
      const compact = OsmImporter.mergeCompact(this.compact, [...this.pieces.values()].map((p) => p.compact));
      return OsmImporter.buildMapData(compact, { ...opts, anchor: anchor || this.mapData.unproject(this.task.start.x, this.task.start.y) });
   }

   /**
    * #buildMap in a task of its own, the map left as it is.
    * Note: rebuilt whole every time, ~0.14 ms per km of road loaded (under 0.2 s at
    * ROAD_KM_MAX); cache each square's projected pieces if a bigger budget is needed.
    * @returns {Promise<object|null>} the MapData, null if the map changed meanwhile
    */
   async #build(anchor) {
      const token = this.loadToken, before = this.mapData;
      // A new place, or a rebuild (which merged the squares already), replaced the map meanwhile.
      const stale = () => token !== this.loadToken || this.mapData !== before;
      await nextTask();
      if (stale()) return null;
      // The running world's scale: a new one applies only through a rebuild (#applyPending), which re-projects the pins.
      const mapData = this.#buildMap(anchor, before.meta.pixelsPerMeter);
      await nextTask();
      return stale() ? null : mapData;
   }

   /**
    * Swap MapData from #build into the running world; start, destination and
    * cars carry on. The road surface and the routes are redone in separate
    * tasks, the cars held in between.
    * @returns {Promise<number|null>} km of road added, null if the map changed meanwhile
    */
   async #commit(mapData) {
      const token = this.loadToken, world = this.world, added = mapData.meta.stats.roadKm - this.mapData.meta.stats.roadKm;
      this.holding = true;
      try {
         this.mapData = mapData;
         world.update(mapData);
         await nextTask();
         if (token !== this.loadToken || this.world !== world) return null;
         this.task.replaceWorld(world, (this.trainer?.agents || []).map((a) => a.tracker));
      } finally {
         this.holding = false;
      }
      this.emit("map");
      await nextTask();
      this.minimap.setWorld(world, this.themeObj);
      return added;
   }

   /** Load the place in the middle of the view as a new map (for views too far away to grow the map into). */
   loadViewArea() {
      if (!this.mapData) return;
      const c = this.mapData.unproject(this.camera.x, this.camera.y);
      const name = `${Math.abs(c.lat).toFixed(3)}° ${c.lat < 0 ? "S" : "N"}, ${Math.abs(c.lon).toFixed(3)}° ${c.lon < 0 ? "W" : "E"}`;
      return this.loadPlace({ name, region: "Picked on the map", lat: c.lat, lon: c.lon, countryCode: this.place?.countryCode });
   }

   /**
    * Directions: the cars drive from `from` (default: the current start)
    * through up to MAX_STOPS stops, in order, to `to`. The roads for every
    * leg load first (full detail around each point without a road near it,
    * main roads along its legs, a wider corridor where a leg doesn't
    * connect), after re-centring the map at `from` when it is beyond
    * VIEW_REACH_M. Then From is the start, the task switches to reaching the
    * destination by the same route every generation (clearRoute switches
    * back), and the runs restart. A later change to the route (setRoute,
    * clearRoute, a pin) stops this one. Waypoint = {lat, lon, name?}.
    * @param route {{from?: Waypoint, stops?: Waypoint[], to: Waypoint}}
    * @returns {Promise<boolean|null>} whether the route is in place (null: a newer map replaced this one first)
    */
   async setRoute({ from = null, stops = [], to } = {}) {
      if (!this.task || !this.mapData) return false;
      if (stops.length > MAX_STOPS) {
         this.toast(`A route can have up to ${MAX_STOPS} stops`, "warn");
         return false;
      }
      const wp = (p) => (p && Number.isFinite(+p.lat) && Number.isFinite(+p.lon) ? { lat: +p.lat, lon: +p.lon, name: p.name || undefined } : null);
      const start = from ? wp(from) : this.userStart || { ...this.mapData.unproject(this.task.start.x, this.task.start.y), name: this.task.startName || undefined };
      const way = [start, ...stops.map(wp), wp(to)];
      if (way.includes(null)) {
         this.toast("Each place on the route needs a latitude and longitude", "warn");
         return false;
      }
      const spanKm = Math.max(...way.flatMap((a) => way.map((b) => OsmImporter.distanceM(a, b)))) / 1000;
      if (spanKm > MAX_ROUTE_KM) {
         this.toast(`This route spans ${fmt(spanKm, 0)} km; directions go up to ${MAX_ROUTE_KM} km. Load a place on the way instead.`, "warn");
         return false;
      }
      const { seq, ctrl } = this.#routeAction();
      this.pickMode = null;
      this.pendingPins = null; // the user's route wins over saved pins still loading
      const dest = way[way.length - 1].name || "the destination";
      const noRoad = () => this.toast(`No drivable road near ${start.name || "the start of the route"}`, "warn");
      return this.#userJob(async () => {
         if (seq !== this.routeSeq) return false;
         try {
            if (OsmImporter.distanceM(this.compact.center, start) > VIEW_REACH_M) {
               const place = { presetId: null, name: start.name || "Route start", region: "Directions", lat: start.lat, lon: start.lon, radiusM: this.cfg.map.radiusM, countryCode: this.place?.countryCode || "lk" };
               const hasRoad = (mapData) => {
                  const ok = this.#roadNear(mapData, start);
                  if (!ok) noRoad();
                  return ok;
               };
               if (!(await this.#load(place, hasRoad)) || seq !== this.routeSeq) return false;
            }
            const missed = await this.#loadLegs(way, `Loading roads to ${dest}…`, ctrl.signal);
            if (missed === null || seq !== this.routeSeq) return false;
            if (missed.includes(0)) {
               noRoad();
               return false;
            }
            this.userStart = from ? start : this.userStart;
            this.userStops = way.slice(1, -1);
            this.userGoal = way[way.length - 1];
            this.#applyPins();
            this.pendingPins = null; // saved pins of a place just loaded give way to the route
            // The cars need to sense the route to follow it, and their speed to slow down for its turns:
            // give them both unless they have a navigation input (the route champion was trained with them).
            const values = { "episode.task": "destination", "episode.goalMode": "fixed" };
            if (this.cfg.sensors.guidance === "none") Object.assign(values, { "sensors.guidance": "route", "sensors.speed": true });
            const changed = this.#routeSettings(values);
            this.#restartRuns();
            const r = this.getRoute();
            const km = `${fmt(r.totalKm, 1)} km by road${r.totalMinutes !== null ? ` · ${fmtMinutes(r.totalMinutes)}` : ""}${r.legs.length > 1 ? ` · ${r.legs.length} legs` : ""}`;
            const same = changed.includes("episode.goalMode") || changed.includes("sensors.guidance") ? ". The cars now learn to follow it" : "";
            if (!missed.length) this.toast(`Directions to ${dest}: ${km}${same}`, "success");
            else this.toast(`Couldn't find roads all the way to ${missed.map((i) => way[i].name || (i === way.length - 1 ? "the destination" : `stop ${i}`)).join(", ")}; the route goes to the nearest roads loaded (${km})${same}`, "warn");
            return true;
         } catch (err) {
            if (err?.name !== "AbortError") this.toast(`Couldn't plan the route: ${err.message}`, "error");
            return false;
         } finally {
            this.emit("state");
         }
      });
   }

   /**
    * The route the cars drive, or null while the destination is the
    * automatic one. Points are where it meets the road: {lat, lon, name}
    * (name null when none was given). Minutes are the driving time at the
    * speed limits, null when the cars don't obey them.
    * @returns {{from: object, stops: object[], to: object, legs: Array<{from: object, to: object, km: number, minutes: number|null}>, totalKm: number, totalMinutes: number|null}|null}
    */
   getRoute() {
      if (!this.task || !this.userGoal) return null;
      const t = this.task, limits = this.cfg.world.speedLimits;
      const at = (p, name) => ({ ...this.mapData.unproject(p.x, p.y), name: name || null });
      const way = [at(t.start, t.startName), ...t.legs.map((l) => at(l.target, l.name))];
      const legs = t.legs.map((l, i) => ({ from: way[i], to: way[i + 1], km: l.px / this.world.ppm / 1000, minutes: limits ? l.seconds / 60 : null }));
      const sum = (key) => legs.reduce((s, l) => s + l[key], 0);
      return { from: way[0], stops: way.slice(1, -1), to: way[way.length - 1], legs, totalKm: sum("km"), totalMinutes: limits ? sum("minutes") : null };
   }

}
