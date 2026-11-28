/**
 * The cars must measurably learn: neuroevolution (Milestone 1 defaults), DAgger
 * imitation and DQN on the bundled Kadawatha extract. Measured values are
 * printed so thresholds can be judged, not just passed.
 */
function setup(t, seed, tweak = () => {}) {
   const sim = t.loadSim({ seed, bundles: ["kadawatha"] });
   const cfg = sim.Config.defaults();
   cfg.episode.maxSeconds = 60; // bound test runtime
   tweak(cfg);
   const md = sim.OsmImporter.buildMapData(sim.window.OSM_BUNDLES.kadawatha, { pixelsPerMeter: cfg.world.pixelsPerMeter });
   const world = sim.SimulationWorld.build(md, cfg);
   const task = new sim.DrivingTask(world, cfg);
   return { sim, cfg, task };
}

module.exports = {
   name: "learning",
   async run(t) {
      // --- every mode runs --------------------------------------------------
      {
         const { sim, cfg, task } = setup(t, 1);
         for (const [id, Cls] of Object.entries(sim.TRAINERS)) {
            const tr = new Cls(task, cfg, { budgetMs: Infinity });
            tr.start();
            for (let i = 0; i < 300; i++) tr.step();
            const stats = tr.stats(), series = tr.series(), actions = tr.actions();
            const ok = Array.isArray(stats) && stats.every((s) => s.label && typeof s.value === "string") &&
               Array.isArray(series) && series.every((s) => s.id && Array.isArray(s.lines)) && Array.isArray(actions) && !!tr.lead;
            t.assert(ok, `${id}: 300 frames, stats/series/actions well formed`);
            const b = tr.brain();
            if (b && id !== "showcase") {
               const back = sim.NeuralNetwork.fromJSON(JSON.parse(JSON.stringify(b.toJSON())));
               t.assert(back.paramCount() === b.paramCount() && tr.loadBrain(back), `${id}: brain JSON round-trip and reload`);
               t.assert(!tr.loadBrain(new sim.NeuralNetwork([9, 4, 4])), `${id}: rejects an incompatible network`);
            }
         }
         t.assert(new sim.EvolutionTrainer(task, cfg).population === null && sim.makeActuatorNet(task, cfg).paramCount() === 246, "default network is the Milestone 1 5-12-10-4 (246 parameters)");
      }

      // --- the shipped route champion follows directions ----------------------
      // Driven like Showcase on 10 fixed 2–3 km routes it never trained on.
      {
         const { sim, task } = setup(t, 1, (c) => {
            Object.assign(c.episode, { task: "destination", maxSeconds: 600 });
            Object.assign(c.sensors, { guidance: "route", speed: true });
            c.world.maxRouteKm = 3;
         });
         const net = sim.NeuralNetwork.fromJSON(sim.PRETRAINED_BRAINS.route);
         t.assert(net.sizes.join() === "9,12,10,4" && JSON.stringify(net.meta.inputSpec) === JSON.stringify(task.inputSpec()), "route champion: 9-12-10-4, trained with exactly the route + speed inputs");
         sim.setSeed(9001);
         let arrived = 0, share = 0;
         for (let n = 0; n < 10;) {
            task.randomizeStart();
            task.randomizeGoal();
            if (task.legs[0].px < 2000 * task.ppm) continue;
            n++;
            const ag = task.makeAgent(task.spawn("start"));
            let cause = null;
            for (let f = 0; !cause; f++) cause = sim.stepAgent(task, ag, f, (a, x) => sim.driveWithNet(a.vehicle, net, x));
            if (cause === "goal") arrived++;
            share += Math.min(1, ag.tracker.peakProgress / task.legs[0].px) / 10;
         }
         t.log(`route champion on 10 unseen 2–3 km routes: ${arrived} arrivals, ${(share * 100).toFixed(0)} % of the route length driven`);
         // Measured: 6 of these 10 (17 of 30 such routes); the bound leaves a margin.
         t.assert(arrived >= 4, "route champion arrives on ≥ 4 of 10 unseen routes", arrived);
      }

      // --- neuroevolution: roulette (Milestone 1) vs clone-and-mutate --------------
      const evolve = (selection, gens) => {
         const { sim, cfg, task } = setup(t, 7, (c) => {
            c.evo.population = 60;
            c.evo.selection = selection;
         });
         const tr = new sim.EvolutionTrainer(task, cfg, {});
         tr.start();
         while (tr.generation <= gens) tr.step();
         return tr.history.map((h) => h.best);
      };
      const roulette = evolve("roulette", 15);
      const clone = evolve("clone", 15);
      t.log(`GA roulette best/gen (m): ${roulette.map((x) => x.toFixed(0)).join(" ")}`);
      t.log(`GA clone    best/gen (m): ${clone.map((x) => x.toFixed(0)).join(" ")}`);
      t.assert(roulette[14] >= 2 * roulette[0] || roulette[14] >= 300, "GA (roulette) improves: gen 15 ≥ 2 × gen 1 or ≥ 300 m", `${roulette[0].toFixed(0)} → ${roulette[14].toFixed(0)}`);

      // --- DAgger (default teacher: the FSM, which sees the same beams) -----------
      {
         const { sim, cfg, task } = setup(t, 3, (c) => {
            c.il.iterations = 4;
            c.il.samplesPerIter = 6000;
         });
         // Teacher baseline over 30 runs from the same spawn distribution.
         const fsm = new sim.FsmController(cfg);
         let teacher = 0;
         for (let e = 0; e < 30; e++) {
            const ag = task.makeAgent(task.spawn(cfg.il.spawnMode));
            for (let f = 0, c = null; !c; f++) {
               const o = fsm.act(task.buildInputs(ag.vehicle));
               ag.vehicle.setControls(o.forward, o.left, o.right, o.reverse);
               ag.vehicle.step(task.world.borderGrid);
               c = ag.tracker.update(f);
            }
            teacher += ag.tracker.peakProgress / task.ppm / 30;
         }
         const tr = new sim.ImitationTrainer(task, cfg, { budgetMs: Infinity });
         tr.start();
         let frames = 0;
         while (tr.phase !== "evaluate" && frames < 100000) {
            tr.step();
            frames++;
         }
         const before = tr.studentRuns.length;
         while (tr.studentRuns.length < before + 30 && frames < 300000) {
            tr.step();
            frames++;
         }
         const last = tr.lossHistory[tr.lossHistory.length - 1];
         const student = tr.studentProgress(30);
         t.log(`DAgger (FSM teacher): exact-match ${(last.acc * 100).toFixed(1)}%, per-actuator ${(last.actAcc * 100).toFixed(1)}%; student ${student.toFixed(0)} m vs teacher ${teacher.toFixed(0)} m per run`);
         t.assert(last.acc >= 0.8, "DAgger validation accuracy (all four actuators) ≥ 80 %", last.acc);
         t.assert(student >= 0.5 * teacher, "DAgger student reaches ≥ 50 % of the teacher's progress", `${student.toFixed(0)} / ${teacher.toFixed(0)}`);
      }

      // --- DQN ------------------------------------------------------------------------
      {
         const { sim, cfg, task } = setup(t, 5, (c) => {
            c.rl.epsDecaySteps = 30000;
            c.rl.warmup = 1000;
         });
         const tr = new sim.DQNTrainer(task, cfg, { budgetMs: Infinity });
         tr.start();
         for (let f = 0; f < 45000; f++) tr.step();
         const eps = tr.episodes;
         const mean = (a) => a.reduce((s, e) => s + e.ret, 0) / Math.max(1, a.length);
         const meanM = (a) => a.reduce((s, e) => s + e.metres, 0) / Math.max(1, a.length);
         const first = eps.slice(0, 100), last = eps.slice(-100);
         t.log(`DQN: ${eps.length} episodes, ${tr.updates} updates; return first 100 ${mean(first).toFixed(2)} (${meanM(first).toFixed(0)} m) → last 100 ${mean(last).toFixed(2)} (${meanM(last).toFixed(0)} m)`);
         t.assert(mean(last) > mean(first), "DQN mean return rises (last 100 > first 100 episodes)");
      }
   },
};
