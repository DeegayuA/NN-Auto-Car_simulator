/**
 * modes.js — The remaining modes and the mode registry.
 *
 *   hybrid     DAgger pre-training, then neuroevolution seeded with the student
 *   fsm, pid   the Milestone 1 rule-based baselines
 *   autopilot  the map-aware teacher driving on its own
 *   manual     keyboard driving
 *   showcase   one car driven by a saved or pretrained network, no learning
 */

class HybridTrainer {
   constructor(task, cfg, hooks = {}) {
      this.id = "hybrid";
      this.label = "Hybrid (DAgger → evolution)";
      this.task = task;
      this.cfg = cfg;
      this.hooks = hooks;
      this.inner = new ImitationTrainer(task, cfg, hooks, { teacher: cfg.il.teacher === "human" ? "fsm" : cfg.il.teacher });
      this.phase = "imitation";
   }

   start() {
      this.inner.start();
   }

   step() {
      this.inner.step();
      if (this.phase === "imitation" && this.inner.phase === "evaluate") this.#toEvolution();
   }

   #toEvolution() {
      const student = this.inner.net.clone();
      this.inner.dispose();
      this.inner = new EvolutionTrainer(this.task, this.cfg, this.hooks);
      this.inner.loadBrain(student);
      this.phase = "evolution";
      this.hooks.emit?.("toast", { message: "Pre-training done — evolution now fine-tunes the student", kind: "success" });
   }

   get agents() {
      return this.inner.agents;
   }

   get lead() {
      return this.inner.lead;
   }

   leadNet() {
      return this.inner.leadNet();
   }

   stats() {
      return [{ label: "Phase", value: this.phase === "imitation" ? "1 · Imitation" : "2 · Evolution" }, ...this.inner.stats()];
   }

   series() {
      return this.inner.series();
   }

   actions() {
      return this.phase === "imitation"
         ? [{ id: "skipToEvolution", label: "Start evolution now", primary: true }, ...this.inner.actions()]
         : this.inner.actions();
   }

   command(id, arg) {
      if (id === "skipToEvolution" && this.phase === "imitation") this.#toEvolution();
      else this.inner.command(id, arg);
   }

   brain() {
      const b = this.inner.brain();
      if (b) b.meta.trainedBy = `hybrid: ${b.meta.trainedBy}`;
      return b;
   }

   loadBrain(net) {
      if (this.phase === "imitation") this.#toEvolution();
      return this.inner.loadBrain(net);
   }

   dispose() {
      this.inner.dispose();
   }
}

/** Base for modes with a few cars that restart when their run ends. */
class SingleDriverTrainer {
   constructor(task, cfg, hooks, { id, label, spawnMode = "start" }) {
      this.id = id;
      this.label = label;
      this.task = task;
      this.cfg = cfg;
      this.hooks = hooks;
      this.spawnMode = spawnMode;
      this.agents = [];
      this.frame = 0;
      this.runs = []; // {metres, cause, seconds}
      this.batch = false;
      this.human = false; // see EpisodeTracker.human
   }

   start() {
      this.agents = [this.#spawn()];
   }

   #spawn() {
      const ag = this.task.makeAgent(this.task.spawn(this.batch ? "route" : this.spawnMode));
      ag.tracker.human = this.human;
      return ag;
   }

   /** Subclasses set the controls for one car. */
   drive(agent, inputs) {}

   step() {
      for (let i = 0; i < this.agents.length; i++) {
         const ag = this.agents[i];
         const cause = stepAgent(this.task, ag, this.frame, (a, inputs) => this.drive(a, inputs));
         if (cause) {
            this.runs.push({ metres: ag.tracker.peakProgress / this.task.ppm, cause, seconds: ag.tracker.frames / 60 });
            this.agents[i] = this.#spawn();
         }
      }
      this.frame++;
   }

   get lead() {
      return leadAgent(this.agents);
   }

   leadNet() {
      return null;
   }

   stats() {
      const lead = this.lead;
      const r = this.runs;
      const mean = r.length ? r.reduce((s, x) => s + x.metres, 0) / r.length : NaN;
      const best = r.reduce((m, x) => Math.max(m, x.metres), 0);
      const crashes = r.length ? r.filter((x) => x.cause === "collision").length / r.length : NaN;
      const arrivals = r.filter((x) => x.cause === "goal").length;
      return [
         { label: "Speed", value: lead ? `${fmt(lead.vehicle.speedKmh())} km/h` : "–" },
         { label: "Progress", value: lead ? `${fmt(lead.tracker.progress / this.task.ppm)} m` : "–" },
         { label: "Runs", value: String(r.length) },
         { label: "Mean progress", value: `${fmt(mean)} m` },
         { label: "Best", value: `${fmt(best)} m` },
         { label: "Collisions", value: pct(crashes) },
         { label: "Arrivals", value: String(arrivals) },
         { label: "Last end", value: r.length ? r[r.length - 1].cause : "–" },
      ];
   }

   series() {
      return [{ id: "runs", title: "Progress per run (m)", lines: [{ label: "Progress", values: downsample(this.runs.map((x) => x.metres)) }] }];
   }

   actions() {
      return [{ id: "toggleBatch", label: this.batch ? "Back to one car" : "Run 20 cars" }, { id: "restart", label: "Restart" }];
   }

   command(id) {
      if (id === "toggleBatch") this.batch = !this.batch;
      if (id === "toggleBatch" || id === "restart") {
         this.agents = [];
         for (let i = 0; i < (this.batch ? 20 : 1); i++) this.agents.push(this.#spawn());
      }
   }

   brain() {
      return null;
   }

   loadBrain() {
      return false;
   }

   dispose() {}
}

class BaselineTrainer extends SingleDriverTrainer {
   constructor(task, cfg, hooks, kind) {
      super(task, cfg, hooks, { id: kind, label: kind === "fsm" ? "Rule-based FSM" : "Rule-based PID" });
      this.controller = kind === "fsm" ? new FsmController(cfg) : new PidController(cfg);
   }

   drive(agent, inputs) {
      const o = this.controller.act(inputs);
      agent.vehicle.setControls(o.forward, o.left, o.right, o.reverse);
   }
}

class FsmTrainer extends BaselineTrainer {
   constructor(task, cfg, hooks = {}) {
      super(task, cfg, hooks, "fsm");
   }
}

class PidTrainer extends BaselineTrainer {
   constructor(task, cfg, hooks = {}) {
      super(task, cfg, hooks, "pid");
   }
}

class AutopilotTrainer extends SingleDriverTrainer {
   constructor(task, cfg, hooks = {}) {
      super(task, cfg, hooks, { id: "autopilot", label: "Autopilot (teacher)" });
      this.pilot = new Autopilot(task);
   }

   drive(agent) {
      agent.vehicle.setAction(this.pilot.act(agent.vehicle));
   }
}

class ManualTrainer extends SingleDriverTrainer {
   constructor(task, cfg, hooks = {}) {
      super(task, cfg, hooks, { id: "manual", label: "Drive yourself" });
      this.keyboard = null;
      this.human = true;
   }

   start() {
      if (typeof window !== "undefined") this.keyboard = new KeyboardDriver(window);
      super.start();
   }

   drive(agent) {
      const c = this.keyboard ? this.keyboard.controls() : { forward: false, left: false, right: false, reverse: false };
      agent.vehicle.setControls(c.forward, c.left, c.right, c.reverse);
   }

   actions() {
      return [{ id: "restart", label: "Restart" }];
   }

   dispose() {
      this.keyboard?.dispose();
   }
}

class ShowcaseTrainer extends SingleDriverTrainer {
   constructor(task, cfg, hooks = {}) {
      super(task, cfg, hooks, { id: "showcase", label: "Showcase", spawnMode: cfg.episode.spawnMode });
      this.net = null;
   }

   drive(agent, inputs) {
      if (this.net) driveWithNet(agent.vehicle, this.net, inputs);
   }

   leadNet() {
      const lead = this.lead;
      if (this.net && lead?.vehicle.inputs) this.net.forward(lead.vehicle.inputs);
      return this.net;
   }

   stats() {
      if (!this.net) return [{ label: "Network", value: "Load or train a brain first" }];
      return [{ label: "Network", value: this.net.meta?.trainedBy || "loaded" }, ...super.stats()];
   }

   brain() {
      return this.net;
   }

   loadBrain(net) {
      const out = net.sizes[net.sizes.length - 1];
      if (!net.isCompatible(this.task.inputSize(), out) || (out !== ACTUATORS.length && out !== DRIVE_ACTIONS.length)) return false;
      this.net = net.clone();
      this.command("restart");
      return true;
   }
}

const TRAINERS = {
   evolution: EvolutionTrainer,
   imitation: ImitationTrainer,
   rl: DQNTrainer,
   hybrid: HybridTrainer,
   fsm: FsmTrainer,
   pid: PidTrainer,
   autopilot: AutopilotTrainer,
   manual: ManualTrainer,
   showcase: ShowcaseTrainer,
};

const MODE_INFO = [
   { id: "evolution", label: "Neuroevolution", description: "Milestone 1 core: 100 cars, 5-12-10-4 network, roulette selection, crossover and mutation." },
   { id: "imitation", label: "Imitation learning", description: "Extension: a teacher drives, the network learns its actuator choices by backpropagation (DAgger)." },
   { id: "rl", label: "Deep RL (DQN)", description: "Extension: Double DQN learns from rewards with experience replay; 16 cars share one network." },
   { id: "hybrid", label: "Hybrid", description: "Extension: imitation pre-training, then evolution fine-tunes the student." },
   { id: "fsm", label: "Rule-based FSM", description: "Milestone 1 baseline: turns towards the freer side, lifts off when the centre beam is close." },
   { id: "pid", label: "Rule-based PID", description: "Milestone 1 baseline: proportional steering on the left/right beam imbalance." },
   { id: "autopilot", label: "Autopilot", description: "The map-aware teacher: follows the route with pure pursuit." },
   { id: "manual", label: "Drive yourself", description: "Arrow keys or WASD." },
   { id: "showcase", label: "Showcase", description: "One car driven by your saved network or the pretrained champion." },
];
