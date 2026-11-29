/**
 * evolution.js — Neuroevolution, the Milestone 1 core method.
 *
 * Each generation every genome drives one car from the same start. Fitness is
 * the furthest progress along the road network (metres), plus an arrival
 * bonus on the destination task. Reproduction (cfg.evo.selection):
 *   roulette    fitness-proportional parents, uniform crossover, Gaussian
 *               mutation, elitism (the Milestone 1 operator)
 *   tournament  as roulette with k-way tournaments
 *   clone       the v2.1 prototype: the best genome copied to every child,
 *               one copy kept unchanged, the rest mutated
 */
class EvolutionTrainer {
   constructor(task, cfg, hooks = {}) {
      this.id = "evolution";
      this.label = "Neuroevolution";
      this.task = task;
      this.cfg = cfg;
      this.hooks = hooks;
      this.population = null; // NeuralNetwork[]
      this.agents = [];
      this.generation = 0;
      this.frame = 0;
      this.history = []; // {best, mean, causes: {cause: share}}
      this.bestFitness = -Infinity;
      this.bestNet = null;
      this.sigma = cfg.evo.mutationSigma;
      this.stale = 0;
   }

   start() {
      if (!this.population) this.population = this.#freshPopulation(null);
      this.#beginGeneration();
   }

   #freshPopulation(seed) {
      const n = this.cfg.evo.population;
      const out = [];
      for (let i = 0; i < n; i++) {
         if (!seed) {
            out.push(makeActuatorNet(this.task, this.cfg));
         } else {
            const child = seed.clone();
            if (i > 0) this.#mutate(child, this.cfg.evo.mutationRate, this.cfg.evo.mutationSigma);
            out.push(child);
         }
      }
      return out;
   }

   #beginGeneration() {
      const { episode } = this.cfg;
      // Optionally a different route every generation (Milestone 1: the same start).
      // Driving as far as possible is scored from the start, so there a new
      // route means a new start; with a destination it means a new destination.
      // A start or destination the user placed never moves.
      const explore = episode.task !== "destination", t = this.task;
      if (!t.startLocked && (episode.goalMode === "both" || (episode.goalMode === "random" && explore))) t.randomizeStart();
      if (!t.goalLocked && episode.goalMode !== "fixed") t.randomizeGoal();
      const shared = this.task.spawn(episode.spawnMode);
      this.agents = this.population.map((net) => ({
         ...this.task.makeAgent(episode.spawnMode === "start" ? shared : this.task.spawn(episode.spawnMode)),
         net,
      }));
      this.frame = 0;
      this.generation++;
   }

   step() {
      let alive = 0;
      for (const ag of this.agents) {
         stepAgent(this.task, ag, this.frame, (a, inputs) => driveWithActuatorNet(a.vehicle, a.net, inputs));
         if (ag.vehicle.alive) alive++;
      }
      this.frame++;
      const limit = this.cfg.episode.maxSeconds * 60; // 0 = unlimited
      if (alive === 0 || (limit > 0 && this.frame >= limit)) this.#endGeneration();
   }

   fitness(ag) {
      const t = ag.tracker;
      let f = t.peakProgress / this.task.ppm;
      // Optional speed reward: up to (1 + w)× for driving at full speed on average.
      f *= 1 + this.cfg.evo.speedReward * t.speedRatio;
      if (t.success) {
         // Arrival bonus, plus up to 100 m for arriving quickly (relative to the limit, or to 10 min).
         const limit = (this.cfg.episode.maxSeconds || 600) * 60;
         f += this.cfg.evo.goalBonus + 100 * Math.max(0, 1 - t.frames / limit);
      }
      return f;
   }

   #endGeneration() {
      const scored = this.agents.map((ag) => ({ net: ag.net, fitness: this.fitness(ag), cause: ag.vehicle.cause || "timeout" }));
      scored.sort((a, b) => b.fitness - a.fitness);
      const best = scored[0];
      const mean = scored.reduce((s, x) => s + x.fitness, 0) / scored.length;
      const causes = {};
      for (const s of scored) causes[s.cause] = (causes[s.cause] || 0) + 1 / scored.length;
      this.history.push({ best: best.fitness, mean, causes });

      if (best.fitness > this.bestFitness * 1.01 || this.bestNet === null) {
         const first = this.bestNet === null;
         if (!first && best.fitness > this.bestFitness) {
            this.hooks.emit?.("toast", { message: `Generation ${this.generation}: new best ${fmt(best.fitness)} m`, kind: "success" });
         }
         this.bestFitness = Math.max(this.bestFitness, best.fitness);
         this.bestNet = best.net.clone();
         this.stale = 0;
         this.sigma = this.cfg.evo.mutationSigma;
      } else if (++this.stale >= 5 && this.cfg.evo.adaptive) {
         this.sigma = Math.min(1.5, this.sigma * 1.3);
         this.stale = 0;
      }
      if (!this.cfg.evo.adaptive) this.sigma = this.cfg.evo.mutationSigma;

      this.population = this.#reproduce(scored);
      this.#beginGeneration();
   }

   #reproduce(scored) {
      const { evo } = this.cfg;
      const n = evo.population;
      const next = [];
      if (evo.selection === "clone") {
         for (let i = 0; i < n; i++) {
            const child = scored[0].net.clone();
            if (i > 0) this.#mutate(child, i % 5 === 0 ? 0.5 : evo.mutationRate, this.sigma);
            next.push(child);
         }
         return next;
      }

      for (let i = 0; i < Math.min(evo.eliteCount, scored.length, n); i++) next.push(scored[i].net.clone());
      const pick = evo.selection === "tournament" ? () => this.#tournament(scored) : this.#rouletteWheel(scored);
      while (next.length < n) {
         const a = pick();
         const child = Math.random() < evo.crossoverRate ? this.#crossover(a, pick()) : a.clone();
         this.#mutate(child, evo.mutationRate, this.sigma);
         next.push(child);
      }
      return next;
   }

   /** Fitness-proportional selection on fitness shifted to be positive. */
   #rouletteWheel(scored) {
      const min = scored[scored.length - 1].fitness;
      const cum = [];
      let total = 0;
      for (const s of scored) {
         total += s.fitness - min + 1e-6;
         cum.push(total);
      }
      return () => {
         const r = Math.random() * total;
         let lo = 0, hi = cum.length - 1;
         while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (cum[mid] < r) lo = mid + 1;
            else hi = mid;
         }
         return scored[lo].net;
      };
   }

   #tournament(scored) {
      let best = null;
      for (let i = 0; i < this.cfg.evo.tournamentSize; i++) {
         const c = scored[Math.floor(Math.random() * scored.length)];
         if (!best || c.fitness > best.fitness) best = c;
      }
      return best.net;
   }

   /** Uniform crossover over every weight and bias. */
   #crossover(a, b) {
      const pa = a.getParams(), pb = b.getParams();
      for (let i = 0; i < pa.length; i++) if (Math.random() < 0.5) pa[i] = pb[i];
      const child = a.clone();
      child.setParams(pa);
      return child;
   }

   /** Gaussian mutation: each parameter moves by N(0, σ²) with probability `rate`. */
   #mutate(net, rate, sigma) {
      const p = net.getParams();
      for (let i = 0; i < p.length; i++) if (Math.random() < rate) p[i] += sigma * randomGaussian();
      net.setParams(p);
   }

   get lead() {
      return leadAgent(this.agents);
   }

   leadNet() {
      const lead = this.lead;
      if (!lead) return null;
      if (lead.vehicle.inputs) lead.net.forward(lead.vehicle.inputs);
      return lead.net;
   }

   stats() {
      const alive = this.agents.filter((a) => a.vehicle.alive).length;
      const ppm = this.task.ppm;
      const genBest = this.agents.reduce((m, a) => Math.max(m, a.tracker.peakProgress), 0) / ppm;
      const last = this.history[this.history.length - 1];
      return [
         // Finished generations + 1. this.generation itself also counts a
         // generation restarted by loadBrain, and the training loops in
         // experiments/ and tools/ step on it, so it is left as it is.
         { label: "Generation", value: String(this.history.length + 1) },
         { label: "Alive", value: `${alive} / ${this.agents.length}` },
         { label: "Best this gen", value: `${fmt(genBest)} m` },
         { label: "Best ever", value: `${fmt(this.bestFitness)} m`, hint: "Furthest progress along the road network from the start" },
         { label: "Last gen mean", value: last ? `${fmt(last.mean)} m` : "–" },
         { label: "Collisions", value: last ? pct(last.causes.collision || 0) : "–", hint: "Share of the last finished generation's cars that crashed" },
         { label: "Mutation σ", value: fmt(this.sigma, 2) },
         { label: "Selection", value: this.cfg.evo.selection },
      ];
   }

   series() {
      const h = this.history;
      return [
         {
            id: "fitness",
            title: "Fitness per generation (m)",
            lines: [
               { label: "Best", values: downsample(h.map((x) => x.best)) },
               { label: "Mean", values: downsample(h.map((x) => x.mean)) },
            ],
         },
         {
            id: "causes",
            title: "How runs ended (% of cars)",
            // Order picks the palette colour: collision red, timeout (survived) green.
            lines: ["stall", "timeout", "lost", "collision"].map((c) => ({
               label: c === "lost" ? "No progress" : c[0].toUpperCase() + c.slice(1),
               values: downsample(h.map((x) => 100 * (x.causes[c] || 0))),
            })),
         },
      ];
   }

   actions() {
      return [
         { id: "nextGeneration", label: "Next generation" },
         { id: "resetPopulation", label: "New random population" },
      ];
   }

   command(id) {
      if (id === "nextGeneration") this.#endGeneration();
      if (id === "resetPopulation") {
         this.population = null;
         this.history = [];
         this.generation = 0;
         this.bestNet = null;
         this.bestFitness = -Infinity;
         this.start();
      }
   }

   brain() {
      const net = this.bestNet || this.population?.[0];
      return net ? stampBrain(net, this.task, "neuroevolution", { generation: this.generation, bestFitnessM: Math.round(this.bestFitness) }) : null;
   }

   loadBrain(net) {
      if (!net.isCompatible(this.task.inputSize(), ACTUATORS.length)) return false;
      this.population = this.#freshPopulation(net);
      this.bestNet = net.clone();
      this.#beginGeneration();
      return true;
   }

   dispose() {}
}
