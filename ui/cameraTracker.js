/**
 * cameraTracker.js — Map camera: world centre (x, y) + zoom (screen px per
 * world px), HiDPI canvas, drag-to-pan, wheel/pinch zoom about the pointer,
 * click, and a context gesture: right-click, or press-and-hold without moving
 * (500 ms with a mouse, 600 ms on touch). Screen coordinates are CSS pixels
 * relative to the canvas.
 */
class Camera {
   static MIN_ZOOM = 2e-6; // the whole world at 10 px/m, until fitWorld() knows the map's scale
   static MAX_ZOOM = 4;
   static WHEEL_RATE = 0.004; // zoom e-fold per px of wheel delta (a 100 px notch ≈ ×1.5)
   static DRAG_THRESHOLD = 4; // px of movement before a press counts as a drag
   static TOUCH_SLOP = 10; // a finger held still still wobbles a little
   static HOLD_MS = { mouse: 500, touch: 600, pen: 600 };

   #pointers = new Map(); // pointerId -> {x, y}
   #pressStart = null; // {x, y} of the primary press, for click detection
   #dragged = false;
   #slop = Camera.DRAG_THRESHOLD;
   #pressTimer = 0; // non-zero while a press-and-hold is counting down
   #holdAt = -Infinity; // time of the last press-and-hold menu (touch then also fires a native contextmenu)
   #clickFns = [];
   #followFns = [];
   #contextFns = [];
   #holdFns = [];

   constructor(canvas) {
      this.canvas = canvas;
      this.x = 0;
      this.y = 0;
      this.zoom = 0.6;
      this.minZoom = Camera.MIN_ZOOM;
      this.follow = true;
      this.dpr = 1;
      this.width = 0; // CSS px
      this.height = 0;

      canvas.addEventListener("pointerdown", (e) => this.#onDown(e));
      canvas.addEventListener("pointermove", (e) => this.#onMove(e));
      canvas.addEventListener("pointerup", (e) => this.#onUp(e));
      canvas.addEventListener("pointercancel", (e) => this.#onCancel(e));
      canvas.addEventListener("wheel", (e) => this.#onWheel(e), { passive: false });
      canvas.addEventListener("contextmenu", (e) => {
         e.preventDefault();
         if (performance.now() - this.#holdAt < 800) return; // the same gesture as the hold that just opened the menu
         this.#context(this.#local(e));
      });
      this.resize();
   }

   /** Match the backing store to the CSS size × devicePixelRatio. */
   resize() {
      const rect = this.canvas.getBoundingClientRect();
      this.dpr = window.devicePixelRatio || 1;
      this.width = rect.width;
      this.height = rect.height;
      const w = Math.round(rect.width * this.dpr);
      const h = Math.round(rect.height * this.dpr);
      if (this.canvas.width !== w) this.canvas.width = w;
      if (this.canvas.height !== h) this.canvas.height = h;
   }

   /** Set ctx so world coordinates draw in place (resets any prior transform). */
   apply(ctx) {
      const s = this.dpr * this.zoom;
      ctx.setTransform(s, 0, 0, s, this.dpr * (this.width / 2 - this.x * this.zoom), this.dpr * (this.height / 2 - this.y * this.zoom));
   }

   worldToScreen(p) {
      return {
         x: (p.x - this.x) * this.zoom + this.width / 2,
         y: (p.y - this.y) * this.zoom + this.height / 2,
      };
   }

   screenToWorld(p) {
      return {
         x: (p.x - this.width / 2) / this.zoom + this.x,
         y: (p.y - this.height / 2) / this.zoom + this.y,
      };
   }

   /** Visible world rectangle (for culling). */
   viewRect() {
      const hw = this.width / 2 / this.zoom;
      const hh = this.height / 2 / this.zoom;
      return { minX: this.x - hw, minY: this.y - hh, maxX: this.x + hw, maxY: this.y + hh, zoom: this.zoom };
   }

   /**
    * Zoom keeping the world point under `screenPoint` fixed. While following,
    * zoom is about the centre instead so the followed car stays put.
    */
   zoomAt(screenPoint, factor) {
      if (this.follow) return this.zoomBy(factor);
      const before = this.screenToWorld(screenPoint);
      this.zoomBy(factor);
      const after = this.screenToWorld(screenPoint);
      this.x += before.x - after.x;
      this.y += before.y - after.y;
   }

   zoomBy(factor) {
      this.zoom = Math.min(Camera.MAX_ZOOM, Math.max(this.minZoom, this.zoom * factor));
   }

   /** Let the view zoom out until the whole world, `span` world px square, fits it. */
   fitWorld(span) {
      this.minZoom = Math.min(this.width, this.height) / span;
      this.zoomBy(1);
   }

   /** Move the view by a screen-space delta (drag right = content moves right). */
   panBy(dxScreen, dyScreen) {
      this.x -= dxScreen / this.zoom;
      this.y -= dyScreen / this.zoom;
   }

   /** Ease towards `target` when following; call once per rendered frame. */
   followTo(target, smoothing = 0.15) {
      if (!this.follow || !target) return;
      this.x += (target.x - this.x) * smoothing;
      this.y += (target.y - this.y) * smoothing;
   }

   /** fn(worldPoint) on a press-and-release without dragging. */
   onClick(fn) {
      this.#clickFns.push(fn);
   }

   /** fn(follow) when the user's own gesture turns following off. */
   onFollowChange(fn) {
      this.#followFns.push(fn);
   }

   /** fn(worldPoint, screenPoint) on right-click, or press-and-hold. */
   onContextMenu(fn) {
      this.#contextFns.push(fn);
   }

   /** fn(screenPoint, ms) when a press-and-hold starts counting down; fn(null) when it ends or is cancelled. */
   onHold(fn) {
      this.#holdFns.push(fn);
   }

   #startHold(p, pointerType) {
      const ms = Camera.HOLD_MS[pointerType] || Camera.HOLD_MS.touch;
      this.#pressTimer = setTimeout(() => {
         this.#holdAt = performance.now();
         this.#context(p);
      }, ms);
      for (const fn of this.#holdFns) fn(p, ms);
   }

   #endHold() {
      if (!this.#pressTimer) return;
      clearTimeout(this.#pressTimer);
      this.#pressTimer = 0;
      for (const fn of this.#holdFns) fn(null);
   }

   /** One context gesture: ends any press in progress so it neither pans nor clicks afterwards. */
   #context(screen) {
      this.#endHold();
      this.#pointers.clear();
      this.#dragged = true;
      const world = this.screenToWorld(screen);
      for (const fn of this.#contextFns) fn(world, screen);
   }

   #setFollow(value) {
      if (this.follow === value) return;
      this.follow = value;
      for (const fn of this.#followFns) fn(value);
   }

   #local(e) {
      const rect = this.canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
   }

   #onDown(e) {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      this.canvas.setPointerCapture(e.pointerId);
      const p = this.#local(e);
      this.#pointers.set(e.pointerId, p);
      this.#endHold();
      if (this.#pointers.size === 1) {
         this.#pressStart = p;
         this.#dragged = false;
         this.#slop = e.pointerType === "mouse" ? Camera.DRAG_THRESHOLD : Camera.TOUCH_SLOP;
         this.#startHold(p, e.pointerType);
      } else {
         this.#dragged = true; // a pinch is never a click
      }
   }

   #onMove(e) {
      const prev = this.#pointers.get(e.pointerId);
      if (!prev) return;
      const p = this.#local(e);

      if (this.#pointers.size >= 2) {
         this.#endHold();
         const before = this.#pinchSpan();
         this.#pointers.set(e.pointerId, p);
         const after = this.#pinchSpan();
         this.#setFollow(false);
         this.panBy(after.mid.x - before.mid.x, after.mid.y - before.mid.y);
         if (before.dist > 0) this.zoomAt(after.mid, after.dist / before.dist);
         return;
      }

      this.#pointers.set(e.pointerId, p);
      if (!this.#dragged && Math.hypot(p.x - this.#pressStart.x, p.y - this.#pressStart.y) < this.#slop) return;
      if (!this.#dragged) {
         this.#endHold();
         this.#dragged = true;
         this.#setFollow(false);
         this.panBy(p.x - this.#pressStart.x, p.y - this.#pressStart.y);
         return;
      }
      this.panBy(p.x - prev.x, p.y - prev.y);
   }

   #onUp(e) {
      this.#endHold();
      if (!this.#pointers.has(e.pointerId)) return;
      const wasSingle = this.#pointers.size === 1;
      this.#pointers.delete(e.pointerId);
      if (wasSingle && !this.#dragged) {
         const world = this.screenToWorld(this.#local(e));
         for (const fn of this.#clickFns) fn(world);
      }
      if (this.#pointers.size === 1) {
         // Pinch ended with one finger still down: continue as a pan from here.
         this.#pressStart = this.#pointers.values().next().value;
      }
   }

   #onCancel(e) {
      this.#endHold();
      this.#pointers.delete(e.pointerId);
      this.#dragged = true;
   }

   #pinchSpan() {
      const [a, b] = this.#pointers.values();
      return { mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, dist: Math.hypot(a.x - b.x, a.y - b.y) };
   }

   #onWheel(e) {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.height : 1;
      const dy = Math.max(-200, Math.min(200, e.deltaY * unit));
      this.zoomAt(this.#local(e), Math.exp(-dy * Camera.WHEEL_RATE));
   }
}
