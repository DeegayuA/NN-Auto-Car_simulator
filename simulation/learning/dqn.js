/**
 * dqn.js — Deep Q-learning (Double DQN with experience replay).
 *
 * One network maps the inputs to a Q-value per DRIVE_ACTIONS combination.
 * Several cars act in parallel with ε-greedy exploration, each choice held
 * for `actionRepeat` frames; their transitions feed a shared replay buffer.
 * Reward per decision = progress gained / rewardScale − 0.01; a run that ends
 * adds −2 (collision), −1 (stall, reverse, oscillation) or +5 (arrival). A
 * time-out is a truncation, so its last transition still bootstraps.
 * Targets use Double DQN: y = r + γ·Q_target(s', argmax_a Q_online(s', a)).
 */

/** Fixed-size ring buffer of transitions in typed arrays. */
class ReplayBuffer {
   constructor(capacity, inputSize) {
      this.cap = capacity;
      this.n = inputSize;
      this.s = new Float32Array(capacity * inputSize);
      this.s2 = new Float32Array(capacity * inputSize);
      this.a = new Uint8Array(capacity);
      this.r = new Float32Array(capacity);
      this.done = new Uint8Array(capacity);
      this.size = 0;
      this.ptr = 0;
   }

   push(s, a, r, s2, done) {
      const i = this.ptr;
      this.s.set(s, i * this.n);
      this.s2.set(s2, i * this.n);
      this.a[i] = a;
      this.r[i] = r;
      this.done[i] = done ? 1 : 0;
      this.ptr = (this.ptr + 1) % this.cap;
      this.size = Math.min(this.size + 1, this.cap);
   }
}

const DQN_TERMINAL_REWARD = { collision: -2, stall: -1, lost: -1, reverse: -1, oscillation: -1, goal: 5 };

class DQNTrainer {
   constructor(task, cfg, hooks = {}) {
      this.id = "rl";
      this.label = "Deep RL (DQN)";
      this.task = task;
      this.cfg = cfg;
      this.hooks = hooks;
      this.budgetMs = hooks.budgetMs ?? 6;
      const n = task.inputSize();
      this.online = new NeuralNetwork([n, ...hiddenLayers(cfg.rl.hidden, [64, 64]), DRIVE_ACTIONS.length], { hidden: cfg.rl.activation });
      this.online.meta = { head: "q7", inputSpec: task.inputSpec() };
      this.target = this.online.clone();
      this.adam = new Adam(this.online, { lr: cfg.rl.learningRate, clipNorm: 10 });
      this.replay = new ReplayBuffer(cfg.rl.replaySize, n);
      this.agents = [];
      this.frame = 0;
      this.decisions = 0;
      this.transitions = 0;
      this.updates = 0;
      this.greedy = false;
      this.episodes = []; // {ret, metres, cause}
      this.tdLoss = [];
      this.lossAcc = 0;
      this.lossN = 0;
   }

   start() {
      this.agents = [];
      for (let i = 0; i < this.cfg.rl.agents; i++) this.agents.push(this.#spawn());
   }

   #spawn() {
      const ag = this.task.makeAgent(this.task.spawn(this.cfg.rl.spawnMode));
      ag.s = null; // state at the last decision
      ag.a = 0;
      ag.r = 0; // reward accumulated since that decision
      ag.hold = 0; // frames left before the next decision
      ag.ret = 0;
      ag.lastProgress = 0;
      return ag;
   }

   get epsilon() {
      if (this.greedy) return 0;
      const { epsStart, epsEnd, epsDecaySteps } = this.cfg.rl;
      return epsEnd + (epsStart - epsEnd) * Math.max(0, 1 - this.decisions / epsDecaySteps);
   }

   #choose(inputs) {
      if (Math.random() < this.epsilon) return Math.floor(Math.random() * DRIVE_ACTIONS.length);
      return NeuralNetwork.argmax(this.online.forward(inputs));
   }

   #store(ag, s2, done) {
      this.replay.push(ag.s, ag.a, ag.r, s2, done);
      this.transitions++;
   }

   step() {
      const { rl } = this.cfg;
      const scale = rl.rewardScaleM * this.task.ppm;
      for (let i = 0; i < this.agents.length; i++) {
         const ag = this.agents[i];
         const v = ag.vehicle;
         if (ag.hold <= 0) {
            const inputs = this.task.buildInputs(v);
            if (ag.s) this.#store(ag, inputs, false);
            ag.s = Float32Array.from(inputs);
            ag.a = this.#choose(inputs);
            ag.r = -0.01;
            ag.ret += -0.01;
            ag.hold = rl.actionRepeat;
            v.setAction(ag.a);
            this.decisions++;
         }
         v.step(this.task.world.borderGrid);
         const cause = ag.tracker.update(this.frame);
         ag.hold--;

         const gained = (ag.tracker.progress - ag.lastProgress) / scale;
         ag.lastProgress = ag.tracker.progress;
         ag.r += gained;
         ag.ret += gained;

         if (cause) {
            const terminal = cause in DQN_TERMINAL_REWARD;
            const bonus = terminal ? DQN_TERMINAL_REWARD[cause] : 0;
            ag.r += bonus;
            ag.ret += bonus;
            this.#store(ag, this.task.buildInputs(v), terminal);
            this.episodes.push({ ret: ag.ret, metres: ag.tracker.peakProgress / this.task.ppm, cause });
            this.agents[i] = this.#spawn();
         }
      }
      this.frame++;
      this.#learn();
   }

   #learn() {
      const { rl } = this.cfg;
      if (this.replay.size < Math.max(rl.warmup, rl.batchSize)) return;
      this.adam.lr = rl.learningRate;
      const done = deadline(this.budgetMs);
      while (this.updates < this.transitions / rl.trainEvery && !done()) this.#update();
   }

   #update() {
      const { rl } = this.cfg;
      const R = this.replay, n = R.n, B = rl.batchSize;
      const s = new Float32Array(n), s2 = new Float32Array(n);
      let lossSum = 0;
      for (let b = 0; b < B; b++) {
         const i = Math.floor(Math.random() * R.size);
         s.set(R.s.subarray(i * n, i * n + n));
         s2.set(R.s2.subarray(i * n, i * n + n));
         let y = R.r[i];
         if (!R.done[i]) {
            const best = NeuralNetwork.argmax(this.online.forward(s2));
            y += rl.gamma * this.target.forward(s2)[best];
         }
         const q = this.online.forward(s); // last forward = s, so backward uses its activations
         const { loss, grad } = Losses.huberAction(q, R.a[i], y);
         this.online.backward(grad);
         lossSum += loss;
      }
      this.adam.step(1 / B);
      this.updates++;
      this.lossAcc += lossSum / B;
      this.lossN++;
      if (this.lossN >= 50) {
         this.tdLoss.push(this.lossAcc / this.lossN);
         this.lossAcc = 0;
         this.lossN = 0;
      }
      if (this.updates % rl.targetSync === 0) this.target.copyFrom(this.online);
   }

   get lead() {
      return leadAgent(this.agents);
   }

   leadNet() {
      const lead = this.lead;
      if (lead?.vehicle.inputs) this.online.forward(lead.vehicle.inputs);
      return this.online;
   }

   #recent(key, k = 50) {
      const e = this.episodes.slice(-k);
      return e.length ? e.reduce((s, x) => s + x[key], 0) / e.length : NaN;
   }

   stats() {
      return [
         { label: "Episodes", value: this.episodes.length.toLocaleString() },
         { label: "Return (avg 50)", value: fmt(this.#recent("ret"), 2) },
         { label: "Progress (avg 50)", value: `${fmt(this.#recent("metres"))} m` },
         { label: "ε (exploration)", value: fmt(this.epsilon, 2) },
         { label: "Replay", value: this.replay.size.toLocaleString() },
         { label: "Updates", value: this.updates.toLocaleString() },
         { label: "TD loss", value: fmt(this.tdLoss[this.tdLoss.length - 1], 4) },
         { label: "Mode", value: this.greedy ? "Greedy" : "Exploring" },
      ];
   }

   series() {
      return [
         { id: "return", title: "Episode return (moving avg 50)", lines: [{ label: "Return", values: downsample(movingAverage(this.episodes.map((e) => e.ret))) }] },
         { id: "progress", title: "Progress per episode (m, moving avg 50)", lines: [{ label: "Progress", values: downsample(movingAverage(this.episodes.map((e) => e.metres))) }] },
         { id: "loss", title: "TD loss (Huber)", lines: [{ label: "Loss", values: downsample(this.tdLoss) }] },
      ];
   }

   actions() {
      return [
         { id: "toggleGreedy", label: this.greedy ? "Resume exploring" : "Greedy (no exploration)" },
         { id: "resetAgent", label: "Reset network" },
      ];
   }

   command(id) {
      if (id === "toggleGreedy") this.greedy = !this.greedy;
      if (id === "resetAgent") {
         Object.assign(this, new DQNTrainer(this.task, this.cfg, this.hooks));
         this.start();
      }
   }

   brain() {
      return stampBrain(this.online, this.task, "deep Q-learning", { episodes: this.episodes.length, updates: this.updates });
   }

   loadBrain(net) {
      if (!net.isCompatible(this.task.inputSize(), DRIVE_ACTIONS.length) || net.hidden === "step") return false;
      this.online = net.clone();
      this.target = net.clone();
      this.adam = new Adam(this.online, { lr: this.cfg.rl.learningRate, clipNorm: 10 });
      this.decisions = Math.max(this.decisions, this.cfg.rl.epsDecaySteps); // a trained network needs no random exploration
      return true;
   }

   dispose() {}
}
