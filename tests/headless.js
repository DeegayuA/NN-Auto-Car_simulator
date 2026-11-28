/**
 * headless.js — Run the browser simulation sources inside a Node `vm` context.
 *
 * The app is a set of classic <script> files sharing one global scope. This
 * loader recreates that scope, stubs the few browser APIs the code touches,
 * seeds Math.random, and exposes every global through a lazy getter:
 *
 *   const sim = loadSim({ seed: 1, bundles: ["kadawatha"] });
 *   const net = new sim.NeuralNetwork([4, 8, 2]);
 *
 * Missing source files are skipped (listed in `sim.missing`) so tests for one
 * module can run before the others exist.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { performance } = require("perf_hooks");

const ROOT = path.resolve(__dirname, "..");

// Load order mirrors index.html minus DOM-only UI modules.
const SIM_SOURCES = [
  "utils/mathOps.js",
  "utils/geometry.js",
  "utils/spatialGrid.js",
  "utils/nodeGraph.js",
  "utils/pathfinder.js",
  "utils/osmImporter.js",
  "utils/geocoder.js",
  "maps/presets.js",
  "core/config.js",
  "ui/theme.js",
  "simulation/simulationWorld.js",
  "simulation/brainModel.js",
  "simulation/lidarArray.js",
  "simulation/steeringModule.js",
  "simulation/autonomousVehicle.js",
  "simulation/drivingTask.js",
  "simulation/autopilot.js",
  "simulation/baselines.js",
  "simulation/pretrained.js",
  "simulation/learning/common.js",
  "simulation/learning/evolution.js",
  "simulation/learning/imitation.js",
  "simulation/learning/dqn.js",
  "simulation/learning/modes.js",
];

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeStubs() {
  const noop = () => {};
  const ctx2d = new Proxy(
    {},
    {
      get: (_t, prop) => {
        if (prop === "canvas") return { width: 0, height: 0 };
        if (prop === "measureText") return () => ({ width: 0 });
        return noop;
      },
      set: () => true,
    }
  );
  const makeCanvas = () => ({
    width: 0,
    height: 0,
    style: {},
    getContext: () => ctx2d,
    addEventListener: noop,
    removeEventListener: noop,
  });
  const store = new Map();
  return {
    document: {
      createElement: makeCanvas,
      getElementById: () => null,
      querySelector: () => null,
      addEventListener: noop,
      removeEventListener: noop,
      head: { appendChild: noop },
      body: { classList: { toggle: noop, contains: () => false }, appendChild: noop },
      documentElement: { dataset: {} },
    },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
      key: (i) => Array.from(store.keys())[i] ?? null,
      get length() {
        return store.size;
      },
      clear: () => store.clear(),
    },
    Image: class {
      constructor() {
        this.width = 0;
        this.height = 0;
        this.src = "";
      }
    },
    performance,
    requestAnimationFrame: noop,
    cancelAnimationFrame: noop,
    setTimeout,
    clearTimeout,
    AbortController,
    TextEncoder,
    TextDecoder,
    URLSearchParams,
    devicePixelRatio: 1,
  };
}

/**
 * @param {object} opts
 * @param {number}   [opts.seed=1]      seed for Math.random inside the context
 * @param {string[]} [opts.bundles=[]]  ids of maps/bundled/<id>.js to load
 * @param {string[]} [opts.sources]     override the source list
 * @param {boolean}  [opts.quiet=true]  silence console.log/warn from the sim
 */
function loadSim({ seed = 1, bundles = [], sources = SIM_SOURCES, quiet = true } = {}) {
  const sandbox = makeStubs();
  sandbox.console = quiet ? { log() {}, info() {}, warn() {}, error: console.error, debug() {} } : console;
  sandbox.__rng__ = mulberry32(seed);
  const context = vm.createContext(sandbox);
  vm.runInContext("var window = globalThis; var self = globalThis; Math.random = () => __rng__();", context);

  const missing = [];
  for (const rel of sources) {
    const file = path.join(ROOT, rel);
    if (!fs.existsSync(file)) {
      missing.push(rel);
      continue;
    }
    vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: rel });
  }
  for (const id of bundles) {
    const rel = `maps/bundled/${id}.js`;
    vm.runInContext(fs.readFileSync(path.join(ROOT, rel), "utf8"), context, { filename: rel });
  }

  const api = {
    __context: context,
    missing,
    /** Re-seed Math.random inside the context. */
    setSeed(n) {
      context.__rng__ = mulberry32(n);
    },
    /** Evaluate an expression in the simulation scope. */
    eval(code) {
      return vm.runInContext(code, context);
    },
    /** Publish a value as a global (e.g. a `fetch` stub). */
    set(name, value) {
      context.__tmp__ = value;
      vm.runInContext(`var ${name} = __tmp__;`, context);
      delete context.__tmp__;
    },
  };
  const IDENT = /^[A-Za-z_$][\w$]*$/;
  return new Proxy(api, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop !== "string" || !IDENT.test(prop)) return undefined;
      try {
        return vm.runInContext(prop, context);
      } catch {
        return undefined;
      }
    },
  });
}

module.exports = { loadSim, SIM_SOURCES, ROOT, mulberry32 };
