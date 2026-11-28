/**
 * imitation.js — Imitation learning with DAgger (Ross et al., 2011).
 *
 * A teacher labels every state the cars visit with the four actuator flags it
 * would use; the student network (same inputs and head as the evolved one)
 * is trained on them by backpropagation with binary cross-entropy and Adam.
 * Cars execute the teacher's controls with probability β and the student's
 * otherwise, and β decays each iteration, so the dataset grows to cover the
 * states the student itself reaches. Teachers: the map-aware autopilot (a
 * privileged teacher: the student sees only the beams), the FSM baseline, or
 * the keyboard.
 */

/** Growing (inputs, flags) dataset; every 10th sample is held out for validation. */
class DemoDataset {
   constructor(inputSize, capacity) {
      this.n = inputSize;
      this.cap = capacity;
      this.X = new Float32Array(capacity * inputSize);
      this.Y = new Uint8Array(capacity * 4);
      this.size = 0;
      this.valCap = Math.max(100, Math.floor(capacity / 10));
      this.VX = new Float32Array(this.valCap * inputSize);
      this.VY = new Uint8Array(this.valCap * 4);
      this.valSize = 0;
      this.seen = 0;
   }

   add(inputs, flags) {
      this.seen++;
      let X = this.X, Y = this.Y, i;
      if (this.seen % 10 === 0) {
         X = this.VX;
         Y = this.VY;
         i = this.valSize < this.valCap ? this.valSize++ : Math.floor(Math.random() * this.valCap);
      } else if (this.size < this.cap) {
         i = this.size++;
      } else {
         i = Math.floor(Math.random() * this.cap); // keep a random subset once full
      }
      X.set(inputs, i * this.n);
      Y[i * 4] = flags.forward ? 1 : 0;
      Y[i * 4 + 1] = flags.left ? 1 : 0;
      Y[i * 4 + 2] = flags.right ? 1 : 0;
      Y[i * 4 + 3] = flags.reverse ? 1 : 0;
   }

   /** Positive-class weights sqrt(neg/pos) per actuator, clipped to [0.2, 5]. */
   posWeights() {
      const pos = [0, 0, 0, 0];
      for (let i = 0; i < this.size; i++) for (let k = 0; k < 4; k++) pos[k] += this.Y[i * 4 + k];
      return new Float32Array(pos.map((p) => clamp(Math.sqrt((this.size - p + 1) / (p + 1)), 0.2, 5)));
   }
}

class ImitationTrainer {
   constructor(task, cfg, hooks = {}, { teacher = null } = {}) {
      this.id = "imitation";
      this.label = "Imitation learning (DAgger)";
      this.task = task;
      this.cfg = cfg;
      this.hooks = hooks;
      this.teacherKind = teacher || cfg.il.teacher;
      this.budgetMs = hooks.budgetMs ?? 6;
      this.net = makeActuatorNet(task, cfg, { gradient: true });
      this.adam = new Adam(this.net, { lr: cfg.il.learningRate });
      this.data = new DemoDataset(task.inputSize(), cfg.il.maxDataset);
      this.agents = [];
      this.frame = 0;
      this.phase = "collect";
      this.iteration = 1;
      this.iterationsTarget = cfg.il.iterations;
      this.beta = cfg.il.betaStart;
      this.collected = 0;
      this.train = null; // {order, epoch, pos, lossSum, n, posW}
      this.lossHistory = []; // per epoch {train, val, acc, actAcc}
      this.iterHistory = []; // per iteration {student, teacher}
      this.studentRuns = [];
      this.teacherRuns = [];
      this.studentDrives = this.teacherKind !== "human";
      this.keyboard = null;
      this.autopilot = new Autopilot(task);
      this.fsm = new FsmController(cfg);
      this.labels = new Float32Array(4);
   }

   start() {
      if (this.teacherKind === "human" && typeof window !== "undefined") this.keyboard = new KeyboardDriver(window);
      const k = this.teacherKind === "human" ? 1 : this.cfg.il.agents;
      this.agents = [];
      for (let i = 0; i < k; i++) this.agents.push(this.#spawn());
   }

   #spawn() {
      const mode = this.teacherKind === "human" ? "start" : this.cfg.il.spawnMode;
      return { ...this.task.makeAgent(this.task.spawn(mode)), studentDecisions: 0, decisions: 0 };
   }

   /** The teacher's four actuator flags for this car. */
   #teacherFlags(vehicle, inputs) {
      if (this.teacherKind === "fsm") return this.fsm.act(inputs);
      if (this.teacherKind === "human") return this.keyboard ? this.keyboard.controls() : DRIVE_ACTIONS[3];
      return DRIVE_ACTIONS[this.autopilot.act(vehicle)];
   }

   step() {
      const human = this.teacherKind === "human";
      const evaluating = this.phase === "evaluate";
      for (let i = 0; i < this.agents.length; i++) {
         const ag = this.agents[i];
         ag.tracker.human = human && !this.studentDrives; // see EpisodeTracker.human
         const cause = stepAgent(this.task, ag, this.frame, (a, inputs) => {
            const t = this.#teacherFlags(a.vehicle, inputs);
            const record = human ? this.keyboard?.anyKey || Math.abs(a.vehicle.speed) > 0.05 : !evaluating;
            if (record && !(human && this.studentDrives)) {
               this.data.add(inputs, t);
               this.collected++;
            }
            const useStudent = human ? this.studentDrives : evaluating || Math.random() >= this.beta;
            a.decisions++;
            if (useStudent) {
               a.studentDecisions++;
               driveWithActuatorNet(a.vehicle, this.net, inputs);
            } else {
               a.vehicle.setControls(t.forward, t.left, t.right, t.reverse);
            }
         });
         if (cause) {
            const metres = ag.tracker.peakProgress / this.task.ppm;
            const share = ag.decisions ? ag.studentDecisions / ag.decisions : 0;
            if (share > 0.5) this.studentRuns.push({ metres, cause });
            else if (share === 0) this.teacherRuns.push({ metres, cause });
            this.agents[i] = this.#spawn();
         }
      }
      this.frame++;

      if (!human && this.phase === "collect" && this.collected >= this.cfg.il.samplesPerIter) this.#beginTraining();
      if (this.phase === "train") this.#trainChunk();
   }

   #beginTraining() {
      if (this.data.size < this.cfg.il.batchSize) return;
      this.phase = "train";
      this.train = {
         epoch: 0, pos: 0, lossSum: 0, n: 0,
         order: this.#shuffled(this.data.size),
         posW: this.cfg.il.classWeighting ? this.data.posWeights() : null,
      };
   }

   #shuffled(n) {
      const order = new Uint32Array(n);
      for (let i = 0; i < n; i++) order[i] = i;
      for (let i = n - 1; i > 0; i--) {
         const j = Math.floor(Math.random() * (i + 1));
         const t = order[i];
         order[i] = order[j];
         order[j] = t;
      }
      return order;
   }

   /** Minibatch Adam updates until the step's time budget is used. */
   #trainChunk() {
      const { il } = this.cfg;
      this.adam.lr = il.learningRate;
      const tr = this.train;
      const n = this.data.n;
      const done = deadline(this.budgetMs);
      const x = new Float32Array(n);
      do {
         const end = Math.min(tr.pos + il.batchSize, tr.order.length);
         for (let b = tr.pos; b < end; b++) {
            const idx = tr.order[b];
            x.set(this.data.X.subarray(idx * n, idx * n + n));
            for (let k = 0; k < 4; k++) this.labels[k] = this.data.Y[idx * 4 + k];
            const z = this.net.forward(x);
            const { loss, grad } = Losses.bceWithLogits(z, this.labels, tr.posW);
            this.net.backward(grad);
            tr.lossSum += loss;
            tr.n++;
         }
         this.adam.step(1 / Math.max(1, end - tr.pos));
         tr.pos = end;
         if (tr.pos >= tr.order.length) {
            const val = this.#validate();
            this.lossHistory.push({ train: tr.lossSum / Math.max(1, tr.n), val: val.loss, acc: val.acc, actAcc: val.actAcc });
            tr.epoch++;
            tr.pos = 0;
            tr.lossSum = 0;
            tr.n = 0;
            tr.order = this.#shuffled(this.data.size);
            if (tr.epoch >= il.epochs) {
               this.#endIteration();
               return;
            }
         }
      } while (!done());
   }

   /** Validation BCE and exact-match accuracy (all four flags right). */
   #validate() {
      const n = this.data.n;
      const m = this.data.valSize;
      const x = new Float32Array(n);
      let loss = 0, exact = 0, per = 0;
      for (let i = 0; i < m; i++) {
         x.set(this.data.VX.subarray(i * n, i * n + n));
         for (let k = 0; k < 4; k++) this.labels[k] = this.data.VY[i * 4 + k];
         const z = this.net.forward(x);
         loss += Losses.bceWithLogits(z, this.labels, null).loss;
         let all = true;
         for (let k = 0; k < 4; k++) {
            if ((z[k] > 0 ? 1 : 0) === this.labels[k]) per++;
            else all = false;
         }
         if (all) exact++;
      }
      return { loss: loss / Math.max(1, m), acc: exact / Math.max(1, m), actAcc: per / Math.max(1, 4 * m) };
   }

   #endIteration() {
      this.iterHistory.push({ student: this.studentProgress(), teacher: this.teacherProgress() });
      const last = this.lossHistory[this.lossHistory.length - 1];
      this.hooks.emit?.("toast", { message: `DAgger iteration ${this.iteration}: validation accuracy ${pct(last?.acc)}`, kind: "success" });
      this.iteration++;
      this.beta *= this.cfg.il.betaDecay;
      this.collected = 0;
      this.phase = this.teacherKind === "human" || this.iteration <= this.iterationsTarget ? "collect" : "evaluate";
   }

   get lead() {
      return leadAgent(this.agents);
   }

   leadNet() {
      const lead = this.lead;
      if (lead?.vehicle.inputs) this.net.forward(lead.vehicle.inputs);
      return this.net;
   }

   /** Mean progress of the last runs the student mostly drove itself. */
   studentProgress(last = 30) {
      const r = this.studentRuns.slice(-last);
      return r.length ? r.reduce((s, x) => s + x.metres, 0) / r.length : NaN;
   }

   teacherProgress(last = 30) {
      const r = this.teacherRuns.slice(-last);
      return r.length ? r.reduce((s, x) => s + x.metres, 0) / r.length : NaN;
   }

   stats() {
      const last = this.lossHistory[this.lossHistory.length - 1];
      const phase = { collect: "Collecting", train: "Training", evaluate: "Student drives" }[this.phase];
      return [
         { label: "Phase", value: this.teacherKind === "human" && this.studentDrives ? "Student drives" : phase },
         { label: "Iteration", value: `${Math.min(this.iteration, this.iterationsTarget)} / ${this.iterationsTarget}` },
         { label: "Val accuracy", value: last ? pct(last.acc) : "–", hint: "All four actuator flags predicted correctly" },
         { label: "Student progress", value: `${fmt(this.studentProgress())} m`, hint: "Mean over the last 30 runs the student drove itself" },
         { label: "Teacher progress", value: `${fmt(this.teacherProgress())} m` },
         { label: "Samples", value: (this.data.size + this.data.valSize).toLocaleString() },
         { label: "β (teacher share)", value: fmt(this.beta, 2) },
         { label: "Loss (train / val)", value: last ? `${fmt(last.train, 3)} / ${fmt(last.val, 3)}` : "–" },
      ];
   }

   series() {
      const h = this.lossHistory;
      return [
         { id: "loss", title: "Binary cross-entropy per epoch", lines: [
            { label: "Train", values: downsample(h.map((x) => x.train)) },
            { label: "Validation", values: downsample(h.map((x) => x.val)) },
         ] },
         { id: "acc", title: "Validation accuracy (%)", lines: [
            { label: "All four flags", values: downsample(h.map((x) => 100 * x.acc)) },
            { label: "Per actuator", values: downsample(h.map((x) => 100 * x.actAcc)) },
         ] },
         { id: "progress", title: "Progress per iteration (m)", lines: [
            { label: "Student", values: this.iterHistory.map((x) => (Number.isFinite(x.student) ? x.student : 0)) },
            { label: "Teacher", values: this.iterHistory.map((x) => (Number.isFinite(x.teacher) ? x.teacher : 0)) },
         ] },
      ];
   }

   actions() {
      if (this.teacherKind === "human") {
         return [
            { id: "trainNow", label: "Train on my driving", primary: true, disabled: this.data.size < this.cfg.il.batchSize || this.phase === "train" },
            { id: "toggleStudent", label: this.studentDrives ? "I drive" : "Let the student drive" },
            { id: "clearData", label: "Clear recordings" },
         ];
      }
      return [
         { id: "trainNow", label: "Train now", disabled: this.phase === "train" || this.data.size < this.cfg.il.batchSize },
         { id: "continue", label: "More DAgger iterations", disabled: this.phase !== "evaluate" },
         { id: "evaluate", label: "Student only", disabled: this.phase === "evaluate" },
         { id: "clearData", label: "Clear dataset" },
      ];
   }

   command(id) {
      if (id === "trainNow") this.#beginTraining();
      if (id === "continue") {
         this.iterationsTarget = this.iteration + this.cfg.il.iterations - 1;
         this.phase = "collect";
      }
      if (id === "evaluate") this.phase = "evaluate";
      if (id === "toggleStudent") this.studentDrives = !this.studentDrives;
      if (id === "clearData") {
         this.data = new DemoDataset(this.task.inputSize(), this.cfg.il.maxDataset);
         this.collected = 0;
      }
   }

   brain() {
      const last = this.lossHistory[this.lossHistory.length - 1];
      return stampBrain(this.net, this.task, "imitation (DAgger)", {
         teacher: this.teacherKind,
         iterations: this.iteration - 1,
         valAccuracy: last ? +last.acc.toFixed(3) : null,
      });
   }

   loadBrain(net) {
      if (!net.isCompatible(this.task.inputSize(), ACTUATORS.length)) return false;
      if (net.sizes.join() === this.net.sizes.join()) this.net.copyFrom(net);
      else this.net = net.clone();
      if (this.net.hidden === "step") this.net.hidden = "sigmoid"; // keep it trainable
      this.adam = new Adam(this.net, { lr: this.cfg.il.learningRate });
      return true;
   }

   dispose() {
      this.keyboard?.dispose();
   }
}
