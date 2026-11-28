/**
 * radarDisplay.js — Overview minimap. Roads are prerendered once per world
 * (and theme) into an offscreen canvas; each frame only blits it and draws
 * the viewport, agents and pins on top: the start, the numbered stops and
 * the destination of the route.
 */
class Minimap {
   static PAD = 8; // CSS px around the fitted road network

   #base = document.createElement("canvas");
   #fit = null; // {scale, ox, oy} world -> CSS px
   #navFns = [];
   #dragging = false;

   constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");
      this.world = null;
      this.theme = null;
      this.dpr = 1;

      canvas.addEventListener("pointerdown", (e) => {
         if (e.pointerType === "mouse" && e.button !== 0) return;
         canvas.setPointerCapture(e.pointerId);
         this.#dragging = true;
         this.#navigate(e);
      });
      canvas.addEventListener("pointermove", (e) => this.#dragging && this.#navigate(e));
      canvas.addEventListener("pointerup", () => (this.#dragging = false));
      canvas.addEventListener("pointercancel", () => (this.#dragging = false));
   }

   /** Prerender `world.roadSegments` fitted to the canvas (redone on resize or theme change). */
   setWorld(world, theme) {
      this.world = world;
      this.theme = theme;
      this.#prerender();
   }

   /** fn(worldPoint) when the user clicks or drags on the minimap. */
   onNavigate(fn) {
      this.#navFns.push(fn);
   }

   /** @param opts {{agents?: object[], lead?: object, start?: object, stops?: object[], goal?: object, viewRect?: object, theme?: object}} points in world px */
   draw({ agents = [], lead = null, start = null, stops = [], goal = null, viewRect = null, theme = this.theme } = {}) {
      if (!this.world) return;
      if (theme !== this.theme || this.#sizeChanged()) {
         this.theme = theme;
         this.#prerender();
      }
      if (!this.#fit) return;

      const { ctx, dpr } = this;
      const { scale, ox, oy } = this.#fit;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(this.#base, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      ctx.fillStyle = theme.agentAlive;
      ctx.beginPath();
      for (const a of agents) if (a.alive) ctx.rect(ox + a.x * scale - 1, oy + a.y * scale - 1, 2, 2);
      ctx.fill();

      if (viewRect) {
         ctx.strokeStyle = theme.viewport;
         ctx.lineWidth = 1.5;
         ctx.strokeRect(ox + viewRect.minX * scale, oy + viewRect.minY * scale, (viewRect.maxX - viewRect.minX) * scale, (viewRect.maxY - viewRect.minY) * scale);
      }

      stops.forEach((s, i) => this.#pin(s, theme.route, 5.5, String(i + 1)));
      this.#pin(start, theme.start, 3.5);
      this.#pin(goal, theme.goal, 3.5);
      this.#pin(lead, theme.lead, 3);
   }

   /** A dot, with a label (a stop's number) in the background colour, like its ring. */
   #pin(p, color, r, label) {
      if (!p) return;
      const { ctx } = this;
      const { scale, ox, oy } = this.#fit;
      const x = ox + p.x * scale, y = oy + p.y * scale;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = this.theme.minimapBg;
      ctx.stroke();
      if (!label) return;
      ctx.fillStyle = this.theme.minimapBg;
      ctx.font = "700 8px Inter, system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, x, y + 0.5);
   }

   #sizeChanged() {
      const dpr = window.devicePixelRatio || 1;
      return this.canvas.width !== Math.round(this.canvas.clientWidth * dpr) || this.canvas.height !== Math.round(this.canvas.clientHeight * dpr);
   }

   #prerender() {
      const { canvas, world, theme } = this;
      this.dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      canvas.width = this.#base.width = Math.round(w * this.dpr);
      canvas.height = this.#base.height = Math.round(h * this.dpr);
      this.#fit = null;
      if (!world || !theme || w === 0 || h === 0) return;

      const b = world.bounds;
      const pad = Minimap.PAD;
      const scale = Math.min((w - pad * 2) / Math.max(1, b.maxX - b.minX), (h - pad * 2) / Math.max(1, b.maxY - b.minY));
      const ox = (w - (b.maxX - b.minX) * scale) / 2 - b.minX * scale;
      const oy = (h - (b.maxY - b.minY) * scale) / 2 - b.minY * scale;
      this.#fit = { scale, ox, oy };

      const ctx = this.#base.getContext("2d");
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.fillStyle = theme.minimapBg;
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = theme.minimapRoad;
      ctx.lineWidth = 1;
      ctx.lineCap = "round";
      ctx.beginPath();
      for (const s of world.roadSegments) {
         ctx.moveTo(ox + s.p1.x * scale, oy + s.p1.y * scale);
         ctx.lineTo(ox + s.p2.x * scale, oy + s.p2.y * scale);
      }
      ctx.stroke();
   }

   #navigate(e) {
      if (!this.#fit) return;
      const rect = this.canvas.getBoundingClientRect();
      const { scale, ox, oy } = this.#fit;
      const p = { x: (e.clientX - rect.left - ox) / scale, y: (e.clientY - rect.top - oy) / scale };
      for (const fn of this.#navFns) fn(p);
   }
}
