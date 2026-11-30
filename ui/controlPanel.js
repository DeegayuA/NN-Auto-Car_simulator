/**
 * controlPanel.js — The DOM UI. Talks to the engine only through the Engine
 * API: reads engine.snapshot() (via update, ~10 Hz), calls engine methods,
 * and listens to engine events. update() patches the DOM in place (keyed
 * lists, text only when changed) so focus stays put; the chart redraws at
 * most every CHART_MS. Text from OpenStreetMap / Nominatim only ever reaches
 * the DOM through textContent.
 *
 * Shell: a sidebar with four sections (Drive · Map · Brain · Compare), each a
 * numbered process, that collapses to an icon rail (a bottom sheet on phones),
 * a settings drawer, a shortcut sheet with the guided tour (ui/tour.js), the
 * lead-car HUD, and a context menu on the map.
 */
class ControlPanel {
   static SECTIONS = ["drive", "map", "brain", "compare"];
   static TAB_OF = { drive: "train", map: "map", brain: "network", compare: "train" }; // activeTab names the engine understands
   static LEARNERS = ["evolution", "imitation", "rl", "hybrid"];
   static RESULT_STATS = ["Best ever", "Mean progress", "Last gen mean", "Best this gen", "Best"]; // what Compare lists, in order of preference
   /** Plain names for the stats the drivers report. Display only: Compare and the HUD read the originals. */
   static STAT_LABEL = { Alive: "Still driving", "Best this gen": "Best this generation", "Best ever": "Best so far", "Last gen mean": "Last generation's average", Collisions: "Crashes", "Mean progress": "Average distance", Best: "Best distance", Arrivals: "Arrived", "Last end": "Last run ended" };
   /** Stats for the curious, folded under More detail. */
   static STAT_TECH = /^(Mutation σ|Selection|ε \(exploration\)|β \(teacher share\)|TD loss|Replay|Updates|Samples|Val accuracy|Per actuator|Network|Return|Return \(avg 50\))$/;
   static SHEET = ["peek", "half", "full"];
   static CHART_MS = 500;
   static TOAST_MS = 5000;
   static MAX_TOASTS = 4;
   static SUGGEST_MS = 250; // typing pause before places are searched
   static SAME_PLACE_M = 20; // two points of a route this close are one place
   static STORE = { shortcuts: "nnac.ui.shortcuts", sidebar: "nnac.ui.sidebar", section: "nnac.ui.section", modeOnly: "nnac.ui.settingsModeOnly" };

   static MODE_GROUPS = [
      { label: "Learn", modes: ["evolution", "imitation", "rl", "hybrid"] },
      { label: "Baselines", modes: ["fsm", "pid"] },
      { label: "Other", modes: ["autopilot", "manual", "showcase"] },
   ];
   static MODE_SHORT = { evolution: "Neuroevolution", imitation: "Imitation", rl: "Deep RL", hybrid: "Hybrid", fsm: "FSM", pid: "PID", autopilot: "Autopilot", manual: "Drive yourself", showcase: "Showcase" };
   static CORE_MODES = ["evolution", "fsm", "pid"]; // Milestone 1 (project definition PDF)
   static HUD_STATS = /^(Speed|Progress)$/; // stats the HUD already shows in its own cells
   static ROAD_NAME_MAX = 18; // longer names show the road type instead (the name stays in the tooltip)
   /** Settings groups that only matter for some drivers; every other group always shows. */
   static GROUP_MODES = {
      evo: ["evolution", "hybrid"],
      il: ["imitation", "hybrid"],
      rl: ["rl"],
      baseline: ["fsm", "pid"],
      net: ["evolution", "imitation", "hybrid", "showcase"],
   };
   static ROUTE_KEYS = ["episode.task", "episode.goalMode", "world.drivingSide", "world.speedLimits", "world.routeBy", "sensors.guidance"];
   static LAYER_KEYS = ["render.showRoute", "render.showSensors", "render.showLabels", "render.buildings3d", "render.showDead", "render.showCrashes", "render.showBoundary"];

   static STATE_TEXT = { loading: "Loading", ready: "Ready", running: "Running", paused: "Paused", error: "Error" };
   static SOURCE_TEXT = { bundled: "Bundled", cached: "Cached", live: "Live" };
   static APPLY_TEXT = { restart: "Restarts run", rebuild: "Rebuilds map", reload: "Reloads area" };
   static CAUSE = { collision: ["Crashed", "bad"], stall: ["Stalled", "warn"], lost: ["No progress", "warn"], reverse: ["Reversed", "warn"], oscillation: ["Oscillating", "warn"], timeout: ["Time up", "warn"], goal: ["Arrived", "ok"] };
   static INSIGHT = { info: ["info", "Note: "], tip: ["tip", "Tip: "], warn: ["warn", "Warning: "], success: ["success", "Good news: "] };

   static ICONS = {
      play: '<path d="M6 3.5v17l14-8.5z" fill="currentColor"/>',
      pause: '<rect x="6" y="4" width="4" height="16" rx="1" fill="currentColor"/><rect x="14" y="4" width="4" height="16" rx="1" fill="currentColor"/>',
      step: '<path d="M5 4.5v15l10-7.5z" fill="currentColor"/><path d="M19 5v14"/>',
      locate: '<path d="M2 12h3M19 12h3M12 2v3M12 19v3"/><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.5" fill="currentColor"/>',
      plus: '<path d="M5 12h14M12 5v14"/>',
      minus: '<path d="M5 12h14"/>',
      sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
      moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z"/>',
      search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
      flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1zM4 22v-7"/>',
      pin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="3"/>',
      shuffle: '<path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22"/><path d="m18 2 4 4-4 4M2 6h1.9c1.5 0 2.9.9 3.6 2.2M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8M18 14l4 4-4 4"/>',
      save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><path d="M17 21v-8H7v8M7 3v5h8"/>',
      download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>',
      upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12"/>',
      reset: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
      chevron: '<path d="m6 9 6 6 6-6"/>',
      close: '<path d="M18 6 6 18M6 6l12 12"/>',
      info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
      tip: '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5M9 18h6M10 22h4"/>',
      success: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
      warn: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3zM12 9v4M12 17h.01"/>',
      error: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/>',
      gear: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
      keyboard: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M18 13h.01M8 17h8M10 13h4"/>',
      collapse: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18M16 15l-3-3 3-3"/>',
      expand: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18M13 9l3 3-3 3"/>',
      car: '<path d="m21 8-2 2-1.5-3.7A2 2 0 0 0 15.65 5H8.4a2 2 0 0 0-1.9 1.26L5 10 3 8"/><path d="M7 14h.01M17 14h.01"/><rect x="3" y="10" width="18" height="8" rx="2"/><path d="M5 18v2M19 18v2"/>',
      map: '<path d="M14.1 5.55a2 2 0 0 0 1.8 0l3.65-1.83A1 1 0 0 1 21 4.62v12.76a1 1 0 0 1-.55.9l-4.55 2.27a2 2 0 0 1-1.8 0l-4.2-2.1a2 2 0 0 0-1.8 0l-3.65 1.83A1 1 0 0 1 3 19.38V6.62a1 1 0 0 1 .55-.9L8.1 3.45a2 2 0 0 1 1.8 0z"/><path d="M15 5.76v15M9 3.24v15"/>',
      brain: '<circle cx="5" cy="6" r="2"/><circle cx="5" cy="18" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="6" r="2"/><circle cx="19" cy="18" r="2"/><path d="m6.7 7.1 3.6 3.8M6.7 16.9l3.6-3.8M13.7 10.9l3.6-3.8M13.7 13.1l3.6 3.8"/>',
      crosshair: '<circle cx="12" cy="12" r="9"/><path d="M12 3v4M12 17v4M3 12h4M17 12h4"/>',
      up: '<path d="m18 15-6-6-6 6"/>',
      swap: '<path d="m21 16-4 4-4-4M17 20V4M3 8l4-4 4 4M7 4v16"/>',
      route: '<circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/>',
      compare: '<path d="M5 20V11M12 20V5M19 20v-6"/><path d="M3 20h18"/>',
   };

   #lists = new WeakMap(); // container -> Map(key -> element)
   #insightAction = new WeakMap(); // insight <li> -> its latest action
   #fields = new Map(); // config key -> [{f, kind, input, out, error, buttons}]
   #modeChips = new Map(); // mode id -> chip
   #cmpChips = new Map(); // mode id -> chip in Compare
   #scores = new Map(); // mode id -> its latest result this session, for Compare
   #autoTour = false; // start the guided tour once the first run is going
   #fieldSeq = 0;
   #chart = null;
   #chartAt = 0;
   #seriesId = null;
   #themeName = null;
   #brainSig = "";
   #arch = { layers: [], io: [0, 0], mode: null, timer: 0, editing: false, activationChanged: false };
   #gauge = -1;
   #scroll = {}; // section -> side-body scrollTop, restored on return
   #section = "drive";
   #collapsed = false;
   #sheet = "peek";
   #skipHandleClick = false;
   #pickAtPress = null;
   #cartoKeyField = null;
   #menuPoint = null;
   #menuReturn = null;
   #drawerReturn = null;
   #placeCombo = null; // the Place search field's suggestions
   #place = null; // place picked in the Place search
   #dirInputs = new WeakMap(); // Directions field -> {row, combo}
   #chipFor = null; // Directions field that had the focus when a quick pick was pressed
   /** Directions card: rows [{id, text, place, you}], the route they show (way), and "Choose on map" (choose: row id). */
   #dir = { rows: [], seq: 0, way: [], dirty: false, job: null, choose: null, sheet: null };

   constructor(engine, { root }) {
      this.engine = engine;
      this.root = root;
      this.snap = null;
      this.shortcuts = ControlPanel.#load(ControlPanel.STORE.shortcuts) !== "off";
      this.mobile = window.matchMedia("(max-width: 768px)");
      this.coarse = window.matchMedia("(pointer: coarse)"); // touch: "Tap the map", not "Click"

      this.ui = {};
      for (const node of root.querySelectorAll("[id]")) this.ui[node.id.replace(/-(\w)/g, (_, c) => c.toUpperCase())] = node;
      for (const node of root.querySelectorAll("[data-icon]")) node.innerHTML = ControlPanel.#svg(node.dataset.icon);
      this.#chart = new LineChart(this.ui.chartCanvas);

      this.#bindShell();
      this.#bindPlayback();
      this.#buildModes();
      this.#buildCompare();
      this.#bindMapSection();
      this.#bindBrainSection();
      this.#buildSettings();
      this.#bindHelp();
      this.tour = typeof GuidedTour !== "undefined" ? new GuidedTour({ onStep: (s) => s.section && this.selectSection(s.section) }) : null;
      this.#autoTour = !!this.tour && GuidedTour.firstVisit();
      this.#bindMapGestures();
      document.addEventListener("keydown", (e) => this.#onKey(e));

      engine.on("toast", ({ message, kind }) => this.toast(message, kind));
      engine.on("loading", (d) => this.setLoading(d || {}));
      engine.on("config", () => {
         this.#renderValues();
         this.#showBaseMap();
      });
      engine.on("mode", () => {
         this.#refresh();
         this.#filterSettings();
      });
      for (const type of ["map", "state"]) engine.on(type, () => this.#refresh());
      // The route can change with the map or with a setting (a new route each generation drops it).
      for (const type of ["map", "config"]) engine.on(type, () => this.#syncDirections());

      const saved = ControlPanel.#load(ControlPanel.STORE.section);
      this.selectSection(ControlPanel.SECTIONS.includes(saved) ? saved : "drive", { reveal: false });
      this.#setCollapsed(document.documentElement.dataset.sidebar === "collapsed", false);
      this.#setSheet("peek");
      this.mobile.addEventListener("change", () => this.#setSheet(this.#sheet));
      window.addEventListener("resize", () => this.#placeIndicator());
      document.fonts?.ready.then(() => this.#placeIndicator());
      this.#renderValues();
      this.#applyThemeHint();
   }

   /** What the sidebar shows: 'train' | 'map' | 'network' | 'none'. The engine draws the network only for 'network'. */
   get activeTab() {
      const hidden = this.mobile.matches ? this.#sheet === "peek" : this.#collapsed;
      return hidden ? "none" : ControlPanel.TAB_OF[this.#section];
   }

   // ---------------------------------------------------------------- update

   /** Patch the DOM from an engine snapshot. Cheap when nothing changed. */
   update(snap) {
      if (!snap) return;
      this.snap = snap;
      if (snap.theme && snap.theme !== this.#themeName) this.#setTheme(snap.theme);
      this.#updateStatus(snap, snap.map || null);
      this.#updatePlayback(snap);
      this.#updatePick(snap.pickMode || null);
      this.#updateHud(snap);
      this.#updateDrive(snap);
      this.#updateCompare(snap);
      this.#updateMapSection(snap, snap.map || null);
      this.#updateMapStatus(snap);
      this.#updateBrain(snap.brain || null, snap.mode);
      if (this.#autoTour && snap.state === "running") {
         this.#autoTour = false;
         setTimeout(() => this.tour.start(), 800);
      }
   }

   /** A run-action button. "New random population" throws the learning away, so it asks first and looks quieter. */
   #actionButton(a) {
      if (a.id === "resetPopulation") {
         const b = ControlPanel.#el("button", { type: "button", class: "btn btn-danger-quiet" }, ControlPanel.#el("span", { class: "btn-label" }));
         this.#confirmButton(b, "Click again to start over", () => this.engine.command(a.id));
         return b;
      }
      const b = ControlPanel.#el("button", { type: "button", class: "btn" });
      b.addEventListener("click", () => this.#run(() => this.engine.command(a.id)));
      return b;
   }

   #patchAction(b, a) {
      const label = b.querySelector(".btn-label");
      if (!label) ControlPanel.#text(b, a.label);
      else if (!("armed" in b.dataset)) ControlPanel.#text(label, a.label);
      b.classList.toggle("btn-primary", !!a.primary);
      if (b.disabled !== !!a.disabled) b.disabled = !!a.disabled;
   }

   /** Compare: driver chips, the current driver's run buttons, and each driver's latest result this session. */
   #buildCompare() {
      const { ui, engine } = this;
      const modes = typeof MODE_INFO !== "undefined" ? MODE_INFO : [];
      const groups = ControlPanel.MODE_GROUPS.map((g) => [g.label, g.modes.filter((id) => id !== "manual" && id !== "showcase")]); // the same groups as Drive
      groups.forEach(([label, ids], gi) => {
         const labelId = `cmp-group-${gi}`;
         const chips = ControlPanel.#el("div", { class: "chips", role: "group", "aria-labelledby": labelId });
         for (const m of ids.map((id) => modes.find((x) => x.id === id)).filter(Boolean)) {
            const chip = ControlPanel.#el("button", { type: "button", class: "chip", "aria-pressed": "false", title: m.description || m.label }, ControlPanel.MODE_SHORT[m.id] || m.label);
            chip.addEventListener("click", () => this.#run(() => engine.setMode(m.id)));
            chips.append(chip);
            this.#cmpChips.set(m.id, chip);
         }
         ui.cmpModes.append(ControlPanel.#el("div", { class: "mode-group" }, ControlPanel.#el("p", { class: "mode-group-label", id: labelId, text: label }), chips));
      });
      ui.cmpClear.addEventListener("click", () => {
         this.#scores.clear();
         if (this.snap) this.#updateCompare(this.snap);
      });
   }

   #updateCompare(snap) {
      const { ui } = this;
      for (const [id, chip] of this.#cmpChips) ControlPanel.#attr(chip, "aria-pressed", String(id === snap.mode));
      ControlPanel.#text(ui.cmpRunHint, ControlPanel.LEARNERS.includes(snap.mode)
         ? "Learners need time. Speed up to 16× and give it a few generations, until the learning curve levels off."
         : snap.mode === "manual" ? "Drive with the arrow keys or W A S D." : "Rule-based drivers don't learn, so one batch of runs is enough.");
      this.#sync(ui.cmpActions, snap.actions || [], (a) => a.id, (a) => this.#actionButton(a), (b, a) => this.#patchAction(b, a));
      // Keep the latest result of every driver that has one.
      const stats = snap.stats || [];
      const counts = (s) => s && ControlPanel.#fmtStat(s.value) !== "–" && parseFloat(ControlPanel.#fmtStat(s.value)) !== 0; // a 0 m best is a run that hasn't got going
      const result = ControlPanel.RESULT_STATS.map((l) => stats.find((s) => s.label === l)).find(counts);
      if (result) {
         const crash = stats.find((s) => /^collisions?$/i.test(s.label));
         const mode = (snap.modes || []).find((m) => m.id === snap.mode);
         this.#scores.set(snap.mode, {
            name: ControlPanel.MODE_SHORT[snap.mode] || (mode && mode.label) || snap.mode,
            result: `${ControlPanel.#fmtStat(result.value)} (${result.label.toLowerCase()})`,
            crash: crash ? ControlPanel.#fmtStat(crash.value) : "–",
         });
      }
      const rows = [...this.#scores].map(([id, s]) => ({ id, ...s }));
      ControlPanel.#hide(ui.cmpTable, !rows.length);
      ControlPanel.#hide(ui.cmpEmpty, rows.length > 0);
      ControlPanel.#hide(ui.cmpClear, !rows.length);
      this.#sync(ui.cmpRows, rows, (r) => r.id, () => ControlPanel.#el("tr", {}, ControlPanel.#el("th", { scope: "row" }), ControlPanel.#el("td"), ControlPanel.#el("td")), (tr, r) => {
         tr.classList.toggle("cmp-now", r.id === snap.mode);
         ControlPanel.#text(tr.children[0], r.name);
         ControlPanel.#text(tr.children[1], r.result);
         ControlPanel.#text(tr.children[2], r.crash);
      });
   }

   /** Over the map: the note while map squares load, and the chip for a view too far away to grow the map into. */
   #updateMapStatus(snap) {
      const { ui } = this;
      ControlPanel.#hide(ui.chunkNote, !snap.chunks);
      ControlPanel.#text(ui.chunkText, snap.chunks);
      ControlPanel.#hide(ui.farChip, !snap.farArea);
   }

   #refresh() {
      this.update(this.engine.snapshot());
   }

   #updateStatus(snap, map) {
      const { ui } = this;
      const state = snap.paused && snap.state === "running" ? "paused" : snap.state || "loading";
      ControlPanel.#attr(ui.state, "data-state", state);
      ControlPanel.#text(ui.stateText, ControlPanel.STATE_TEXT[state] || state);
      ui.stateText.classList.toggle("sr-only", state === "running"); // the green dot says it; words only when something is off
      ControlPanel.#text(ui.placeName, map ? map.name : "Loading map…");
      ControlPanel.#text(ui.placeRegion, (map && map.region) || "Sri Lanka");
      this.#sourceBadge(ui.placeSource, map);
   }

   #updatePlayback(snap) {
      const { ui } = this;
      const paused = snap.paused || snap.state === "paused";
      if (ui.pbPlay.dataset.paused !== String(paused)) {
         ui.pbPlay.dataset.paused = String(paused);
         ui.pbPlay.firstElementChild.innerHTML = ControlPanel.#svg(paused ? "play" : "pause");
         ui.pbPlay.setAttribute("aria-label", paused ? "Play" : "Pause");
         ui.pbPlay.title = paused ? "Play (Space)" : "Pause (Space)";
      }
      this.#sync(ui.pbSpeeds, snap.speeds || [], String, (v) => {
         const b = ControlPanel.#el("button", { type: "button", "aria-pressed": "false" });
         b.addEventListener("click", () => this.#run(() => this.engine.setSpeed(v)));
         b.textContent = v === "max" ? "Max" : `${v}×`;
         return b;
      }, (b, v) => ControlPanel.#attr(b, "aria-pressed", String(v === snap.speed)));
      ControlPanel.#attr(ui.pbFollow, "aria-pressed", String(!!snap.follow));
   }

   /** The hint over the map while a start or destination (engine pick mode) or a Directions row ("Choose on map") waits for a click. */
   #updatePick(pick) {
      const { ui } = this;
      const { rows, choose } = this.#dir;
      const row = choose ? rows.findIndex((r) => r.id === choose) : -1;
      const verb = this.coarse.matches ? "Tap" : "Click";
      ControlPanel.#attr(ui.pickStart, "aria-pressed", String(pick === "start"));
      ControlPanel.#hide(ui.pickHint, !pick && row < 0);
      this.root.toggleAttribute("data-picking", !!pick || row >= 0);
      if (row >= 0) {
         const last = rows.length - 1;
         ControlPanel.#attr(ui.pickDot, "data-kind", row === 0 ? "start" : row === last ? "goal" : "stop");
         ControlPanel.#text(ui.pickText, `${verb} the map to choose ${ControlPanel.#rowWhat(row, rows.length)}`);
         return;
      }
      if (!pick) return;
      ControlPanel.#attr(ui.pickDot, "data-kind", pick);
      ControlPanel.#text(ui.pickText, `${verb} the map to place the ${pick === "start" ? "start" : "destination"}`);
   }

   /** The mode's headline number for the HUD (generation, episodes, phase…); speed and progress have their own cells. */
   static #headline(stats) {
      return (stats || []).find((st) => !ControlPanel.HUD_STATS.test(st.label)) || null;
   }

   /** Lead-car HUD: speed against the posted limit, trip and best, road shield and lane, status and the headline stat. */
   #updateHud(snap) {
      const { ui } = this;
      const lead = snap.lead || null;
      ControlPanel.#hide(ui.hud, !lead);
      if (!lead) return;
      ControlPanel.#attr(ui.hud, "aria-label", lead.chosen ? "Car you are following" : "Lead car");

      const speed = Number.isFinite(lead.speedKmh) ? Math.abs(lead.speedKmh) : null;
      ControlPanel.#text(ui.hudSpeed, speed == null ? "–" : String(Math.round(speed)));
      const limit = Number.isFinite(lead.limitKmh) && lead.limitKmh > 0 ? Math.round(lead.limitKmh) : null;
      const limitText = limit == null ? null : `Speed limit ${limit} km/h`;
      ControlPanel.#hide(ui.hudLimit, limit == null);
      ControlPanel.#text(ui.hudLimit, limit == null ? "" : String(limit));
      ControlPanel.#attr(ui.hudLimit, "data-digits", limit == null ? null : String(String(limit).length));
      ControlPanel.#attr(ui.hudLimit, "aria-label", limitText);
      ControlPanel.#attr(ui.hudLimit, "title", limitText);
      ControlPanel.#attr(ui.hudSpeedCell, "data-tone", limit != null && speed != null && speed > limit + 2 ? "warn" : null);
      ControlPanel.#attr(ui.hudSpeedCell, "title", limit != null && speed != null && speed > limit + 2 ? `Over the ${limit} km/h limit` : null);
      const max = Number(Config.get(this.engine.config, "vehicle.maxSpeedKmh")) || 60;
      const g = speed == null ? 0 : Math.round(Math.min(1, speed / max) * 100) / 100;
      if (g !== this.#gauge) {
         this.#gauge = g;
         ui.hudSpeedCell.style.setProperty("--gauge", String(g));
      }

      ControlPanel.#text(ui.hudProgress, ControlPanel.#fmtDistance(lead.progressM));
      ControlPanel.#text(ui.hudBest, ControlPanel.#fmtDistance(Math.max(lead.bestM || 0, lead.progressM || 0)));
      // Route completed: the farthest the car got along its route, against the route's length.
      const done = lead.routeM > 0 && Number.isFinite(lead.progressM) ? Math.max(0, Math.min(1, lead.progressM / lead.routeM)) : null;
      ControlPanel.#hide(ui.hudRoute, done == null);
      if (done != null) {
         const pct = Math.round(done * 100);
         ui.hudRoute.style.setProperty("--done", done.toFixed(3));
         ControlPanel.#text(ui.hudRoutePct, `${pct}%`);
         ControlPanel.#attr(ui.hudRouteBar, "aria-valuenow", String(pct));
      }

      this.#updateRoad(lead.road || null, lead.laneSide || null);

      let status = "Driving";
      let tone = "ok";
      if (lead.alive === false) {
         const c = ControlPanel.CAUSE[lead.cause];
         status = c ? c[0] : lead.cause ? ControlPanel.#cap(lead.cause) : "Stopped";
         tone = c ? c[1] : "warn";
      }
      ControlPanel.#text(ui.hudStatus, status);
      ControlPanel.#attr(ui.hudStatus, "data-tone", tone);

      const head = ControlPanel.#headline(snap.stats);
      ControlPanel.#hide(ui.hudExtraCell, !head);
      if (head) {
         const value = ControlPanel.#fmtStat(head.value);
         // With more than one car: how many of this generation (or batch) are still driving.
         const cars = snap.cars && snap.cars.total > 1 ? ` · ${snap.cars.alive} / ${snap.cars.total} cars` : "";
         ControlPanel.#text(ui.hudExtraLabel, head.label);
         ControlPanel.#text(ui.hudExtra, value);
         ControlPanel.#text(ui.hudCars, cars);
         ControlPanel.#attr(ui.hudExtraCell, "title", `${head.label}: ${value}${cars ? `, ${snap.cars.alive} of ${snap.cars.total} cars still driving` : ""}`);
      }
   }

   /**
    * Road: a numbered road shows its route number as a sign (E expressway green, A yellow, B white, as in
    * Sri Lanka) with its type beside it; an unnumbered one shows its name when short enough (Road → Rd…),
    * else its type. The full name is in the tooltip, never truncated as the main text.
    */
   #updateRoad(road, lane) {
      const { ui } = this;
      const ref = road ? String(road.ref || "").split(";")[0].trim() : "";
      const route = !ref ? null : /^E\d/i.test(ref) ? "e" : /^A\d/i.test(ref) ? "a" : /^B\d/i.test(ref) ? "b" : "other";
      const level = road && road.bridge ? "bridge" : road && road.tunnel ? "tunnel" : "";
      const kind = road ? road.kind || "Road" : "";
      const short = road && road.name ? ControlPanel.#abbrevRoad(road.name) : "";
      const name = !road ? "Off road" : ref ? "" : short && short.length <= ControlPanel.ROAD_NAME_MAX ? short : kind;
      const type = ref ? [kind, level].filter(Boolean).join(" · ") : level;

      ControlPanel.#hide(ui.hudRoad, !ref);
      ControlPanel.#text(ui.hudRoad, ref);
      ControlPanel.#attr(ui.hudRoad, "data-route", route);
      ControlPanel.#hide(ui.hudRoadName, !name);
      ControlPanel.#text(ui.hudRoadName, name);
      ControlPanel.#hide(ui.hudRoadKind, !type);
      ControlPanel.#text(ui.hudRoadKind, type ? (ref ? type : `· ${type}`) : "");
      const full = road ? [[kind, level].filter(Boolean).join(" · "), road.ref, road.name].filter(Boolean) : ["Not on a mapped road"];
      ControlPanel.#attr(ui.hudRoadCell, "title", full.join("\n"));
      ControlPanel.#text(ui.hudRoadFull, full.join(", ")); // the sign line is aria-hidden; screen readers get the full name

      ControlPanel.#hide(ui.hudLane, !lane);
      if (!lane) return;
      const side = this.engine.task && this.engine.task.side;
      ControlPanel.#text(ui.hudLane, lane === "wrong" ? "Wrong side" : side === "left" ? "Left lane" : side === "right" ? "Right lane" : "Correct lane");
      ControlPanel.#attr(ui.hudLane, "data-tone", lane === "wrong" ? "bad" : "ok");
   }

   /** Shorten the usual Sri Lankan / English road words: "Galle Road" → "Galle Rd". */
   static #abbrevRoad(name) {
      return String(name).trim().replace(/\b(Road|Mawatha|Highway|Street|Avenue)\b/g, (w) => ({ Road: "Rd", Mawatha: "Mw", Highway: "Hwy", Street: "St", Avenue: "Ave" })[w]);
   }

   #updateDrive(snap) {
      const { ui } = this;
      for (const [id, chip] of this.#modeChips) ControlPanel.#attr(chip, "aria-pressed", String(id === snap.mode));
      const current = (snap.modes || []).find((m) => m.id === snap.mode);
      ControlPanel.#text(ui.modeDesc, (current && current.description) || "");

      this.#sync(ui.actionRow, snap.actions || [], (a) => a.id, (a) => this.#actionButton(a), (b, a) => this.#patchAction(b, a));

      // What the HUD already shows (speed, progress, the headline stat) is left out here; the
      // technical stats fold under More detail, so the visible ones read in plain words.
      const stats = snap.stats || [];
      const head = snap.lead ? ControlPanel.#headline(stats) : null;
      const rest = snap.lead ? stats.filter((s) => s !== head && !ControlPanel.HUD_STATS.test(s.label)) : stats;
      const tech = rest.filter((s) => ControlPanel.STAT_TECH.test(s.label));
      ControlPanel.#hide(ui.statsEmpty, stats.length > 0);
      ControlPanel.#hide(ui.kpiMore, !stats.length);
      const statNode = () => ControlPanel.#el("div", { class: "stat" }, ControlPanel.#el("dt"), ControlPanel.#el("dd"));
      const statPatch = (node, s) => {
         const value = ControlPanel.#fmtStat(s.value);
         ControlPanel.#text(node.firstElementChild, ControlPanel.STAT_LABEL[s.label] || s.label);
         ControlPanel.#text(node.lastElementChild, value);
         ControlPanel.#attr(node, "title", s.hint || (value.length > 14 ? value : null));
      };
      this.#sync(ui.kpis, rest.filter((s) => !tech.includes(s)), (s) => s.label, statNode, statPatch);
      this.#sync(ui.kpisTech, tech, (s) => s.label, statNode, statPatch);

      const perf = snap.perf || {};
      ControlPanel.#text(ui.perf, stats.length
         ? `Simulation: ${ControlPanel.#fmtStat(perf.fps)} frames and ${ControlPanel.#fmtStat(perf.stepsPerSec)} steps a second, ${ControlPanel.#fmtClock(perf.simTime)} simulated`
         : "");
      ControlPanel.#attr(ui.perf, "title", "Frames drawn a second, simulation steps a second, and simulated time");

      this.#updateInsights(snap.insights);
      this.#updateChart(snap.series || []);
   }

   /** Insights keep their node while only the numbers in the text change, so a focused action button stays focused. */
   #updateInsights(list) {
      const { ui } = this;
      const items = Array.isArray(list) ? list.filter((it) => it && it.text) : [];
      ControlPanel.#hide(ui.insights.closest(".block"), !items.length); // the card shows only when there is something to suggest
      const keyOf = (it) => `${it.kind}|${it.action ? `${it.action.key}=${it.action.value}` : ""}|${String(it.text).replace(/[\d.,:%σε=-]+/g, "#")}`;
      this.#sync(ui.insights, items, keyOf, (it) => {
         const [icon, prefix] = ControlPanel.INSIGHT[it.kind] || ControlPanel.INSIGHT.info;
         const kind = ControlPanel.INSIGHT[it.kind] ? it.kind : "info";
         const node = ControlPanel.#el("li", { class: `insight insight-${kind}` },
            ControlPanel.#icon(icon, "insight-icon"),
            ControlPanel.#el("p", { class: "insight-text" }, ControlPanel.#el("span", { class: "sr-only", text: prefix }), ControlPanel.#el("span")));
         if (it.action && it.action.key) {
            const b = ControlPanel.#el("button", { type: "button", class: "btn btn-sm" });
            b.addEventListener("click", () => {
               const a = this.#insightAction.get(node);
               if (!a) return;
               this.#run(() => this.engine.setConfig(a.key, a.value));
               b.disabled = true;
               b.textContent = "Applied";
               if (b === document.activeElement || document.activeElement === document.body) ui.hInsights.focus({ preventScroll: true }); // a disabled or removed button drops focus
            });
            node.append(b);
         }
         return node;
      }, (node, it) => {
         ControlPanel.#text(node.querySelector(".insight-text").lastElementChild, it.text);
         this.#insightAction.set(node, it.action || null);
         const b = node.querySelector(".btn");
         if (b && !b.disabled && it.action) ControlPanel.#text(b, it.action.label);
      });
   }

   /** One chart area; a segmented switcher picks which series it shows. */
   #updateChart(series) {
      const { ui } = this;
      const has = series.length > 0;
      ControlPanel.#hide(ui.chartEmpty, has);
      ControlPanel.#hide(ui.chartFig, !has);
      if (!series.some((s) => s.id === this.#seriesId)) {
         this.#seriesId = has ? series[0].id : null;
         this.#chartAt = 0;
      }
      this.#sync(ui.chartTabs, series.length > 1 ? series : [], (s) => s.id, (s) => {
         const b = ControlPanel.#el("button", { type: "button", "aria-pressed": "false" });
         b.addEventListener("click", () => {
            this.#seriesId = s.id;
            this.#chartAt = 0;
            this.#refresh();
         });
         return b;
      }, (b, s) => {
         ControlPanel.#text(b, ControlPanel.#short(s.title));
         ControlPanel.#attr(b, "title", s.title);
         ControlPanel.#attr(b, "aria-pressed", String(s.id === this.#seriesId));
      });
      this.#drawChart(series);
   }

   #drawChart(series) {
      const now = performance.now();
      if (this.activeTab !== "train" || now - this.#chartAt < ControlPanel.CHART_MS) return;
      const s = series.find((x) => x.id === this.#seriesId);
      if (!s) return;
      this.#chartAt = now;
      ControlPanel.#text(this.ui.chartTitle, s.title);
      this.#chart.draw(s, getTheme(this.#themeName));
      const n = s.lines.reduce((m, l) => Math.max(m, l.values.length), 0);
      const latest = s.lines.map((l) => `${l.label} ${ControlPanel.#fmtStat(l.values[l.values.length - 1])}`).join(", ");
      ControlPanel.#attr(this.ui.chartCanvas, "aria-label", `${s.title}: ${n} ${n === 1 ? "point" : "points"}. Latest ${latest || "not available yet"}. Left and right arrow keys read earlier points.`);
   }

   #updateMapSection(snap, map) {
      const { ui } = this;
      for (const chip of ui.presetChips.children) ControlPanel.#attr(chip, "aria-pressed", String(!!map && chip.dataset.id === map.presetId));
      ControlPanel.#text(ui.searchLabel, this.#worldwide() ? "Search any place in the world" : "Search Sri Lanka");

      const loaded = !!(map && map.stats);
      ControlPanel.#text(ui.areaName, loaded ? map.name : "No map loaded yet");
      const radius = map && Number.isFinite(map.radiusM) ? `${ControlPanel.#fmtStat(map.radiusM)} m radius` : "";
      ControlPanel.#text(ui.areaRegion, loaded ? [map.region, radius].filter(Boolean).join(", ") : "");
      this.#sourceBadge(ui.areaSource, loaded ? map : null);
      const st = (map && map.stats) || {};
      ControlPanel.#text(ui.areaKm, Number.isFinite(st.roadKm) ? `${st.roadKm.toFixed(1)} km` : "–");
      ControlPanel.#text(ui.areaBuildings, ControlPanel.#fmtStat(st.buildings));
      ControlPanel.#text(ui.areaOneways, ControlPanel.#fmtStat(st.oneWays));
      ControlPanel.#text(ui.areaSegments, ControlPanel.#fmtStat(st.segments));

      const note = typeof snap.mapNote === "string" ? snap.mapNote.trim() : "";
      ControlPanel.#hide(ui.mapNote, !note);
      ControlPanel.#text(ui.mapNote, note);
   }

   #updateBrain(brain, mode) {
      const { ui } = this;
      for (const node of [ui.netView, ui.netArch, ui.netBrain]) ControlPanel.#hide(node, !brain);
      ControlPanel.#hide(ui.netEmpty, !!brain);
      if (!brain) return;
      const sizes = brain.sizes || [];
      ControlPanel.#text(ui.brainTrained, brain.trainedBy ? `Trained by ${brain.trainedBy}` : "Not trained yet");
      // The diagram is only as tall as its widest layer needs (NetworkView spaces neurons at most 22 px apart).
      const widest = Math.max(1, ...sizes);
      const h = `${Math.min(340, Math.max(160, (widest - 1) * 22 + 40))}px`;
      if (ui.networkCanvas.style.height !== h) ui.networkCanvas.style.height = h;

      // DQN trains by backprop only (rl.activation), so the step unit is not offered there.
      const step = ui.archActivation.querySelector('option[value="step"]');
      if (step && step.disabled !== (mode === "rl")) step.disabled = mode === "rl";

      // Follow the network when it changes, unless the user is editing it.
      const arch = this.#arch;
      arch.mode = mode;
      arch.io = [sizes[0], sizes[sizes.length - 1]];
      const sig = `${sizes.join(",")}|${brain.activation}`;
      if (sig !== this.#brainSig && !arch.editing) {
         this.#brainSig = sig;
         if (brain.activation && document.activeElement !== ui.archActivation) ui.archActivation.value = brain.activation;
         const layers = sizes.slice(1, -1);
         // Re-rendering would drop a slider the user is still dragging, so only when the shape really changed.
         if (layers.join() !== arch.layers.join()) {
            arch.layers = layers;
            this.#renderLayers();
         }
         this.#archSummary();
      }
   }

   #renderLayers() {
      const { ui } = this;
      const layers = this.#arch.layers;
      const rows = layers.map((n, i) => {
         const id = `arch-layer-${i}`;
         const out = ControlPanel.#el("span", { class: "readout", "aria-hidden": "true", text: String(n) });
         const input = ControlPanel.#el("input", { type: "range", class: "range", id, min: 1, max: Math.max(64, n), step: 1, value: n, "aria-valuetext": `${n} neurons` });
         input.addEventListener("input", () => {
            const v = input.valueAsNumber;
            layers[i] = v;
            ControlPanel.#text(out, String(v));
            input.setAttribute("aria-valuetext", `${v} neurons`);
            this.#queueArch();
         });
         const remove = ControlPanel.#el("button", { type: "button", class: "icon-btn layer-remove", title: "Remove layer", "aria-label": `Remove layer ${i + 1}`, disabled: layers.length <= 1 });
         remove.innerHTML = ControlPanel.#svg("close");
         remove.addEventListener("click", () => {
            layers.splice(i, 1);
            this.#renderLayers();
            this.#queueArch();
            (ui.archLayers.querySelector(".layer-remove:not(:disabled)") || ui.archAdd).focus(); // the clicked button is gone
         });
         return ControlPanel.#el("li", { class: "layer-row" }, ControlPanel.#el("label", { class: "label", for: id, text: `Layer ${i + 1}` }), input, out, remove);
      });
      ui.archLayers.replaceChildren(...rows);
      ui.archAdd.disabled = layers.length >= 6;
      this.#archSummary();
   }

   #archSummary() {
      const { layers, io } = this.#arch;
      const sizes = [io[0], ...layers, io[1]];
      let weights = 0;
      for (let l = 0; l + 1 < sizes.length; l++) weights += (sizes[l] + 1) * sizes[l + 1];
      ControlPanel.#text(this.ui.archSummary, `${sizes.join(" → ")} · ${weights.toLocaleString()} parameters`);
      ControlPanel.#text(this.ui.archOutputs, io[1] === DRIVE_ACTIONS.length
         ? `Outputs: ${io[1]} Q-values, one per driving action (${DRIVE_ACTIONS.map((a) => a.name.toLowerCase()).join(", ")}). They are the car's controls, so they are fixed.`
         : `Outputs: forward, left, right and reverse, each on above 0.5. They are the car's controls, so they are fixed.`);
   }

   /** Apply the edited layers once the user pauses for a moment. */
   #queueArch(activationChanged = false) {
      const arch = this.#arch;
      arch.editing = true;
      arch.activationChanged ||= activationChanged;
      this.#archSummary();
      clearTimeout(arch.timer);
      arch.timer = setTimeout(() => {
         const group = arch.mode === "rl" ? this.engine.config.rl : this.engine.config.net;
         const activation = arch.activationChanged ? this.ui.archActivation.value : group.activation;
         arch.activationChanged = false;
         arch.editing = false;
         this.#brainSig = ""; // resync from the engine, also when it refuses the change
         this.#run(() => this.engine.setArchitecture(arch.layers.join(","), activation));
      }, 350);
   }

   #sourceBadge(badge, map) {
      const source = map && map.source;
      ControlPanel.#hide(badge, !source);
      if (!source) return;
      ControlPanel.#text(badge, ControlPanel.SOURCE_TEXT[source] || source);
      ControlPanel.#attr(badge, "data-source", source);
      ControlPanel.#attr(badge, "title", { bundled: "Shipped with the app, works offline", cached: "Downloaded earlier and kept in this browser", live: "Downloaded from OpenStreetMap just now" }[source] || null);
   }

   // ---------------------------------------------------------------- feedback

   /** Transient message; kind: info | success | warn | error. Auto-dismisses unless hovered or focused. */
   toast(message, kind = "info") {
      if (!(kind in { info: 1, success: 1, warn: 1, error: 1 })) kind = "info";
      const text = ControlPanel.#el("p");
      if (kind === "warn" || kind === "error") text.append(ControlPanel.#el("span", { class: "sr-only", text: kind === "error" ? "Error: " : "Warning: " }));
      text.append(String(message ?? ""));
      const close = ControlPanel.#el("button", { type: "button", class: "icon-btn", "aria-label": "Dismiss" }, ControlPanel.#icon("close"));
      const node = ControlPanel.#el("div", { class: `toast toast-${kind}` }, ControlPanel.#icon(kind, "toast-icon"), text, close);

      let timer = 0;
      const dismiss = () => node.remove();
      const arm = () => {
         clearTimeout(timer);
         timer = setTimeout(dismiss, ControlPanel.TOAST_MS);
      };
      const hold = () => clearTimeout(timer);
      node.addEventListener("pointerenter", hold);
      node.addEventListener("pointerleave", arm);
      node.addEventListener("focusin", hold);
      node.addEventListener("focusout", arm);
      close.addEventListener("click", dismiss);

      const list = this.ui.toasts;
      list.append(node);
      while (list.children.length > ControlPanel.MAX_TOASTS) list.firstElementChild.remove();
      arm();
   }

   /** Loading overlay over the map; progress in 0..1, or null for indeterminate. */
   setLoading({ visible = false, text, progress } = {}) {
      const { ui } = this;
      ControlPanel.#hide(ui.loading, !visible);
      ui.mapCanvas.setAttribute("aria-busy", String(!!visible));
      if (text != null) ControlPanel.#text(ui.loadingText, text);
      const known = Number.isFinite(progress);
      ui.loadingProgress.classList.toggle("is-indeterminate", !known);
      if (known) {
         const p = Math.min(1, Math.max(0, progress));
         ui.loadingProgress.setAttribute("aria-valuenow", String(Math.round(p * 100)));
         ui.loadingBar.style.transform = `scaleX(${p})`;
      } else {
         ui.loadingProgress.removeAttribute("aria-valuenow");
         ui.loadingBar.style.transform = "";
      }
   }

   // ---------------------------------------------------------------- shell: sections, sidebar, sheet, drawer, theme

   #bindShell() {
      const { ui } = this;
      const tabs = ControlPanel.SECTIONS.map((id) => ui[`tab${ControlPanel.#cap(id)}`]);
      tabs.forEach((tab, i) => {
         const id = ControlPanel.SECTIONS[i];
         tab.addEventListener("click", () => {
            // On phones, tapping the open section again lowers the sheet.
            if (this.mobile.matches && id === this.#section && this.#sheet !== "peek") return this.#setSheet("peek");
            this.selectSection(id);
         });
         tab.addEventListener("keydown", (e) => {
            const n = tabs.length;
            const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1 + n, ArrowUp: i - 1 + n, Home: 0, End: n - 1 }[e.key];
            if (to === undefined) return;
            e.preventDefault();
            this.selectSection(ControlPanel.SECTIONS[to % n]);
            tabs[to % n].focus();
         });
      });

      ui.sidebarToggle.addEventListener("click", () => this.#toggleSidebar());
      ui.locChip.addEventListener("click", () => {
         this.selectSection("map");
         if (!this.mobile.matches) ui.placeSearch.focus();
      });
      ui.themeToggle.addEventListener("click", () => this.#toggleTheme());
      ui.settingsOpen.addEventListener("click", () => this.#setDrawer(ui.settingsDrawer.hidden));
      ui.settingsClose.addEventListener("click", () => this.#setDrawer(false));
      this.#bindSheet();
   }

   /** Show a section ('drive' | 'map' | 'brain'); with reveal, also expands the sidebar or raises the sheet. */
   selectSection(id, { reveal = true } = {}) {
      if (!ControlPanel.SECTIONS.includes(id)) return;
      const { ui } = this;
      this.#scroll[this.#section] = ui.sideBody.scrollTop;
      this.#section = id;
      for (const s of ControlPanel.SECTIONS) {
         const on = s === id;
         const tab = ui[`tab${ControlPanel.#cap(s)}`];
         ControlPanel.#attr(tab, "aria-selected", String(on));
         tab.tabIndex = on ? 0 : -1;
         ControlPanel.#hide(ui[`sec${ControlPanel.#cap(s)}`], !on);
      }
      ui.sideBody.scrollTop = this.#scroll[id] || 0;
      ControlPanel.#save(ControlPanel.STORE.section, id);
      if (reveal) {
         if (this.mobile.matches) {
            if (this.#sheet === "peek") this.#setSheet("half");
         } else if (this.#collapsed) {
            this.#setCollapsed(false);
         }
      }
      this.#chartAt = 0;
      if (this.snap) this.#drawChart(this.snap.series || []);
      requestAnimationFrame(() => this.#placeIndicator());
   }

   /** The pill that slides under the chosen section tab (the CSS hides it on the rail and on phones). */
   #placeIndicator() {
      const tab = this.ui[`tab${ControlPanel.#cap(this.#section)}`];
      const nav = tab && tab.parentElement;
      if (!nav) return;
      let pill = nav.querySelector(".nav-indicator");
      if (!pill) {
         pill = ControlPanel.#el("span", { class: "nav-indicator", "aria-hidden": "true" });
         nav.prepend(pill);
      }
      pill.style.width = `${tab.offsetWidth}px`;
      pill.style.transform = `translateX(${tab.offsetLeft}px)`;
   }

   #toggleSidebar() {
      if (this.mobile.matches) this.#setSheet(this.#sheet === "peek" ? "half" : "peek");
      else this.#setCollapsed(!this.#collapsed);
   }

   #setCollapsed(collapsed, persist = true) {
      this.#collapsed = collapsed;
      document.documentElement.dataset.sidebar = collapsed ? "collapsed" : "expanded";
      const t = this.ui.sidebarToggle;
      const label = collapsed ? "Expand sidebar" : "Collapse sidebar";
      ControlPanel.#attr(t, "aria-expanded", String(!collapsed));
      ControlPanel.#attr(t, "aria-label", label);
      t.title = `${label} (\\)`;
      t.firstElementChild.innerHTML = ControlPanel.#svg(collapsed ? "expand" : "collapse");
      if (persist) ControlPanel.#save(ControlPanel.STORE.sidebar, collapsed ? "collapsed" : "expanded");
      this.#chartAt = 0;
      if (!collapsed && this.snap) requestAnimationFrame(() => this.snap && this.#drawChart(this.snap.series || []));
      if (!collapsed) requestAnimationFrame(() => this.#placeIndicator());
   }

   /** Phone bottom sheet: 'peek' (tabs only) | 'half' | 'full'. On desktop the sidebar ignores it. */
   #setSheet(state) {
      const { ui } = this;
      this.#sheet = ControlPanel.SHEET.includes(state) ? state : "peek";
      ui.sidebar.dataset.sheet = this.#sheet;
      const mobile = this.mobile.matches;
      if (mobile) document.documentElement.dataset.sheet = this.#sheet;
      else delete document.documentElement.dataset.sheet;
      const open = this.#sheet !== "peek";
      ControlPanel.#attr(ui.sheetHandle, "aria-expanded", String(open));
      ControlPanel.#attr(ui.sheetHandle, "aria-label", { peek: "Expand controls", half: "Expand controls to full height", full: "Collapse controls" }[this.#sheet]);
      ui.sideBody.inert = mobile && !open;
      this.#chartAt = 0;
      if (open && this.snap) requestAnimationFrame(() => this.snap && this.#drawChart(this.snap.series || []));
   }

   /** Grab handle: tap cycles peek → half → full; drag snaps to the nearest height. */
   #bindSheet() {
      const { ui } = this;
      const h = ui.sheetHandle;
      let drag = null;
      const peekPx = () => ui.sideBody.getBoundingClientRect().top - ui.sidebar.getBoundingClientRect().top;
      h.addEventListener("pointerdown", (e) => {
         if (!this.mobile.matches) return;
         this.#skipHandleClick = false;
         h.setPointerCapture(e.pointerId);
         drag = { y: e.clientY, base: window.innerHeight - ui.sidebar.getBoundingClientRect().top, moved: false, visible: 0 };
      });
      h.addEventListener("pointermove", (e) => {
         if (!drag) return;
         const dy = e.clientY - drag.y;
         if (!drag.moved && Math.abs(dy) < 6) return;
         drag.moved = true;
         drag.visible = Math.min(ui.sidebar.offsetHeight, Math.max(peekPx(), drag.base - dy));
         ui.sidebar.classList.add("is-dragging");
         ui.sidebar.style.setProperty("--sheet-drag", `${drag.visible}px`);
      });
      const end = () => {
         if (!drag) return;
         const d = drag;
         drag = null;
         ui.sidebar.classList.remove("is-dragging");
         ui.sidebar.style.removeProperty("--sheet-drag");
         if (!d.moved) return;
         this.#skipHandleClick = true;
         const stops = { peek: peekPx(), half: window.innerHeight / 2, full: ui.sidebar.offsetHeight };
         let best = "peek";
         for (const k of ControlPanel.SHEET) if (Math.abs(stops[k] - d.visible) < Math.abs(stops[best] - d.visible)) best = k;
         this.#setSheet(best);
      };
      h.addEventListener("pointerup", end);
      h.addEventListener("pointercancel", end);
      h.addEventListener("click", () => {
         if (this.#skipHandleClick) {
            this.#skipHandleClick = false;
            return;
         }
         const order = ControlPanel.SHEET;
         this.#setSheet(order[(order.indexOf(this.#sheet) + 1) % order.length]);
      });
   }

   /** Settings drawer: not modal, so the map keeps showing the effect of each change. */
   #setDrawer(open) {
      const { ui } = this;
      if (open === !ui.settingsDrawer.hidden) return;
      ControlPanel.#hide(ui.settingsDrawer, !open);
      document.documentElement.toggleAttribute("data-drawer", open);
      ControlPanel.#attr(ui.settingsOpen, "aria-expanded", String(open));
      if (open) {
         this.#drawerReturn = document.activeElement;
         this.#filterSettings();
         (this.mobile.matches ? ui.hSettings : ui.settingsFilter).focus();
         return;
      }
      const active = document.activeElement;
      if (active && active !== document.body && !ui.settingsDrawer.contains(active)) return;
      const back = this.#drawerReturn;
      (back && back !== document.body && back.isConnected && !ui.settingsDrawer.contains(back) && back.offsetParent ? back : ui.settingsOpen).focus();
   }

   #setTheme(name) {
      this.#themeName = name;
      document.documentElement.dataset.theme = name;
      const next = name === "dark" ? "light" : "dark";
      this.ui.themeToggle.setAttribute("aria-label", `Switch to ${next} theme`);
      this.ui.themeToggle.firstElementChild.innerHTML = ControlPanel.#svg(name === "dark" ? "sun" : "moon");
      this.#chartAt = 0;
   }

   #toggleTheme() {
      const current = (this.snap && this.snap.theme) || document.documentElement.dataset.theme;
      this.#run(() => this.engine.setTheme(current === "dark" ? "light" : "dark"));
   }

   /** With no saved settings yet, follow the OS dark-mode preference once. */
   #applyThemeHint() {
      let saved = null;
      try {
         saved = localStorage.getItem(Config.STORAGE_KEY);
      } catch {}
      if (saved || !window.matchMedia("(prefers-color-scheme: dark)").matches) return;
      try {
         this.engine.setTheme("dark");
      } catch {}
   }

   // ---------------------------------------------------------------- keyboard

   #onKey(e) {
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.defaultPrevented) return;
      const { ui } = this;
      const target = e.target instanceof Element ? e.target : document.body;
      const snap = this.snap;
      if (e.key === "Escape") {
         if (!ui.ctxMenu.hidden) this.#closeMenu();
         else if (ui.helpDialog.open) return; // the dialog closes itself
         else if (!ui.settingsDrawer.hidden) this.#setDrawer(false);
         else if (this.#dir.choose) this.#endChoose();
         else if (snap && snap.pickMode) this.#run(() => this.engine.setPickMode(null));
         else return;
         e.preventDefault();
         return;
      }
      if (ui.helpDialog.open) {
         if (e.key === "?" && this.shortcuts) {
            ui.helpDialog.close();
            e.preventDefault();
         }
         return;
      }
      if (!this.shortcuts || !snap || target.closest("input, select, textarea, [contenteditable]")) return;

      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      switch (key) {
         case " ":
            // Space activates a keyboard-focused control; after a mouse click it pauses instead of repeating that click.
            if (target.closest("button, a, summary, [role=menuitem]") && target.matches(":focus-visible")) return;
            this.#run(() => this.engine.togglePause());
            break;
         case ".":
            this.#run(() => this.engine.stepOnce());
            break;
         case "[":
         case "]":
            this.#nudgeSpeed(key === "]" ? 1 : -1);
            break;
         case "f":
            this.#run(() => this.engine.setFollow(!snap.follow));
            break;
         case "t":
            this.#toggleTheme();
            break;
         case "g":
            this.#setDrawer(ui.settingsDrawer.hidden);
            break;
         case "\\":
            this.#toggleSidebar();
            break;
         case "?":
            ui.helpDialog.showModal();
            break;
         case "1":
         case "2":
         case "3":
         case "4":
            this.selectSection(ControlPanel.SECTIONS[Number(key) - 1]);
            break;
         default:
            return;
      }
      e.preventDefault();
   }

   #nudgeSpeed(dir) {
      const speeds = this.snap.speeds || [];
      const i = Math.max(0, speeds.indexOf(this.snap.speed));
      const next = speeds[Math.min(speeds.length - 1, Math.max(0, i + dir))];
      if (next !== undefined && next !== this.snap.speed) this.#run(() => this.engine.setSpeed(next));
   }

   #bindHelp() {
      const { ui } = this;
      ui.helpOpen.addEventListener("click", () => ui.helpDialog.showModal());
      ui.helpClose.addEventListener("click", () => ui.helpDialog.close());
      ui.tourStart.addEventListener("click", () => {
         ui.helpDialog.close();
         this.tour?.start();
      });
      ui.helpDialog.addEventListener("click", (e) => {
         if (e.target === ui.helpDialog) ui.helpDialog.close(); // backdrop
      });
      ui.shortcutsToggle.checked = this.shortcuts;
      ui.shortcutsToggle.addEventListener("change", () => {
         this.shortcuts = ui.shortcutsToggle.checked;
         ControlPanel.#save(ControlPanel.STORE.shortcuts, this.shortcuts ? "on" : "off");
      });
   }

   // ---------------------------------------------------------------- playback

   #bindPlayback() {
      const { ui, engine } = this;
      ui.pbPlay.addEventListener("click", () => this.#run(() => engine.togglePause()));
      ui.pbStep.addEventListener("click", () => this.#run(() => engine.stepOnce()));
      ui.pbFollow.addEventListener("click", () => this.#run(() => engine.setFollow(!(this.snap && this.snap.follow))));
      ui.pbZoomOut.addEventListener("click", () => this.#run(() => engine.zoomBy(1 / 2)));
      ui.pbZoomIn.addEventListener("click", () => this.#run(() => engine.zoomBy(2)));
      ui.pickCancel.addEventListener("click", () => {
         this.#endChoose();
         this.#run(() => engine.setPickMode(null));
      });
   }

   // ---------------------------------------------------------------- map gestures: click a car, context menu

   #bindMapGestures() {
      const { ui, engine } = this;
      const cam = engine.camera;
      const menu = ui.ctxMenu;

      // A click that places a point must not also pick a car, so remember whether a pick was armed at press time.
      ui.mapCanvas.addEventListener("pointerdown", () => {
         this.#pickAtPress = engine.pickMode || this.#dir.choose || null;
      });
      if (cam && typeof cam.onClick === "function") {
         cam.onClick((p) => {
            if (this.#dir.choose) return this.#chosenAt(p);
            if (this.#pickAtPress || typeof engine.selectAgentAt !== "function") return;
            this.#run(() => engine.selectAgentAt(p));
         });
      }
      if (cam && typeof cam.onContextMenu === "function") cam.onContextMenu((world, screen) => this.#openMenu(world, screen));
      if (cam && typeof cam.onHold === "function") cam.onHold((screen, ms) => this.#showHold(screen, ms));

      for (const item of menu.querySelectorAll(".ctx-item")) item.addEventListener("click", () => this.#menuAct(item.dataset.act));
      menu.addEventListener("keydown", (e) => {
         const items = [...menu.querySelectorAll('.ctx-item:not([aria-disabled="true"])')];
         const i = items.indexOf(document.activeElement);
         const n = items.length;
         const to = { ArrowDown: (i + 1) % n, ArrowUp: i < 0 ? n - 1 : (i - 1 + n) % n, Home: 0, End: n - 1 }[e.key];
         if (e.key === "Tab") return this.#closeMenu(false);
         if (to === undefined || !n) return;
         e.preventDefault();
         e.stopPropagation();
         items[to].focus();
      });
      document.addEventListener("pointerdown", (e) => {
         if (!menu.hidden && !menu.contains(e.target)) this.#closeMenu(false);
      }, true);
      ui.mapCanvas.addEventListener("wheel", () => this.#closeMenu(false), { passive: true });
      window.addEventListener("resize", () => this.#closeMenu(false));
      window.addEventListener("blur", () => this.#closeMenu(false));
   }

   /** Progress ring while a press-and-hold counts down; screen null hides it. */
   #showHold(screen, ms) {
      const ring = this.ui.holdRing;
      ControlPanel.#hide(ring, true);
      if (!screen) return;
      ring.style.left = `${Math.round(screen.x)}px`;
      ring.style.top = `${Math.round(screen.y)}px`;
      ring.style.setProperty("--hold-ms", `${ms}ms`);
      void ring.offsetWidth; // restart the CSS animations
      ControlPanel.#hide(ring, false);
   }

   #openMenu(world, screen) {
      const { ui, engine } = this;
      const menu = ui.ctxMenu;
      const can = {
         start: typeof engine.setStartAt === "function",
         goal: typeof engine.setRoute === "function",
         stop: typeof engine.setRoute === "function",
         follow: typeof engine.selectAgentAt === "function",
         centre: true,
         cancel: true,
      };
      for (const item of menu.querySelectorAll(".ctx-item")) {
         const ok = can[item.dataset.act];
         ControlPanel.#attr(item, "aria-disabled", ok ? null : "true");
         ControlPanel.#attr(item, "title", ok ? null : "Not available in this version");
      }
      if (menu.hidden) this.#menuReturn = document.activeElement;
      this.#menuPoint = world;
      ControlPanel.#hide(menu, false);
      const { width, height } = ui.stage.getBoundingClientRect();
      const x = Math.min(Math.max(8, screen.x), width - menu.offsetWidth - 8);
      const y = screen.y + menu.offsetHeight + 8 > height ? Math.max(8, screen.y - menu.offsetHeight) : screen.y;
      menu.style.left = `${Math.round(x)}px`;
      menu.style.top = `${Math.round(y)}px`;
      menu.focus({ preventScroll: true }); // arrow keys then move into the items; no item looks pre-selected
   }

   #closeMenu(restoreFocus = true) {
      const menu = this.ui.ctxMenu;
      if (menu.hidden) return;
      const hadFocus = menu.contains(document.activeElement);
      ControlPanel.#hide(menu, true);
      const back = this.#menuReturn;
      this.#menuReturn = null;
      if (restoreFocus && hadFocus && back && back !== document.body && back.isConnected) back.focus({ preventScroll: true });
      else if (hadFocus) document.activeElement.blur();
   }

   #menuAct(act) {
      const item = this.ui.ctxMenu.querySelector(`[data-act="${act}"]`);
      if (!item || item.getAttribute("aria-disabled") === "true") return;
      const p = this.#menuPoint;
      const { engine } = this;
      this.#closeMenu();
      if (!p || act === "cancel") return;
      if (act === "start") this.#run(() => engine.setStartAt(p));
      else if (act === "goal") this.#directionsTo(this.#pointAt(p)); // through the card, so the stops stay
      else if (act === "stop") this.#addStop(this.#pointAt(p));
      else if (act === "follow") {
         this.#run(() => {
            if (!engine.selectAgentAt(p)) this.toast("No moving car close to that point. Right-click nearer a car, or press F to follow the lead car.", "info");
         });
      } else if (act === "centre") {
         this.#run(() => {
            engine.setFollow(false);
            engine.camera.x = p.x;
            engine.camera.y = p.y;
         });
      }
   }

   // ---------------------------------------------------------------- Drive: mode picker

   #buildModes() {
      const { ui, engine } = this;
      const modes = typeof MODE_INFO !== "undefined" ? MODE_INFO : [];
      const groups = ControlPanel.MODE_GROUPS.map((g) => ({ label: g.label, modes: g.modes.map((id) => modes.find((m) => m.id === id)).filter(Boolean) }));
      const placed = new Set(groups.flatMap((g) => g.modes.map((m) => m.id)));
      groups[groups.length - 1].modes.push(...modes.filter((m) => !placed.has(m.id)));

      groups.forEach((g, gi) => {
         if (!g.modes.length) return;
         const labelId = `mode-group-${gi}`;
         const chips = ControlPanel.#el("div", { class: "chips", role: "group", "aria-labelledby": labelId });
         for (const m of g.modes) {
            const chip = ControlPanel.#el("button", { type: "button", class: "chip", "aria-pressed": "false", title: m.description || m.label }, ControlPanel.MODE_SHORT[m.id] || m.label);
            if (ControlPanel.CORE_MODES.includes(m.id)) chip.append(...ControlPanel.#pdfBadge());
            chip.addEventListener("click", () => this.#run(() => engine.setMode(m.id)));
            chips.append(chip);
            this.#modeChips.set(m.id, chip);
         }
         ui.modeGroups.append(ControlPanel.#el("div", { class: "mode-group" }, ControlPanel.#el("p", { class: "mode-group-label", id: labelId, text: g.label }), chips));
      });
   }

   /** Marks what the Milestone 1 project definition (PDF) specifies. */
   static #pdfBadge() {
      return [ControlPanel.#el("span", { class: "pdf-badge", "aria-hidden": "true", title: "Milestone 1 design", text: "M1" }), ControlPanel.#el("span", { class: "sr-only", text: " (Milestone 1 core)" })];
   }

   // ---------------------------------------------------------------- Map section

   #bindMapSection() {
      const { ui, engine } = this;
      this.#placeCombo = this.#combo(ui.placeSearch, ui.searchResults, {
         pick: (o) => this.#showPlace(o.place),
         status: (msg, tone) => {
            ControlPanel.#text(ui.searchStatus, msg);
            ControlPanel.#attr(ui.searchStatus, "data-tone", tone || null);
         },
      });
      ui.placeSearch.addEventListener("input", () => ui.placeSearch.value.trim() || this.#showPlace(null));
      ui.searchForm.addEventListener("submit", (e) => {
         e.preventDefault();
         this.#placeCombo.flush();
      });
      ui.placeGo.addEventListener("click", () => this.#place && this.#run(() => engine.loadPlace(this.#place, Config.get(engine.config, "map.radiusM"))));
      ui.placeDir.addEventListener("click", () => this.#place && this.#directionsTo(this.#place));
      ui.placeStop.addEventListener("click", () => this.#place && this.#addStop(this.#place));

      for (const p of MAP_PRESETS) {
         const chip = ControlPanel.#el("button", { type: "button", class: "chip", "aria-pressed": "false", "data-id": p.id, title: [p.name, p.region, p.bundle ? "works offline" : "downloads from OpenStreetMap"].filter(Boolean).join(", ") }, p.name);
         if (p.id === DEFAULT_PRESET_ID) chip.append(ControlPanel.#el("span", { class: "chip-tag", text: "Default" }));
         // With a Directions field focused, a chip fills that field (and the focus stays there) instead of loading the place.
         chip.addEventListener("pointerdown", () => {
            const a = document.activeElement;
            this.#chipFor = a && this.#dirInputs.has(a) ? a : null;
         });
         chip.addEventListener("mousedown", (e) => this.#chipFor && e.preventDefault());
         chip.addEventListener("click", (e) => {
            const input = e.detail ? this.#chipFor : null; // detail 0: pressed from the keyboard, so no field had the focus
            this.#chipFor = null;
            const field = input && input.isConnected ? this.#dirInputs.get(input) : null;
            if (!field) return this.#run(() => engine.loadPreset(p.id));
            field.combo.reset();
            this.#setRow(field.row, { lat: p.lat, lon: p.lon, name: p.name });
            this.#focusNext(field.row);
         });
         ui.presetChips.append(chip);
      }

      const scope = Config.field("map.worldwide");
      if (scope) ui.searchScope.append(this.#buildField(scope, { compact: true }));
      const radius = Config.field("map.radiusM");
      if (radius) ui.mapRadius.append(this.#buildField(radius, { compact: true }));
      for (const key of ControlPanel.ROUTE_KEYS) {
         const f = Config.field(key);
         if (f) ui.routeFields.append(this.#buildSeg(f));
      }
      for (const key of ControlPanel.LAYER_KEYS) {
         const f = Config.field(key);
         if (f) ui.layerChips.append(this.#buildChip(f));
      }
      const basemap = Config.field("map.basemap");
      if (basemap) ui.basemapField.append(this.#buildSeg(basemap));
      const cartoKey = Config.field("map.cartoKey");
      if (cartoKey) {
         this.#cartoKeyField = this.#buildField(cartoKey, { compact: true });
         ui.basemapField.append(this.#cartoKeyField);
      }
      this.#showBaseMap();

      ui.pickStart.addEventListener("click", () => {
         const next = this.snap && this.snap.pickMode === "start" ? null : "start";
         this.#endChoose();
         this.#run(() => engine.setPickMode(next));
         if (next && this.mobile.matches) this.#setSheet("peek"); // uncover the map to place the point
      });
      ui.randomGoal.addEventListener("click", () => this.#run(() => engine.command("randomGoal")));
      ui.farLoad.addEventListener("click", () => this.#run(() => engine.loadViewArea()));
      this.#bindDirections();
   }

   /** Credit for the base map actually drawn, the CARTO key field (CARTO only) and why the fallback shows, when it does. */
   #showBaseMap() {
      const { ui } = this;
      const { basemap } = this.engine.config.map;
      const cartoKey = this.engine.config.map.cartoKey || window.NNAC_CARTO_KEY || ""; // as AppEngine draws it
      const why = BaseMap.unavailable(basemap, cartoKey);
      ui.mapCredit.innerHTML = BaseMap.credit(BaseMap.pick(basemap, cartoKey));
      if (this.#cartoKeyField) ControlPanel.#hide(this.#cartoKeyField, basemap !== "carto");
      ControlPanel.#hide(ui.basemapNote, !why);
      ControlPanel.#hide(ui.cartoKeyLink, basemap !== "carto");
      ControlPanel.#text(ui.basemapWhy, why);
   }

   #worldwide() {
      return !!Config.get(this.engine.config || {}, "map.worldwide");
   }

   /** Middle of the view as {lat, lon}: place search ranks what is near it first. */
   #mapCentre() {
      const { mapData, camera } = this.engine;
      return mapData ? mapData.unproject(camera.x, camera.y) : null;
   }

   /** A world point as a place named by its coordinates, like a dropped pin. */
   #pointAt(p) {
      const g = this.engine.mapData.unproject(p.x, p.y);
      return { lat: g.lat, lon: g.lon, name: ControlPanel.#coords(g) };
   }

   /** "7.00689, 79.95432": a point without a name, as Google Maps shows one. */
   static #coords(g) {
      return `${g.lat.toFixed(5)}, ${g.lon.toFixed(5)}`;
   }

   /** The place picked in the Place search, with what can be done with it; null hides the card. */
   #showPlace(place) {
      const { ui } = this;
      this.#place = place;
      ControlPanel.#hide(ui.placeCard, !place);
      if (!place) return;
      ui.placeSearch.value = place.name;
      ControlPanel.#text(ui.placeCardName, place.name);
      ControlPanel.#text(ui.placeCardDetail, [ControlPanel.#cap(place.kind || "place"), place.region].filter(Boolean).join(" · "));
   }

   /**
    * A search field with suggestions, as an ARIA combobox: the focus stays in
    * the field and aria-activedescendant marks the option the arrow keys are
    * on. The suggestions from local(query) show at once; places matching what
    * was typed (Geocoder: Photon, else Nominatim) join them SUGGEST_MS after
    * the typing stops, the request before aborted. Typing asks Photon only:
    * Nominatim, the fallback, forbids search as you type, so it answers only
    * a search asked for (Enter, flush). Enter picks the option the arrows are
    * on, else the first place for what was typed, else searches now; Esc
    * closes. Clicking the field or pressing Down opens the list; focusing it
    * alone doesn't, but on phones it raises the sheet so the list has room.
    * An option is {name, detail?, icon, group?, place?, act?}.
    * @param input {HTMLInputElement}
    * @param list {HTMLUListElement} role=listbox, id set
    * @param opts {{local?: function(string): object[], pick: function(object), status: function(string, string=)}}
    * @returns {{flush: function(), reset: function()}} flush searches now (Nominatim too); reset forgets what was typed
    */
   #combo(input, list, { local = () => [], pick, status }) {
      let options = [];
      let found = [];
      let active = -1;
      let typed = false;
      let timer = 0;
      let ctrl = null;
      const setActive = (i) => {
         active = i;
         for (const li of list.querySelectorAll("[role=option]")) ControlPanel.#attr(li, "aria-selected", String(+li.dataset.i === i));
         ControlPanel.#attr(input, "aria-activedescendant", i >= 0 ? `${list.id}-${i}` : null);
         if (i >= 0) list.querySelector(`[data-i="${i}"]`).scrollIntoView({ block: "nearest" });
      };
      const close = () => {
         setActive(-1);
         ControlPanel.#hide(list, true);
         ControlPanel.#attr(input, "aria-expanded", "false");
      };
      const open = () => {
         options = [...local(typed ? input.value.trim() : ""), ...found];
         const nodes = [];
         let group = null;
         options.forEach((o, i) => {
            if (o.group && o.group !== group) nodes.push(ControlPanel.#el("li", { class: "opt-head", "aria-hidden": "true", text: o.group }));
            group = o.group;
            nodes.push(ControlPanel.#el("li", { class: "opt", role: "option", id: `${list.id}-${i}`, "data-i": i, "aria-selected": "false" },
               ControlPanel.#icon(o.icon, "opt-icon"),
               ControlPanel.#el("span", { class: "opt-name", text: o.name }),
               ...(o.detail ? [ControlPanel.#el("span", { class: "opt-detail", text: o.detail })] : [])));
         });
         list.replaceChildren(...nodes);
         active = -1;
         ControlPanel.#attr(input, "aria-activedescendant", null);
         ControlPanel.#hide(list, !options.length);
         ControlPanel.#attr(input, "aria-expanded", String(options.length > 0));
      };
      const ask = async (q, fallback = false) => {
         clearTimeout(timer);
         ctrl?.abort();
         const c = (ctrl = new AbortController());
         status("Searching…");
         try {
            const { places, source } = await Geocoder.search(q, { near: this.#mapCentre(), worldwide: this.#worldwide(), fallback, signal: c.signal });
            if (c.signal.aborted) return;
            found = places.map((p) => ({ group: "Places", name: p.name, detail: [p.kind && ControlPanel.#cap(p.kind), p.region].filter(Boolean).join(" · "), icon: "pin", place: p }));
            if (document.activeElement !== input) return status("");
            open();
            const via = source === "nominatim" ? " by Nominatim (Photon didn't answer)" : "";
            const world = this.#worldwide();
            status(places.length
               ? `${places.length} ${places.length === 1 ? "place" : "places"} found${via}. Up and down arrows move through the list.`
               : `No places ${world ? "" : "in Sri Lanka "}match “${q}”${via}. Try a town or suburb name${world ? "" : ", or turn on search outside Sri Lanka"}.`);
         } catch (err) {
            if (c.signal.aborted) return;
            found = [];
            if (fallback) status((err && err.message) || String(err), "error");
            else status(document.activeElement === input ? "Suggestions aren't loading. Press Enter to search." : "");
         }
      };
      const choose = (i) => {
         close();
         typed = false;
         found = [];
         status("");
         pick(options[i]);
      };
      input.addEventListener("input", () => {
         typed = true;
         found = [];
         clearTimeout(timer);
         ctrl?.abort();
         open();
         const q = input.value.trim();
         if (q.length < 2) return status("");
         timer = setTimeout(() => ask(q), ControlPanel.SUGGEST_MS);
      });
      input.addEventListener("click", () => list.hidden && open());
      input.addEventListener("focus", () => this.mobile.matches && this.#setSheet("full")); // a half sheet leaves the list under the keyboard
      input.addEventListener("blur", () => {
         clearTimeout(timer); // no suggestions for a field that was left
         close();
      });
      input.addEventListener("keydown", (e) => {
         if (e.isComposing) return;
         const shown = !list.hidden;
         if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (!shown) open();
            const n = options.length;
            const step = e.key === "ArrowDown" ? 1 : -1;
            if (n) setActive(active < 0 ? (step > 0 ? 0 : n - 1) : (active + step + n) % n);
         } else if (e.key === "Enter") {
            const i = shown && active >= 0 ? active : typed ? options.findIndex((o) => o.place) : -1;
            const q = input.value.trim();
            if (i >= 0) choose(i);
            else if (typed && q.length >= 2) ask(q, true);
            else return;
            e.preventDefault();
         } else if (e.key === "Escape" && shown) {
            e.preventDefault(); // the page's own Esc (cancel a pick, close a drawer) waits for the next press
            close();
         }
      });
      list.addEventListener("mousedown", (e) => e.preventDefault()); // keep the focus in the field
      list.addEventListener("click", (e) => {
         const li = e.target.closest("[role=option]");
         if (li) choose(+li.dataset.i);
      });
      return {
         flush: () => {
            const q = input.value.trim();
            if (q.length < 2) return;
            input.focus(); // the results show only while the field has the focus (the Search button took it)
            ask(q, true);
         },
         reset: () => {
            typed = false;
            found = [];
            clearTimeout(timer);
            ctrl?.abort();
            close();
         },
      };
   }

   // ---------------------------------------------------------------- Map section: directions

   /**
    * Directions card, laid out like Google Maps directions: From (A), stops
    * (1, 2, …) and To (B), each a search field whose suggestions start with
    * "Your start" (From only), "Choose on map" and the quick picks. A row is
    * {id, text, place, you}: place is {lat, lon, name} once chosen, and you
    * marks "Your start". The card follows the route the cars drive
    * (#syncDirections), and so comes back with it after a reload.
    */
   #bindDirections() {
      const { ui } = this;
      const d = this.#dir;
      ui.dirAdd.addEventListener("click", () => {
         if (d.rows.length - 2 >= MAX_STOPS) return;
         const row = this.#newRow();
         d.rows.splice(d.rows.length - 1, 0, row);
         this.#setDirty(true);
         this.#renderRows();
         this.#rowInput(row).focus();
      });
      ui.dirSwap.addEventListener("click", () => {
         d.rows.reverse();
         this.#setDirty(true);
         this.#renderRows();
         this.#dirSay(d.rows.length > 2 ? "From and To swapped; the stops are in reverse order." : "From and To swapped.");
      });
      ui.dirGo.addEventListener("click", () => this.#getDirections());
      ui.dirClear.addEventListener("click", () => {
         const { engine } = this;
         this.#endChoose();
         // Also a route still loading or restoring, or only a start pin: clearRoute stops and forgets them all.
         const had = d.job || engine.userStart || engine.userGoal || engine.pendingPins;
         d.job = null;
         this.#dirBusy(false);
         this.#fillRows(null);
         this.#dirSay("");
         if (had) this.#run(() => engine.clearRoute());
      });
      // A route that changed while the user was typing in the card is shown once they leave the field.
      ui.dirRows.addEventListener("focusout", () => setTimeout(() => this.#syncDirections()));
      this.#fillRows(null);
   }

   #newRow() {
      return { id: ++this.#dir.seq, text: "", place: null, you: false };
   }

   #rowInput(row) {
      return this.ui.dirRows.querySelector(`#dir-in-${row.id}`);
   }

   /** "From", "Stop 2", "To" for row i of n. */
   static #rowName(i, n) {
      return i === 0 ? "From" : i === n - 1 ? "To" : `Stop ${i}`;
   }

   /** "the start", "stop 2", "the destination" for row i of n. */
   static #rowWhat(i, n) {
      return i === 0 ? "the start" : i === n - 1 ? "the destination" : `stop ${i}`;
   }

   /** Whether the card has changes Get directions hasn't applied; the summary says it is out of date meanwhile. */
   #setDirty(on) {
      this.#dir.dirty = on;
      ControlPanel.#hide(this.ui.dirStale, !on);
      ControlPanel.#attr(this.ui.dirSummary, "data-stale", on ? "" : null);
   }

   #dirSay(msg, tone) {
      ControlPanel.#text(this.ui.dirStatus, msg);
      ControlPanel.#attr(this.ui.dirStatus, "data-tone", tone || null);
   }

   /**
    * Rows from the route (null: From is your start, To is empty). Row objects
    * are refilled in place, by position, so their nodes (and focus) stay.
    */
   #fillRows(route) {
      const d = this.#dir;
      const you = { text: "Your start", place: null, you: true };
      const at = (p) => ({ text: p.name || ControlPanel.#coords(p), place: { lat: p.lat, lon: p.lon, name: p.name || undefined }, you: false });
      d.way = route ? [route.from, ...route.stops, route.to] : [];
      const data = route ? d.way.map((p, i) => (i === 0 && !p.name ? you : at(p))) : [you, { text: "", place: null, you: false }];
      d.rows = data.map((x, i) => Object.assign(d.rows[i] || this.#newRow(), x));
      this.#setDirty(false);
      this.#renderRows();
   }

   #renderRows() {
      const { ui } = this;
      const rows = this.#dir.rows;
      this.#sync(ui.dirRows, rows, (r) => r.id, (r) => this.#rowNode(r), (li, r, i) => this.#patchRow(li, r, i, rows.length));
      const full = rows.length - 2 >= MAX_STOPS;
      ui.dirAdd.disabled = full;
      ControlPanel.#attr(ui.dirAdd, "title", full ? `Up to ${MAX_STOPS} stops` : null);
      if (this.snap) this.#updatePick(this.snap.pickMode || null); // the hint names the row being chosen, which may have moved
   }

   /** One row: marker, search field with its suggestions, move up / move down / remove. */
   #rowNode(row) {
      const inputId = `dir-in-${row.id}`;
      const input = ControlPanel.#el("input", { type: "text", class: "input dir-input", id: inputId, role: "combobox", "aria-autocomplete": "list", "aria-expanded": "false", "aria-controls": `dir-list-${row.id}`, "aria-describedby": "dir-status", autocomplete: "off", spellcheck: "false", enterkeyhint: "go" });
      const list = ControlPanel.#el("ul", { class: "suggest", id: `dir-list-${row.id}`, role: "listbox", hidden: true });
      input.addEventListener("input", () => {
         Object.assign(row, { text: input.value, place: null, you: false });
         this.#setDirty(true);
         ControlPanel.#attr(input, "aria-invalid", null);
      });
      const combo = this.#combo(input, list, {
         local: (q) => this.#rowSuggestions(row, q),
         pick: (o) => {
            if (o.act === "map") return this.#chooseOnMap(row);
            this.#setRow(row, o.place, o.act === "you");
            this.#focusNext(row);
         },
         status: (msg, tone) => this.#dirSay(msg, tone),
      });
      this.#dirInputs.set(input, { row, combo });
      // Enter with the list closed plans the trip.
      input.addEventListener("keydown", (e) => e.key === "Enter" && !e.defaultPrevented && !e.isComposing && list.hidden && this.#getDirections());
      const btn = (act, icon) => {
         const b = ControlPanel.#el("button", { type: "button", class: "icon-btn icon-btn-sm", "data-act": act }, ControlPanel.#icon(icon));
         b.addEventListener("click", () => this.#rowAct(row, act));
         return b;
      };
      return ControlPanel.#el("li", { class: "dir-row" },
         ControlPanel.#el("span", { class: "dir-mark", "aria-hidden": "true" }),
         ControlPanel.#el("div", { class: "dir-field" }, ControlPanel.#el("label", { class: "sr-only", for: inputId }), input, list),
         ControlPanel.#el("div", { class: "dir-acts" }, btn("up", "up"), btn("down", "chevron"), btn("remove", "close")));
   }

   #patchRow(li, row, i, n) {
      const kind = i === 0 ? "from" : i === n - 1 ? "to" : "stop";
      const name = ControlPanel.#rowName(i, n);
      const input = li.querySelector(".dir-input");
      ControlPanel.#attr(li, "data-kind", kind);
      ControlPanel.#text(li.querySelector(".dir-mark"), i === 0 ? "A" : i === n - 1 ? "B" : String(i));
      ControlPanel.#text(li.querySelector("label"), name);
      ControlPanel.#attr(li.querySelector(".suggest"), "aria-label", `Places for ${name}`);
      ControlPanel.#attr(input, "placeholder", { from: "Choose a starting point", stop: "Add a stop", to: "Choose a destination" }[kind]);
      if (input.value !== row.text) input.value = row.text;
      const [up, down, remove] = li.querySelectorAll(".dir-acts button");
      up.disabled = i === 0;
      down.disabled = i === n - 1;
      ControlPanel.#hide(remove, n <= 2);
      for (const [b, verb] of [[up, "Move up"], [down, "Move down"], [remove, "Remove"]]) {
         ControlPanel.#attr(b, "aria-label", `${verb}: ${name}`);
         ControlPanel.#attr(b, "title", verb);
      }
   }

   /**
    * "Your start" (From only), "Choose on map", then the quick picks whose
    * name holds what was typed and that are within MAX_ROUTE_KM (the most
    * directions span) of every other point of the route.
    */
   #rowSuggestions(row, query) {
      const q = query.toLowerCase();
      const rows = this.#dir.rows;
      const start = this.#startPoint();
      const others = rows.map((r, i) => (r === row ? null : r.place || (r.you || (i === 0 && !r.text.trim()) ? start : null))).filter(Boolean);
      const reach = (p) => others.every((o) => OsmImporter.distanceM(o, p) <= MAX_ROUTE_KM * 1000);
      const out = [];
      if (rows[0] === row) out.push({ act: "you", name: "Your start", detail: "Where the cars start now", icon: "locate" });
      out.push({ act: "map", name: "Choose on map", detail: "Then click or tap the map", icon: "crosshair" });
      for (const p of MAP_PRESETS) {
         if ((!q || p.name.toLowerCase().includes(q)) && reach(p)) out.push({ group: "Quick picks", name: p.name, detail: p.region, icon: "pin", place: { lat: p.lat, lon: p.lon, name: p.name } });
      }
      return out;
   }

   /** Where the cars start now, {lat, lon, name}: what "Your start" means. */
   #startPoint() {
      const { task, mapData, userStart } = this.engine;
      if (userStart) return userStart;
      return task && mapData ? { ...mapData.unproject(task.start.x, task.start.y), name: task.startName || undefined } : null;
   }

   /** Put a place (or, with you, "Your start") in a row. */
   #setRow(row, place, you = false) {
      Object.assign(row, { text: you ? "Your start" : place.name, place: you ? null : place, you });
      this.#setDirty(true);
      this.#renderRows();
      ControlPanel.#attr(this.#rowInput(row), "aria-invalid", null);
   }

   /** After a row is filled, on to the next empty one, as in Google Maps. */
   #focusNext(row) {
      const rows = this.#dir.rows;
      const next = rows.slice(rows.indexOf(row) + 1).find((r) => !r.you && !r.place && !r.text.trim());
      if (next) this.#rowInput(next).focus();
   }

   /** Move a row up or down (markers follow the position), or remove it. */
   #rowAct(row, act) {
      const d = this.#dir;
      const rows = d.rows;
      const i = rows.indexOf(row);
      if (i < 0) return;
      const what = row.you ? "Your start" : row.text.trim() || "Empty stop";
      if (act === "remove") {
         if (rows.length <= 2) return;
         if (d.choose === row.id) this.#endChoose();
         rows.splice(i, 1);
         this.#setDirty(true);
         this.#renderRows();
         this.#rowInput(rows[Math.min(i, rows.length - 1)]).focus(); // the pressed button is gone
         this.#dirSay(`${what} removed.`);
         return;
      }
      const j = act === "up" ? i - 1 : i + 1;
      if (j < 0 || j >= rows.length) return;
      [rows[i], rows[j]] = [rows[j], rows[i]];
      this.#setDirty(true);
      this.#renderRows();
      // Moving the row's node can drop the focus, and the pressed button may now be disabled (top or bottom).
      const li = this.#lists.get(this.ui.dirRows).get(row.id);
      const same = li.querySelector(`[data-act="${act}"]`);
      (same.disabled ? li.querySelector(`[data-act="${act === "up" ? "down" : "up"}"]`) : same).focus();
      this.#dirSay(`${what} is now ${ControlPanel.#rowWhat(j, rows.length)}.`);
   }

   /** "Choose on map": the next click on the map fills the row (the engine's pick mode stays off meanwhile). */
   #chooseOnMap(row) {
      const d = this.#dir;
      if (this.engine.pickMode) this.#run(() => this.engine.setPickMode(null));
      d.choose = row.id;
      d.sheet = this.#sheet;
      if (this.mobile.matches) this.#setSheet("peek"); // uncover the map
      this.#refresh();
   }

   #chosenAt(p) {
      const d = this.#dir;
      const row = d.rows.find((r) => r.id === d.choose);
      this.#endChoose();
      if (!row || !this.engine.mapData) return;
      this.#setRow(row, this.#pointAt(p));
      if (!this.mobile.matches) {
         this.#rowInput(row).focus();
         this.#focusNext(row);
      }
   }

   /** Stop waiting for a "Choose on map" click; the phone sheet comes back up as it was. */
   #endChoose() {
      const d = this.#dir;
      if (!d.choose) return;
      d.choose = null;
      if (this.mobile.matches && d.sheet && d.sheet !== "peek") this.#setSheet(d.sheet);
      if (this.snap) this.#refresh();
   }

   #revealDirections() {
      this.selectSection("map");
      this.ui.directions.scrollIntoView({ block: "nearest" });
   }

   /** Directions from the card's From to `place` (Place search: Directions to here). */
   #directionsTo(place) {
      const rows = this.#dir.rows;
      this.#setRow(rows[rows.length - 1], place);
      this.#revealDirections();
      this.#getDirections();
   }

   /** `place` as a stop just before the destination (an empty stop row takes it); with a destination set, the trip is planned at once. */
   #addStop(place) {
      const d = this.#dir;
      const rows = d.rows;
      let row = rows.slice(1, -1).find((r) => !r.you && !r.place && !r.text.trim());
      if (!row) {
         if (rows.length - 2 >= MAX_STOPS) return this.toast(`Directions take up to ${MAX_STOPS} stops.`, "warn");
         row = this.#newRow();
         rows.splice(rows.length - 1, 0, row);
      }
      this.#setRow(row, place);
      const to = rows[rows.length - 1];
      this.#revealDirections();
      if (to.place || to.you) return this.#getDirections();
      this.#dirSay("Stop added. Choose a destination, then Get directions.");
      if (!this.mobile.matches) this.#rowInput(to).focus();
   }

   /**
    * Plan the trip in the card with engine.setRoute. Empty stops are left
    * out and an empty From is your start. A name typed but not picked takes
    * the first place found for it (a search asked for, so Nominatim may
    * answer). Two points in a row at the same place are refused. A newer
    * request, or Clear, replaces one still running (the engine cancels its
    * route, which then resolves false quietly).
    */
   async #getDirections() {
      const d = this.#dir;
      this.#endChoose();
      const job = (d.job = {});
      const current = () => d.job === job;
      const refuse = (row, msg) => {
         const input = this.#rowInput(row);
         ControlPanel.#attr(input, "aria-invalid", "true");
         this.#dirSay(msg, "error");
         input.focus();
      };
      this.#dirBusy(true);
      try {
         const rows = d.rows.filter((r, i, all) => i === 0 || i === all.length - 1 || r.you || r.place || r.text.trim());
         for (const r of rows) {
            const text = r.text.trim();
            if (r.you || r.place || !text) continue;
            const { places } = await Geocoder.search(text, { near: this.#mapCentre(), worldwide: this.#worldwide(), fallback: true });
            if (!current()) return;
            if (!places.length) return refuse(r, `No place matches “${text}”. Check the spelling, or choose it on the map.`);
            this.#setRow(r, places[0]);
         }
         const to = rows[rows.length - 1];
         if (!to.you && !to.place) return refuse(to, "Choose a destination.");
         // "Your start", and an empty From, are the point the cars start from now.
         const start = this.#startPoint();
         const pts = rows.map((r) => r.place || start);
         const same = pts.findIndex((p, i) => i > 0 && p && pts[i - 1] && OsmImporter.distanceM(p, pts[i - 1]) < ControlPanel.SAME_PLACE_M);
         if (same > 0) {
            const name = (r) => ControlPanel.#rowName(d.rows.indexOf(r), d.rows.length);
            return refuse(rows[same], `${name(rows[same - 1])} and ${name(rows[same])} are the same place.`);
         }
         const route = { stops: pts.slice(1, -1), to: pts[pts.length - 1] };
         if (rows[0].place) route.from = rows[0].place;
         if (!(await this.engine.setRoute(route)) || !current()) return;
         // The card now shows the route the cars drive, also when the focus stayed in a field.
         this.#setDirty(false);
         this.#syncDirections();
      } catch (err) {
         if (current()) this.#dirSay((err && err.message) || String(err), "error");
      } finally {
         if (current()) {
            d.job = null;
            this.#dirBusy(false);
         }
      }
   }

   /** While a route loads, the button and the status line say so (the engine's toast says how it went). */
   #dirBusy(busy) {
      const say = "Finding the route…";
      ControlPanel.#text(this.ui.dirGoLabel, busy ? say : "Get directions");
      if (busy) this.#dirSay(say);
      else if (this.ui.dirStatus.textContent === say) this.#dirSay("");
   }

   /**
    * The card follows the route the cars drive (engine.getRoute): the
    * summary always, the rows when the route changed, unless the user is
    * typing in one of them. Points nudged a few metres by roads loading
    * later count as the same route.
    */
   #syncDirections() {
      const route = this.engine.getRoute();
      this.#renderSummary(route);
      const d = this.#dir;
      const way = route ? [route.from, ...route.stops, route.to] : [];
      const same = way.length === d.way.length && way.every((p, i) => p.name === d.way[i].name && Math.abs(p.lat - d.way[i].lat) + Math.abs(p.lon - d.way[i].lon) < 5e-4);
      if (same || (d.dirty && this.#dirInputs.has(document.activeElement))) return;
      this.#fillRows(route);
   }

   /** "14.4 km by road · 18 min · 2 legs", and each leg's road distance and driving time when there are stops (times only with speed limits). */
   #renderSummary(route) {
      const { ui } = this;
      ControlPanel.#hide(ui.dirSummary, !route);
      if (!route) return;
      const n = route.legs.length;
      const eta = (min) => (min !== null && min !== undefined ? ` · ${fmtMinutes(min)}` : "");
      ControlPanel.#text(ui.dirTotal, `${route.totalKm.toFixed(1)} km by road${eta(route.totalMinutes)}${n > 1 ? ` · ${n} legs` : ""}`); // as the engine's toast says it
      const mark = (i) => ControlPanel.#el("span", { class: "dir-mark dir-mark-sm", "data-kind": i === 0 ? "from" : i === n ? "to" : "stop", text: i === 0 ? "A" : i === n ? "B" : String(i) });
      this.#sync(ui.dirLegs, n > 1 ? route.legs : [], (_, i) => `${i}/${n}`, (_, i) => ControlPanel.#el("li", { class: "dir-leg" },
         ControlPanel.#el("span", { class: "dir-leg-marks", "aria-hidden": "true" }, mark(i), "→", mark(i + 1)),
         ControlPanel.#el("span", { class: "dir-leg-name" }, ControlPanel.#el("span", { class: "sr-only", text: `Leg ${i + 1} to ` }), ControlPanel.#el("span")),
         ControlPanel.#el("span", { class: "dir-leg-km" })), (li, leg) => {
         const to = leg.to.name || ControlPanel.#coords(leg.to);
         ControlPanel.#text(li.querySelector(".dir-leg-name").lastElementChild, to);
         ControlPanel.#attr(li.querySelector(".dir-leg-name"), "title", to);
         ControlPanel.#text(li.querySelector(".dir-leg-km"), (leg.km < 1 ? `${Math.round(leg.km * 1000)} m` : `${leg.km.toFixed(1)} km`) + eta(leg.minutes));
      });
   }

   // ---------------------------------------------------------------- Brain section

   #bindBrainSection() {
      const { ui, engine } = this;
      for (const o of NET_ACTIVATION_OPTIONS) ui.archActivation.append(ControlPanel.#el("option", { value: o.value, text: o.label }));
      ui.archActivation.addEventListener("change", () => this.#queueArch(true));
      ui.archAdd.addEventListener("click", () => {
         const layers = this.#arch.layers;
         if (layers.length >= 6) return;
         layers.push(8);
         this.#renderLayers();
         this.#queueArch();
      });
      for (const key of ["sensors.rays", "sensors.spreadDeg", "sensors.rangeM", "sensors.speed", "sensors.guidance"]) {
         const f = Config.field(key);
         if (f) ui.archInputs.append(this.#buildField(f, { compact: true }));
      }
      ui.brainSave.addEventListener("click", () => this.#run(() => engine.saveBrain()));
      ui.brainExport.addEventListener("click", () => this.#run(() => engine.exportBrain()));
      ui.brainImport.addEventListener("click", () => ui.brainFile.click());
      ui.brainPretrained.addEventListener("click", () => this.#run(() => engine.loadPretrained()));
      ui.brainFile.addEventListener("change", () => {
         const file = ui.brainFile.files && ui.brainFile.files[0];
         ui.brainFile.value = "";
         if (file) this.#run(() => engine.importBrain(file));
      });
      this.#confirmButton(ui.brainFresh, "Click again to start fresh", () => engine.startFresh());
      this.#confirmButton(ui.brainReset, "Click again to reset to Milestone 1", () => engine.resetBrain());
      ui.netGoDrive.addEventListener("click", () => {
         this.selectSection("drive");
         const first = this.#modeChips.get("evolution") || this.#modeChips.values().next().value;
         if (first) first.focus();
      });
   }

   /** Two-step destructive action: the first click arms the button for 4 s, the second runs fn. */
   #confirmButton(btn, confirmLabel, fn, precheck) {
      const label = btn.querySelector(".btn-label");
      const original = label.textContent;
      let timer = 0;
      const disarm = () => {
         clearTimeout(timer);
         delete btn.dataset.armed;
         label.textContent = original;
      };
      btn.addEventListener("click", () => {
         if ("armed" in btn.dataset) {
            disarm();
            this.#run(fn);
            return;
         }
         if (precheck && !precheck()) return;
         btn.dataset.armed = "";
         label.textContent = confirmLabel;
         timer = setTimeout(disarm, 4000);
      });
      btn.addEventListener("blur", disarm);
   }

   /** Call an engine method; surface sync throws and async rejections as toasts, then refresh. */
   #run(fn) {
      const fail = (err) => this.toast((err && err.message) || String(err), "error");
      try {
         const result = fn();
         if (result && typeof result.then === "function") result.catch(fail);
      } catch (err) {
         fail(err);
      }
      if (this.snap) this.#refresh();
   }

   // ---------------------------------------------------------------- settings drawer

   #buildSettings() {
      const { ui } = this;
      for (const g of CONFIG_GROUPS) {
         const fields = CONFIG_SCHEMA.filter((f) => f.group === g.id);
         if (!fields.length) continue;
         const summary = ControlPanel.#el("summary", {},
            ControlPanel.#el("span", { text: g.label }),
            ControlPanel.#el("span", { class: "group-count", text: String(fields.length) }, ControlPanel.#el("span", { class: "sr-only", text: " settings" })),
            ControlPanel.#icon("chevron", "group-chevron"));
         const body = ControlPanel.#el("div", { class: "group-body" }, ...fields.map((f) => this.#buildField(f)));
         ui.settingsGroups.append(ControlPanel.#el("details", { class: "group", "data-group": g.id, "data-label": g.label.toLowerCase() }, summary, body));
      }

      ui.settingsFilter.addEventListener("input", () => this.#filterSettings());
      ui.settingsModeOnly.checked = ControlPanel.#load(ControlPanel.STORE.modeOnly) !== "off";
      ui.settingsModeOnly.addEventListener("change", () => {
         ControlPanel.#save(ControlPanel.STORE.modeOnly, ui.settingsModeOnly.checked ? "on" : "off");
         this.#filterSettings();
      });
      this.#confirmButton(ui.settingsReset, "Click again to reset every setting", () => this.engine.resetConfig());
   }

   /** Search by label/help/key, and optionally hide groups that do nothing for the current driver. */
   #filterSettings() {
      const { ui } = this;
      const raw = ui.settingsFilter.value.trim();
      const q = raw.toLowerCase();
      const modeOnly = ui.settingsModeOnly.checked;
      const mode = this.engine.mode || (this.snap && this.snap.mode);
      let shown = 0;
      let other = 0;
      for (const group of ui.settingsGroups.children) {
         const modes = ControlPanel.GROUP_MODES[group.dataset.group];
         const forMode = !modeOnly || !modes || modes.includes(mode);
         const groupHit = group.dataset.label.includes(q);
         let any = false;
         for (const field of group.querySelectorAll(".field")) {
            const hit = !q || groupHit || field.dataset.search.includes(q);
            if (hit && !forMode) other++;
            ControlPanel.#hide(field, !(hit && forMode));
            if (hit && forMode) {
               any = true;
               shown++;
            }
         }
         ControlPanel.#hide(group, !any);
         if (q) group.open = any;
      }
      const parts = [];
      if (q) parts.push(shown ? `${shown} matching ${shown === 1 ? "setting" : "settings"}.` : `No settings${modeOnly ? " for this driver" : ""} match “${raw}”.`);
      if (other) parts.push(`${other} more for other drivers hidden.`);
      ControlPanel.#text(ui.settingsFilterStatus, parts.join(" "));
   }

   /**
    * One control for a CONFIG_SCHEMA field, bound to engine.setConfig. The same key may appear in several places.
    * compact (sidebar): the help text moves to a tooltip and stays readable to screen readers; the drawer shows it in full.
    */
   #buildField(f, { compact = false } = {}) {
      const id = `cfg-${f.key.replace(/\./g, "-")}-${++this.#fieldSeq}`;
      const helpId = f.help ? `${id}-help` : null;
      const label = ControlPanel.#el("label", { class: "label", for: id, text: f.label });
      const apply = ControlPanel.APPLY_TEXT[f.apply] ? ControlPanel.#el("span", { class: "apply", text: ControlPanel.APPLY_TEXT[f.apply] }) : null;
      const help = f.help ? ControlPanel.#el("p", { class: compact ? "sr-only" : "hint", id: helpId, text: f.help }) : null;
      const wrap = ControlPanel.#el("div", { class: "field", title: compact ? f.help || null : null, "data-search": `${f.label} ${f.help || ""} ${f.key}`.toLowerCase() });
      const set = (value) => this.#run(() => this.engine.setConfig(f.key, value));
      const ctrl = { f, kind: f.type, input: null, out: null, error: null };

      if (f.type === "toggle") {
         ctrl.input = ControlPanel.#el("input", { type: "checkbox", role: "switch", class: "switch", id, "aria-describedby": helpId });
         ctrl.input.addEventListener("change", () => set(ctrl.input.checked));
         const name = ControlPanel.#el("div", { class: "field-head" }, label);
         if (apply) name.append(apply);
         wrap.append(ControlPanel.#el("div", { class: "field-inline" }, name, ctrl.input));
         if (help) wrap.append(help);
      } else {
         const head = ControlPanel.#el("div", { class: "field-head" }, label);
         if (apply) head.append(apply);
         wrap.append(head);

         if (f.type === "range") {
            ctrl.input = ControlPanel.#el("input", { type: "range", class: "range", id, min: f.min, max: f.max, step: f.step, "aria-describedby": helpId });
            ctrl.out = ControlPanel.#el("span", { class: "readout", "aria-hidden": "true" }); // the slider's aria-valuetext carries the value
            head.append(ctrl.out);
            ctrl.input.addEventListener("input", () => {
               this.#showReadout(ctrl, ctrl.input.valueAsNumber);
               if (f.apply === "live") set(ctrl.input.valueAsNumber);
            });
            ctrl.input.addEventListener("change", () => f.apply !== "live" && set(ctrl.input.valueAsNumber));
         } else if (f.type === "select") {
            ctrl.input = ControlPanel.#el("select", { class: "input", id, "aria-describedby": helpId });
            for (const o of f.options) ctrl.input.append(ControlPanel.#el("option", { value: o.value, text: o.label }));
            ctrl.input.addEventListener("change", () => set(ctrl.input.value));
         } else if (f.type === "number") {
            ctrl.input = ControlPanel.#el("input", { type: "number", class: "input", id, min: f.min, max: f.max, step: f.step, "aria-describedby": helpId });
            ctrl.input.addEventListener("change", () => set(ctrl.input.valueAsNumber));
         } else {
            const errorId = `${id}-error`;
            ctrl.input = ControlPanel.#el("input", { type: "text", class: "input", id, autocomplete: "off", spellcheck: "false", "aria-describedby": [helpId, errorId].filter(Boolean).join(" ") });
            ctrl.error = ControlPanel.#el("p", { class: "field-error", id: errorId, hidden: true });
            const valid = () => f.format !== "layers" || !!Config.parseLayers(ctrl.input.value);
            ctrl.input.addEventListener("input", () => ControlPanel.#markInvalid(ctrl.input, ctrl.error, valid()));
            ctrl.input.addEventListener("change", () => valid() && set(ctrl.input.value.replace(/\s+/g, "")));
         }
         wrap.append(ctrl.input);
         if (help) wrap.append(help);
         if (ctrl.error) wrap.append(ctrl.error);
      }
      this.#register(ctrl);
      return wrap;
   }

   /** A select or toggle as an inline segmented control (one click, every option visible); help as a tooltip. */
   #buildSeg(f) {
      const id = `cfg-${f.key.replace(/\./g, "-")}-${++this.#fieldSeq}`;
      const options = f.type === "toggle" ? [{ value: false, label: "Off" }, { value: true, label: "On" }] : f.options;
      const head = ControlPanel.#el("div", { class: "field-head" }, ControlPanel.#el("p", { class: "label", id: `${id}-label`, text: f.label }));
      if (ControlPanel.APPLY_TEXT[f.apply]) head.append(ControlPanel.#el("span", { class: "apply", text: ControlPanel.APPLY_TEXT[f.apply] }));
      const seg = ControlPanel.#el("div", { class: "seg seg-block", role: "group", "aria-labelledby": `${id}-label`, "aria-describedby": f.help ? `${id}-help` : null });
      const buttons = options.map((o) => {
         const short = ControlPanel.#short(o.label);
         const b = ControlPanel.#el("button", { type: "button", "aria-pressed": "false", "data-value": String(o.value), title: short !== o.label ? o.label : null }, short);
         if (/\(Milestone 1\)/.test(o.label)) b.append(" ", ...ControlPanel.#pdfBadge());
         b.addEventListener("click", () => this.#run(() => this.engine.setConfig(f.key, o.value)));
         return b;
      });
      seg.append(...buttons);
      const wrap = ControlPanel.#el("div", { class: "field", title: f.help || null }, head, seg);
      if (f.help) wrap.append(ControlPanel.#el("p", { class: "sr-only", id: `${id}-help`, text: f.help }));
      this.#register({ f, kind: "seg", buttons });
      return wrap;
   }

   /** A display toggle as a chip with a check box. */
   #buildChip(f) {
      const b = ControlPanel.#el("button", { type: "button", class: "chip", "aria-pressed": "false", title: f.help || null }, ControlPanel.#el("span", { class: "chip-check", "aria-hidden": "true" }), f.label);
      b.addEventListener("click", () => this.#run(() => this.engine.setConfig(f.key, b.getAttribute("aria-pressed") !== "true")));
      this.#register({ f, kind: "chip", input: b });
      return b;
   }

   #register(ctrl) {
      if (!this.#fields.has(ctrl.f.key)) this.#fields.set(ctrl.f.key, []);
      this.#fields.get(ctrl.f.key).push(ctrl);
   }

   #showReadout(ctrl, value) {
      const text = ControlPanel.#fmtValue(ctrl.f, value);
      ControlPanel.#text(ctrl.out, text);
      ControlPanel.#attr(ctrl.input, "aria-valuetext", text);
   }

   /** Re-read every bound control from engine.config (skips the control being edited). */
   #renderValues() {
      const cfg = this.engine.config;
      if (!cfg) return;
      for (const [key, ctrls] of this.#fields) {
         const v = Config.get(cfg, key);
         if (v === undefined) continue;
         for (const c of ctrls) {
            if (c.kind === "seg") {
               for (const b of c.buttons) ControlPanel.#attr(b, "aria-pressed", String(b.dataset.value === String(v)));
               continue;
            }
            if (c.kind === "chip") {
               ControlPanel.#attr(c.input, "aria-pressed", String(!!v));
               continue;
            }
            if (c.f.type === "toggle") {
               if (c.input.checked !== !!v) c.input.checked = !!v;
               continue;
            }
            if (document.activeElement === c.input) continue;
            const s = String(v);
            if (c.input.value !== s) c.input.value = s;
            if (c.out) this.#showReadout(c, Number(v));
            if (c.error) ControlPanel.#markInvalid(c.input, c.error, true);
         }
      }
   }

   // ---------------------------------------------------------------- DOM helpers

   /** Keyed reconciliation: reuse nodes by key, create missing ones, drop stale ones, keep order. */
   #sync(container, items, keyOf, create, patch) {
      const old = this.#lists.get(container) || new Map();
      const next = new Map();
      items.forEach((item, i) => {
         const key = keyOf(item, i);
         if (next.has(key)) return; // duplicate key: keep the first
         const node = old.get(key) || create(item, i);
         patch(node, item, i);
         next.set(key, node);
         if (container.children[next.size - 1] !== node) container.insertBefore(node, container.children[next.size - 1] || null);
      });
      for (const [key, node] of old) if (!next.has(key)) node.remove();
      this.#lists.set(container, next);
   }

   static #el(tag, attrs = {}, ...children) {
      const node = document.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) {
         if (v == null || v === false) continue;
         if (k === "class") node.className = v;
         else if (k === "text") node.textContent = v;
         else node.setAttribute(k, v === true ? "" : String(v));
      }
      node.append(...children);
      return node;
   }

   static #svg(name) {
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ControlPanel.ICONS[name] || ""}</svg>`;
   }

   static #icon(name, cls = "") {
      const span = ControlPanel.#el("span", { class: cls || null, "data-icon": name });
      span.innerHTML = ControlPanel.#svg(name);
      return span;
   }

   static #text(node, value) {
      const s = String(value ?? "");
      if (node.textContent !== s) node.textContent = s;
   }

   static #attr(node, name, value) {
      if (value == null) {
         if (node.hasAttribute(name)) node.removeAttribute(name);
      } else if (node.getAttribute(name) !== value) {
         node.setAttribute(name, value);
      }
   }

   /** Layers-field error state. The message is emptied when valid because aria-describedby reads hidden text too. */
   static #markInvalid(input, error, ok) {
      ControlPanel.#attr(input, "aria-invalid", ok ? null : "true");
      ControlPanel.#hide(error, ok);
      ControlPanel.#text(error, ok ? "" : "Use 1–6 numbers from 1 to 256, separated by commas, e.g. 32,24.");
   }

   static #hide(node, hidden) {
      if (node.hidden !== hidden) node.hidden = hidden;
   }

   static #cap(s) {
      s = String(s);
      return s ? s[0].toUpperCase() + s.slice(1) : s;
   }

   /** "Reach a destination (extension)" -> "Reach a destination"; the full label goes in the title. */
   static #short(label) {
      return String(label).replace(/\s*\([^)]*\)\s*$/, "") || String(label);
   }

   static #load(key) {
      try {
         return localStorage.getItem(key);
      } catch {
         return null;
      }
   }

   static #save(key, value) {
      try {
         localStorage.setItem(key, value);
      } catch {}
   }

   static #fmtStat(v) {
      if (v == null || v === "" || /^–\s/.test(v)) return "–"; // "– m": no value yet, so no unit either
      if (typeof v !== "number") return String(v);
      if (!Number.isFinite(v)) return "–";
      return v.toLocaleString("en-US", { maximumFractionDigits: Number.isInteger(v) ? 0 : Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 1 ? 1 : 3 });
   }

   static #fmtDistance(m) {
      if (!Number.isFinite(m)) return "–";
      return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 10000 ? 2 : 1)} km`;
   }

   static #fmtClock(sec) {
      const s = Math.max(0, Math.floor(Number(sec) || 0));
      const h = Math.floor(s / 3600);
      const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, "0");
      const ss = String(s % 60).padStart(2, "0");
      return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
   }

   /** Slider readout with the decimals its step implies, plus the unit. */
   static #fmtValue(f, v) {
      if (!Number.isFinite(v)) return "–";
      const decimals = Math.max(0, -Math.floor(Math.log10(f.step || 1) + 1e-9));
      const s = v.toLocaleString("en-US", { maximumFractionDigits: decimals });
      if (!f.unit) return s;
      return /^[°×%]/.test(f.unit) ? `${s}${f.unit}` : `${s} ${f.unit}`;
   }
}
