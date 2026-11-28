/**
 * Neural network core: backprop vs finite differences, Adam, losses,
 * serialization, parameter vectors, cloning and forward-pass cost.
 */
const { PerformanceObserver } = require("perf_hooks");

// Only the network and its math helpers: keeps this test independent of
// modules other tasks are rewriting.
const SOURCES = ["utils/mathOps.js", "simulation/brainModel.js"];

module.exports = {
  name: "neural network (brainModel)",
  async run(t) {
    const sim = t.loadSim({ seed: 3, sources: SOURCES });
    const { NeuralNetwork, Adam, Losses, softmax } = sim;
    const random = sim.eval("() => Math.random()"); // the context's seeded RNG
    const rand = (lo, hi) => lo + (hi - lo) * random();
    const randVec = (n) => Float64Array.from({ length: n }, () => rand(-1, 1));

    // --- gradient check: every parameter, float64, central differences -----
    function gradCheck(hidden, lossKind) {
      sim.setSeed(100 + hidden.length * 7 + lossKind.length);
      const net = new NeuralNetwork([5, 7, 6, 4], { hidden, float64: true });
      for (const b of net.b) for (let j = 0; j < b.length; j++) b[j] = rand(-0.5, 0.5);
      const L = net.W.length;

      // Samples whose hidden pre-activations stay clear of the ReLU kink.
      const samples = [];
      const hubD = [0.3, -2.0, 1.7]; // quadratic region, both linear regions
      const ceW = [1, 0.7, 1.3];
      while (samples.length < 3) {
        const x = randVec(5);
        const out = net.forward(x);
        let nearKink = false;
        for (let l = 0; l < L - 1; l++) for (const v of net.z[l]) if (Math.abs(v) < 1e-4) nearKink = true;
        if (nearKink && hidden.includes("relu")) continue;
        const k = samples.length;
        // Mixed 0/1 targets so positive weights and the negative branch both count.
        const bits = Float64Array.from({ length: 4 }, (_, i) => (i + k) % 2);
        samples.push({ x, cls: k % 4, action: (k + 1) % 4, target: out[(k + 1) % 4] - hubD[k], w: ceW[k], bits });
      }
      const posW = [0.5, 1, 2, 1.5];
      const lossOf = (out, s) =>
        lossKind === "ce" ? Losses.softmaxCrossEntropy(out, s.cls, s.w)
        : lossKind === "bce" ? Losses.bceWithLogits(out, s.bits)
        : lossKind === "bce+posW" ? Losses.bceWithLogits(out, s.bits, posW)
        : Losses.huberAction(out, s.action, s.target, 1);
      const total = () => samples.reduce((acc, s) => acc + lossOf(net.forward(s.x), s).loss, 0);

      net.zeroGrad();
      for (const s of samples) net.backward(lossOf(net.forward(s.x), s).grad);
      const analytic = [];
      for (let l = 0; l < L; l++) analytic.push(...net.gW[l], ...net.gb[l]);

      const params = net.getParams();
      const eps = 1e-6;
      let maxRel = 0, worst = -1, nonZero = 0;
      for (let k = 0; k < params.length; k++) {
        const v = params[k];
        params[k] = v + eps;
        net.setParams(params);
        const lp = total();
        params[k] = v - eps;
        net.setParams(params);
        const lm = total();
        params[k] = v;
        const num = (lp - lm) / (2 * eps);
        const a = analytic[k];
        // Floor 1e-4: central-difference round-off is ~1e-10 absolute, so smaller
        // gradients are held to 1e-8 absolute error instead of relative error.
        const rel = Math.abs(a - num) / Math.max(Math.abs(a), Math.abs(num), 1e-4);
        if (rel > maxRel) (maxRel = rel), (worst = k);
        if (Math.abs(a) > 1e-9) nonZero++;
      }
      net.setParams(params);
      return { maxRel, worst, nonZero, count: params.length };
    }

    for (const hidden of ["tanh", "sigmoid", "relu", "leaky_relu"]) {
      for (const lossKind of ["ce", "huber", "bce", "bce+posW"]) {
        const r = gradCheck(hidden, lossKind);
        t.assert(
          r.maxRel < 1e-4 && r.count === 118 && r.nonZero > r.count / 2,
          `gradient check ${hidden} + ${lossKind}: max rel error ${r.maxRel.toExponential(2)} over ${r.count} params (${r.nonZero} non-zero)`,
          `worst param #${r.worst}`
        );
      }
    }

    // --- losses: values, stability ------------------------------------------
    const ce = Losses.softmaxCrossEntropy(Float32Array.from([1000, 1001, 999]), 1, 2);
    const expectCe = 2 * (Math.log(Math.exp(-1) + 1 + Math.exp(-2)));
    t.approx(ce.loss, expectCe, 1e-9, "softmaxCrossEntropy stable for huge logits and scaled by weight");
    t.approx(ce.grad[0] + ce.grad[1] + ce.grad[2], 0, 1e-12, "cross-entropy gradient sums to 0");
    const sm = softmax([1000, 1001, 999]);
    t.assert(sm instanceof sim.Float32Array && Math.abs(sm[0] + sm[1] + sm[2] - 1) < 1e-6 && sm[1] > sm[0], "softmax stable, normalised, returns Float32Array");
    const hq = Float32Array.from([0.5, 2, -1]);
    const hub = Losses.huberAction(hq, 1, -1, 1);
    t.assert(hub.loss === 2.5 && hub.grad[0] === 0 && hub.grad[1] === 1 && hub.grad[2] === 0, "huberAction: linear region loss and clipped gradient only at action");
    const hub2 = Losses.huberAction(hq, 0, 0.25, 1);
    t.assert(Math.abs(hub2.loss - 0.03125) < 1e-12 && hub2.grad[0] === 0.25, "huberAction: quadratic region");
    const bce = Losses.bceWithLogits([1000, -1000, 1000, -1000, 0], [1, 0, 0, 1, 1]);
    t.assert(
      bce.loss === 2000 + Math.LN2 && [0, 0, 1, -1, -0.5].every((g, i) => bce.grad[i] === g) && bce.probs[0] === 1 && bce.probs[1] === 0 && bce.probs[4] === 0.5,
      "bceWithLogits stable for logits of ±1000 (loss, grad, probs)",
      JSON.stringify({ loss: bce.loss, grad: Array.from(bce.grad) })
    );
    // pos_weight semantics: the weight scales only the positive-target term.
    const sig = (z) => 1 / (1 + Math.exp(-z));
    const softplus = (z) => Math.log1p(Math.exp(z));
    const bw = Losses.bceWithLogits([0.3, -0.2], [1, 0], [2, 0.5]);
    t.assert(
      Math.abs(bw.grad[0] - 2 * (sig(0.3) - 1)) < 1e-12 && Math.abs(bw.grad[1] - sig(-0.2)) < 1e-12 && Math.abs(bw.loss - (2 * softplus(-0.3) + softplus(-0.2))) < 1e-12,
      "bceWithLogits weights are per-output positive-class weights (pos_weight)",
      JSON.stringify({ loss: bw.loss, grad: Array.from(bw.grad) })
    );
    const bwBig = Losses.bceWithLogits([-1000, 1000], [1, 0], [3, 3]);
    t.assert(bwBig.loss === 3000 + 1000 && bwBig.grad[0] === -3 && bwBig.grad[1] === 1, "weighted bceWithLogits stable for logits of ±1000", JSON.stringify({ loss: bwBig.loss, grad: Array.from(bwBig.grad) }));
    const throwsMsg = (fn) => {
      try {
        fn();
      } catch (err) {
        return err.message;
      }
      return "";
    };
    const badIndex = [
      () => Losses.softmaxCrossEntropy([1, 2], 5),
      () => Losses.softmaxCrossEntropy([1, 2], 0.5),
      () => Losses.huberAction([1, 2], -1, 0),
      () => Losses.huberAction([1, 2], 2, 0),
      () => Losses.bceWithLogits([1, 2], [1]),
      () => Losses.bceWithLogits([1, 2], [1, 0], [1]),
    ].map(throwsMsg);
    t.assert(badIndex.every((m) => /^Losses\.\w+: .+/.test(m)), "losses reject out-of-range class/action and mismatched targets", badIndex.join(" | "));

    // --- sigmoid / step activations -----------------------------------------
    sim.setSeed(5);
    const stepNet = new NeuralNetwork([5, 7, 6, 4], { hidden: "step" });
    let stepOk = true, ones = 0;
    for (let k = 0; k < 200; k++) {
      stepNet.forward(randVec(5));
      for (let l = 0; l < 2; l++)
        stepNet.z[l].forEach((v, j) => {
          stepOk = stepOk && stepNet.a[l + 1][j] === (sig(v) > 0.5 ? 1 : 0);
          ones += stepNet.a[l + 1][j];
        });
    }
    t.assert(stepOk && ones > 0 && ones < 200 * 13, `step hidden units equal logistic(z) thresholded at 0.5 (200 random inputs, ${ones} of ${200 * 13} fired)`);
    const stepMsg = throwsMsg(() => stepNet.backward(new Float32Array(4).fill(1)));
    t.assert(
      stepMsg === "step activation is not differentiable — train with sigmoid instead" &&
        stepNet.gW.every((g) => g.every((v) => v === 0)) && stepNet.gb.every((g) => g.every((v) => v === 0)),
      "step backward throws before touching gradients",
      stepMsg
    );
    t.assert(new NeuralNetwork([5, 12, 10, 4], { hidden: "step" }).paramCount() === 246, "Milestone 1 network 5-12-10-4 has 246 parameters");
    const sigNet = new NeuralNetwork([5, 7, 6, 4], { hidden: "sigmoid" });
    sigNet.forward(randVec(5));
    t.assert(sigNet.z[0].every((v, j) => Math.abs(sigNet.a[1][j] - 1 / (1 + Math.exp(-v))) < 1e-6), "sigmoid hidden units are logistic(z)");
    // Xavier-uniform stays inside ±sqrt(6/(fanIn+fanOut)); He-normal (std 0.1 here) would not.
    const bound = Math.sqrt(6 / 300);
    const xavierOk = ["sigmoid", "step"].every((h) => new NeuralNetwork([200, 100, 4], { hidden: h }).W[0].every((w) => Math.abs(w) <= bound));
    t.assert(xavierOk, "sigmoid and step hidden layers use Xavier init");
    const dMsg = throwsMsg(() => sigNet.backward([1]));
    t.assert(/expected 4 output gradients, got 1/.test(dMsg) && sigNet.gb[2].every((v) => v === 0), "backward rejects a wrong-length dOut", dMsg);

    // --- Adam fits a noisy 4-quadrant toy set ------------------------------
    sim.setSeed(21);
    const centers = [[0.5, 0.5], [-0.5, 0.5], [-0.5, -0.5], [0.5, -0.5]];
    function makeSet(n) {
      const xs = [], ys = [];
      for (let i = 0; i < n; i++) {
        const c = centers[i % 4];
        const x = c[0] + 0.3 * sim.randomGaussian(), y = c[1] + 0.3 * sim.randomGaussian();
        xs.push(Float32Array.from([x, y]));
        ys.push(x >= 0 ? (y >= 0 ? 0 : 3) : y >= 0 ? 1 : 2);
      }
      return { xs, ys };
    }
    const train = makeSet(200), held = makeSet(200);
    const clf = new NeuralNetwork([2, 16, 4]);
    const adam = new Adam(clf, { lr: 0.01 });
    const accuracy = (set) => set.xs.reduce((acc, x, i) => acc + (NeuralNetwork.argmax(clf.forward(x)) === set.ys[i] ? 1 : 0), 0) / set.xs.length;
    const B = 32;
    let steps = 0, acc = 0, lastLoss = 0;
    while (steps < 2000) {
      lastLoss = 0;
      for (let k = 0; k < B; k++) {
        const i = Math.floor(random() * train.xs.length);
        const r = Losses.softmaxCrossEntropy(clf.forward(train.xs[i]), train.ys[i]);
        lastLoss += r.loss / B;
        clf.backward(r.grad);
      }
      adam.step(1 / B);
      steps++;
      if (steps % 50 === 0 && (acc = accuracy(train)) >= 0.95) break;
    }
    const heldAcc = accuracy(held);
    t.assert(acc >= 0.95 && steps <= 2000, `Adam fits 4-class toy set: train acc ${(acc * 100).toFixed(1)}% after ${steps} steps (batch ${B}, loss ${lastLoss.toFixed(3)})`);
    t.assert(heldAcc >= 0.9, `toy set generalises: held-out acc ${(heldAcc * 100).toFixed(1)}%`);
    t.assert(adam.t === steps && clf.gW[0].every((g) => g === 0), "Adam counts steps and zeroes gradients");

    // --- multi-label: 4 independent actuator bits from 5 beam readings -----
    // Beams in [0,1] (1 = contact). forward: centre clear; left: right side more
    // blocked; right: left side blocked; reverse: boxed in (a 3-way AND).
    sim.setSeed(22);
    const bitsOf = (b) => [b[2] < 0.5, b[3] + b[4] > b[0] + b[1], b[0] + b[1] > 0.6 + b[3], b[1] > 0.5 && b[2] > 0.5 && b[3] > 0.5].map(Number);
    const mlSet = (n) => Array.from({ length: n }, () => {
      const x = Float32Array.from({ length: 5 }, () => random());
      return { x, y: bitsOf(x) };
    });
    const mlTrain = mlSet(1000), mlHeld = mlSet(500);
    const ml = new NeuralNetwork([5, 12, 10, 4], { hidden: "sigmoid" });
    const mlAdam = new Adam(ml, { lr: 0.01 });
    const perOutput = (set) => {
      const hits = [0, 0, 0, 0];
      for (const s of set) ml.forward(s.x).forEach((z, k) => (hits[k] += (z > 0 ? 1 : 0) === s.y[k] ? 1 : 0));
      return hits.map((h) => h / set.length);
    };
    let mlSteps = 0, mlAcc = [0];
    while (mlSteps < 3000) {
      for (let k = 0; k < B; k++) {
        const s = mlTrain[Math.floor(random() * mlTrain.length)];
        ml.backward(Losses.bceWithLogits(ml.forward(s.x), s.y).grad);
      }
      mlAdam.step(1 / B);
      mlSteps++;
      if (mlSteps % 100 === 0 && Math.min(...(mlAcc = perOutput(mlTrain))) >= 0.95) break;
    }
    const pct = (accs) => accs.map((a) => (a * 100).toFixed(1) + "%").join(" / ");
    const mlHeldAcc = perOutput(mlHeld);
    t.assert(Math.min(...mlAcc) >= 0.95, `[5,12,10,4] sigmoid + BCE + Adam fits 4 independent bits: per-output train acc ${pct(mlAcc)} after ${mlSteps} steps`);
    t.assert(Math.min(...mlHeldAcc) >= 0.9, `multi-label generalises: per-output held-out acc ${pct(mlHeldAcc)}`);

    // --- Adam details: clipping acts on grad·scale; decay on weights only ---
    function adamRun(clipNorm, grads, scale) {
      sim.setSeed(9);
      const n = new NeuralNetwork([3, 4, 2]);
      const opt = new Adam(n, { lr: 0.05, clipNorm, weightDecay: 0.1 });
      for (const g of grads) {
        let o = 0;
        for (let l = 0; l < n.W.length; l++) {
          for (let i = 0; i < n.gW[l].length; i++) n.gW[l][i] = g[o++];
          for (let i = 0; i < n.gb[l].length; i++) n.gb[l][i] = g[o++];
        }
        opt.step(scale);
      }
      return n.getParams();
    }
    sim.setSeed(10);
    const P = 3 * 4 + 4 + 4 * 2 + 2;
    const withNorm = (g, norm) => {
      const k = norm / Math.hypot(...g);
      return g.map((v) => v * k);
    };
    // Unclipped (norm 1-2) and clipped (norm 25-40) steps mixed: if every step
    // were clipped, Adam's scale invariance would hide a wrong clip factor.
    const grads = [1.5, 30, 1.2, 40, 2, 25].map((norm) => withNorm(Float64Array.from({ length: P }, () => rand(-1, 1)), norm));
    const clipTo5 = (g) => (Math.hypot(...g) > 5 ? withNorm(g, 5) : g);
    const pa = adamRun(5, grads.map((g) => g.map((v) => v * 4)), 0.25);
    const pb = adamRun(0, grads.map(clipTo5), 1);
    t.assert(pa.every((v, i) => Math.abs(v - pb[i]) < 1e-6), "Adam clips grad·scale by global norm (step(0.25) on 4× gradients)");
    const dn = new NeuralNetwork([3, 4, 2]);
    for (const b of dn.b) b.fill(0.5);
    const w0 = dn.W[0][0];
    const dOpt = new Adam(dn, { lr: 0.1, weightDecay: 0.5 });
    dn.gb[0][1] = 3; // first bias-corrected Adam step moves by lr·sign(g)
    dOpt.step();
    t.assert(Math.abs(dn.W[0][0] - w0 * (1 - 0.05)) < 1e-6 && dn.b[0][0] === 0.5, "decoupled weight decay shrinks weights, not biases");
    t.approx(dn.b[0][1], 0.4, 1e-6, "first Adam step is lr·sign(g) (bias correction)");
    dn.gW[0][0] = NaN;
    const before = dn.getParams();
    dOpt.step();
    t.assert(dn.getParams().every((v, i) => v === before[i]) && dn.gW[0][0] === 0, "Adam skips a non-finite gradient step and clears grads");

    // --- serialization ------------------------------------------------------
    sim.setSeed(33);
    const net = new NeuralNetwork([12, 32, 24, 7], { hidden: "relu" });
    for (const b of net.b) for (let j = 0; j < b.length; j++) b[j] = rand(-0.2, 0.2);
    net.meta = { inputSpec: { rays: 9, speed: true }, actions: ["FWD"], trainedBy: "imitation", createdAt: 1 };
    const inputs = Array.from({ length: 20 }, () => randVec(12));
    const outs = inputs.map((x) => Array.from(net.forward(x)));
    const text = JSON.stringify(net.toJSON());
    const json = JSON.parse(text);
    t.assert(json.version === 3 && json.hidden === "relu" && json.output === "linear" && json.sizes.join() === "12,32,24,7", "toJSON header");
    const net2 = NeuralNetwork.fromJSON(json);
    t.assert(inputs.every((x, k) => Array.from(net2.forward(x)).every((v, j) => v === outs[k][j])), "toJSON/fromJSON round-trip gives identical outputs");
    t.assert(net2.meta.trainedBy === "imitation" && net2.meta.inputSpec.rays === 9 && net2.meta !== json.meta, "meta preserved (and copied) through JSON");
    const bytesPerParam = text.length / net.paramCount();
    t.assert(bytesPerParam < 14, `toJSON writes float32 weights compactly: ${bytesPerParam.toFixed(1)} bytes/param`);
    // Every float32 exponent, subnormals and ±FLT_MAX must survive the text form exactly.
    const bits = Uint32Array.from({ length: net.paramCount() }, () => Math.floor(random() * 2 ** 32));
    const wild = new Float32Array(bits.buffer).map((v) => (Number.isFinite(v) ? v : 0));
    wild.set([3.4028234663852886e38, -3.4028234663852886e38, 1.401298464324817e-45, -1.1754942106924411e-38]);
    const wildNet = net.clone();
    wildNet.setParams(wild);
    const wildBack = NeuralNetwork.fromJSON(JSON.parse(JSON.stringify(wildNet.toJSON()))).getParams();
    t.assert(wildBack.every((v, i) => v === wild[i]), "toJSON/fromJSON round-trips every float32 bit pattern exactly");

    const corrupt = [
      ["null", null],
      ["wrong version", { ...json, version: 2 }],
      ["bad sizes", { ...json, sizes: [12, -3, 7] }],
      ["unknown activation", { ...json, hidden: "swish" }],
      ["short weights", { ...json, weights: json.weights.map((w, l) => (l === 1 ? w.slice(1) : w)) }],
      ["missing layer", { ...json, biases: json.biases.slice(1) }],
      ["NaN weight", { ...json, weights: json.weights.map((w, l) => (l === 0 ? [NaN, ...w.slice(1)] : w)) }],
      ["weight beyond float32 range", { ...json, weights: json.weights.map((w, l) => (l === 0 ? [1e39, ...w.slice(1)] : w)) }],
      ["NaN after JSON (null)", JSON.parse(JSON.stringify({ ...json, biases: json.biases.map((b, l) => (l === 2 ? [NaN, ...b.slice(1)] : b)) }))],
    ];
    for (const [label, bad] of corrupt) {
      let msg = "no error";
      try {
        NeuralNetwork.fromJSON(bad);
      } catch (err) {
        msg = err.message;
      }
      t.assert(/^Invalid network file: .+/.test(msg), `fromJSON rejects ${label}`, msg);
    }

    t.assert(net2.isCompatible(12, 7) && !net2.isCompatible(13, 7) && !net2.isCompatible(12, 6), "isCompatible checks input and output sizes");

    // --- parameter vectors --------------------------------------------------
    const n = net.paramCount();
    const p = net.getParams();
    t.assert(n === 12 * 32 + 32 + 32 * 24 + 24 + 24 * 7 + 7 && p instanceof sim.Float32Array && p.length === n, `paramCount ${n}, getParams Float32Array`);
    t.assert(p[0] === net.W[0][0] && p[net.W[0].length] === net.b[0][0] && p[n - 1] === net.b[2][6], "getParams order W0,b0,W1,b1,…");
    const other = new NeuralNetwork([12, 32, 24, 7], { hidden: "relu" });
    other.setParams(p);
    t.assert(inputs.every((x, k) => Array.from(other.forward(x)).every((v, j) => v === outs[k][j])), "setParams(getParams()) reproduces outputs");
    const buf = new sim.Float32Array(n);
    t.assert(net.getParams(buf) === buf && buf[5] === p[5], "getParams(out) fills the given buffer");
    let threw = false;
    try {
      other.setParams(new Float32Array(n - 1));
    } catch {
      threw = true;
    }
    t.assert(threw, "setParams rejects a wrong-length vector");

    // --- clone / copyFrom independence --------------------------------------
    const c = net.clone();
    t.assert(Array.from(c.forward(inputs[0])).every((v, j) => v === outs[0][j]) && c.meta.trainedBy === "imitation" && c.hidden === "relu", "clone reproduces outputs, meta and activation");
    c.W[0][0] += 1;
    c.b[2][0] += 1;
    c.meta.trainedBy = "rl";
    c.meta.inputSpec.rays = 3;
    t.assert(
      Array.from(net.forward(inputs[0])).every((v, j) => v === outs[0][j]) && net.meta.trainedBy === "imitation" && net.meta.inputSpec.rays === 9,
      "mutating a clone leaves the original untouched"
    );
    const cp = new NeuralNetwork([12, 32, 24, 7]);
    cp.copyFrom(net);
    t.assert(Array.from(cp.forward(inputs[1])).every((v, j) => v === outs[1][j]), "copyFrom copies parameters and activation");
    threw = false;
    try {
      cp.copyFrom(new NeuralNetwork([12, 8, 7]));
    } catch {
      threw = true;
    }
    t.assert(threw, "copyFrom rejects a different shape");
    t.assert(NeuralNetwork.argmax([0.1, 3, 3, -2]) === 1, "argmax returns first max index");

    // --- speed and allocation-free forward ----------------------------------
    const big = new NeuralNetwork([12, 64, 64, 7]);
    const x = Float32Array.from(randVec(12));
    const dOut = new Float32Array(7).fill(0.1);
    for (let k = 0; k < 20000; k++) {
      big.forward(x);
      big.backward(dOut);
    }
    big.zeroGrad();
    const FB = 20000;
    let t0 = performance.now();
    for (let k = 0; k < FB; k++) {
      big.forward(x);
      big.backward(dOut);
    }
    const fbUs = ((performance.now() - t0) * 1000) / FB;
    t.log(`forward+backward [12,64,64,7]: ${fbUs.toFixed(2)} µs`);

    // Allocating even 16 B/call would add 1.6 MB or trigger a GC inside the
    // loop. GCs are matched to the loop window; a GC started by earlier work
    // can still land there, so allow up to 3 trials.
    const gcStarts = [];
    const obs = new PerformanceObserver((list) => list.getEntries().forEach((e) => gcStarts.push(e.startTime)));
    obs.observe({ entryTypes: ["gc"] });
    const N = 100000;
    const first = big.forward(x);
    let same = true, clean = false, trial = null;
    for (let attempt = 1; attempt <= 3 && !clean; attempt++) {
      const heap0 = process.memoryUsage().heapUsed;
      const t1 = performance.now();
      for (let k = 0; k < N; k++) if (big.forward(x) !== first) same = false;
      const t2 = performance.now();
      const growth = process.memoryUsage().heapUsed - heap0;
      await new Promise((r) => setTimeout(r, 20)); // let GC entries arrive
      const gcs = gcStarts.filter((s) => s >= t1 && s <= t2).length;
      trial = { ns: ((t2 - t1) * 1e6) / N, growth, gcs, attempt };
      clean = gcs === 0 && growth < 256 * 1024;
    }
    obs.disconnect();
    t.log(`forward [12,64,64,7]: ${trial.ns.toFixed(0)} ns/call over ${N} calls; heap growth ${trial.growth} B, GCs in loop ${trial.gcs} (trial ${trial.attempt})`);
    t.assert(same && clean, "forward is allocation-free (same output buffer, no GC, no heap growth)", JSON.stringify(trial));

    // --- reshaping keeps what the network learned ----------------------------
    for (const hidden of ["step", "sigmoid", "relu"]) {
      const net = new NeuralNetwork([5, 12, 10, 4], { hidden });
      // Wider layers and two extra inputs (appended, silent): same outputs.
      const wide = net.reshaped([7, 20, 16, 4], { inputMap: [0, 1, 2, 3, 4, -1, -1] });
      let maxDiff = 0;
      for (let k = 0; k < 50; k++) {
        const x = randVec(5);
        const y = Array.from(net.forward(x));
        const y2 = wide.forward([...x, rand(-1, 1), rand(-1, 1)]);
        for (let j = 0; j < 4; j++) maxDiff = Math.max(maxDiff, Math.abs(y[j] - y2[j]));
      }
      t.assert(maxDiff < 1e-5, `reshaped (${hidden}): adding neurons and inputs leaves the output unchanged`, maxDiff);
    }
    {
      const net = new NeuralNetwork([5, 12, 10, 4], { hidden: "tanh" });
      const deeper = net.reshaped([5, 12, 10, 8, 4]);
      const narrow = net.reshaped([5, 6, 4]);
      t.assert(deeper.W[0].every((v, k) => v === net.W[0][k]) && deeper.W[1].every((v, k) => v === net.W[1][k]), "reshaped: an added layer keeps the layers before it");
      t.assert(narrow.W[0].every((v, k) => v === net.W[0][k % 5 + Math.floor(k / 5) * 5]) && narrow.paramCount() === 6 * 6 + 7 * 4, "reshaped: removing neurons keeps the survivors' weights");
    }
  },
};
