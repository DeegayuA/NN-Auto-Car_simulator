/**
 * common.js — Pieces shared by every trainer.
 *
 * Two network heads exist:
 *   actuators4  one logit per actuator (forward, left, right, reverse); an
 *               actuator fires when its logit > 0, i.e. logistic > 0.5
 *               (Milestone 1). Used by evolution, imitation, hybrid.
 *   q7          one Q-value per DRIVE_ACTIONS combination (DQN).
 */

function hiddenLayers(csv, fallback) {
   return Config.parseLayers(csv) || fallback;
}

/**
 * A network with the actuator head for the task's current inputs.
 * @param gradient {boolean} true for gradient training: 'step' units have no
 *   gradient, so the smooth logistic ('sigmoid') stands in for them.
 */
function makeActuatorNet(task, cfg, { gradient = false } = {}) {
   const act = gradient && cfg.net.activation === "step" ? "sigmoid" : cfg.net.activation;
   const net = new NeuralNetwork([task.inputSize(), ...hiddenLayers(cfg.net.hidden, [12, 10]), ACTUATORS.length], { hidden: act });
   net.meta = { head: "actuators4", inputSpec: task.inputSpec() };
   return net;
}

/** Forward the inputs and drive the actuators. */
function driveWithActuatorNet(vehicle, net, inputs) {
   const z = net.forward(inputs);
   vehicle.setControls(z[0] > 0, z[1] > 0, z[2] > 0, z[3] > 0);
   return z;
}

/**
 * For each input of `spec`, the input of `old` that measures the same thing
 * (-1: none). Beams pair one-to-one by nearest angle; speed and the
 * navigation inputs pair when both have them. A route network saved before
 * the turn-ahead input (sin, cos only) keeps those two; the turn starts silent.
 */
function inputMapping(old, spec) {
   const map = new Array(spec.size).fill(-1);
   const angle = (s, i) => (s.rays > 1 ? (i / (s.rays - 1) - 0.5) * s.spreadDeg : 0);
   const pairs = [];
   for (let o = 0; o < old.rays; o++) for (let n = 0; n < spec.rays; n++) pairs.push([Math.abs(angle(old, o) - angle(spec, n)), o, n]);
   pairs.sort((a, b) => a[0] - b[0]);
   const used = new Set();
   for (const [, o, n] of pairs) {
      if (map[n] >= 0 || used.has(o)) continue;
      map[n] = o;
      used.add(o);
   }
   let o = old.rays, n = spec.rays;
   if (spec.speed && old.speed) map[n] = o;
   o += old.speed ? 1 : 0;
   n += spec.speed ? 1 : 0;
   const nav = Math.min(spec.size - n, old.size - o);
   if (spec.guidance === old.guidance) for (let k = 0; k < nav; k++) map[n + k] = o + k;
   return map;
}

/**
 * `net` resized to the task's current inputs and the given hidden layers,
 * keeping what it learned (see NeuralNetwork.reshaped).
 */
function adaptNet(net, task, hiddenCsv, activation) {
   const spec = task.inputSpec();
   const n0 = net.sizes[0];
   // A spec that doesn't describe this network's inputs (an edited file) is ignored: the inputs then pair by index.
   const given = net.meta?.inputSpec;
   const old = given && given.size === n0 && Number.isInteger(given.rays) && given.rays >= 0 && given.rays <= n0 ? given : { rays: n0, spreadDeg: 90, speed: false, guidance: "none", size: n0 };
   const sizes = [spec.size, ...hiddenLayers(hiddenCsv, net.sizes.slice(1, -1)), net.sizes[net.sizes.length - 1]];
   const next = net.reshaped(sizes, { hidden: activation, inputMap: inputMapping(old, spec) });
   next.meta.inputSpec = spec;
   return next;
}

/** Head of a saved network: 'q7' or 'actuators4'. */
function netHead(net) {
   return net.sizes[net.sizes.length - 1] === DRIVE_ACTIONS.length ? "q7" : "actuators4";
}

/** Drive a car with any saved network, whatever its head. */
function driveWithNet(vehicle, net, inputs) {
   if (netHead(net) === "q7") {
      vehicle.setAction(NeuralNetwork.argmax(net.forward(inputs)));
   } else {
      driveWithActuatorNet(vehicle, net, inputs);
   }
}

/**
 * One frame for one agent: decide (when due), move, check the episode.
 * @returns {string|null} termination cause, if the run ended this frame
 */
function stepAgent(task, agent, frame, decide) {
   const v = agent.vehicle;
   if (!v.alive) return null;
   if (task.decisionDue(frame)) decide(agent, task.buildInputs(v));
   v.step(task.world.borderGrid);
   return agent.tracker.update(frame);
}

/** The alive agent furthest along, else the one that got furthest. */
function leadAgent(agents) {
   let best = null;
   for (const a of agents) {
      if (!best || (a.vehicle.alive && !best.vehicle.alive) ||
         (a.vehicle.alive === best.vehicle.alive && a.tracker.peakProgress > best.tracker.peakProgress)) {
         best = a;
      }
   }
   return best;
}

/** A deadline for time-boxed learning work inside one step(). */
function deadline(ms) {
   const t0 = performance.now();
   return () => performance.now() - t0 > ms;
}

/** At most `max` evenly spaced points, always keeping the last one. */
function downsample(values, max = 500) {
   if (values.length <= max) return values.slice();
   const out = [];
   const stride = (values.length - 1) / (max - 1);
   for (let i = 0; i < max; i++) out.push(values[Math.round(i * stride)]);
   return out;
}

/** Trailing moving average. */
function movingAverage(values, window = 50) {
   const out = [];
   let sum = 0;
   for (let i = 0; i < values.length; i++) {
      sum += values[i];
      if (i >= window) sum -= values[i - window];
      out.push(sum / Math.min(i + 1, window));
   }
   return out;
}

function fmt(x, digits = 0) {
   return Number.isFinite(x) ? x.toFixed(digits) : "–";
}

function pct(x) {
   return Number.isFinite(x) ? `${Math.round(x * 100)}%` : "–";
}

/** Driving time: "8 min", "1 h 05 min". */
function fmtMinutes(min) {
   if (!Number.isFinite(min)) return "–";
   const m = min > 0 ? Math.max(1, Math.round(min)) : 0; // a leg of 0 m takes 0 min, a short one at least 1
   return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

/** Stamp the metadata every saved brain carries. */
function stampBrain(net, task, trainedBy, extra = {}) {
   const copy = net.clone();
   copy.meta = {
      ...copy.meta,
      head: netHead(copy),
      // The inputs the network was built for: the settings may already have changed for the next restart.
      inputSpec: copy.meta.inputSpec || task.inputSpec(),
      trainedBy,
      map: task.world.mapData?.meta?.id || task.world.mapData?.meta?.name || null,
      createdAt: new Date().toISOString(),
      ...extra,
   };
   return copy;
}
