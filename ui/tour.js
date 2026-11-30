/**
 * tour.js — The guided tour: a short walk past the parts of the screen that
 * matter, with a spotlight on each part and a card that says what it is for.
 *
 * It starts by itself on the first visit (remembered in localStorage) and again
 * from Help → Take the guided tour. A URL with #no-tour skips the automatic
 * start (the demo-video recorder uses it). Esc or Skip ends it; the arrow keys
 * and Enter move through it.
 */
class GuidedTour {
   static KEY = "nnac.ui.tour";
   static STEPS = [
      { title: "Welcome to the driving lab", text: "Cars here learn to drive real Sri Lankan roads. You can watch them learn, compare them with hand-written drivers and change how they learn. The tour takes about a minute." },
      { target: ".side-nav", title: "Four sections", text: "Drive runs the cars. Map picks places and routes. Brain shows the network inside a car. Compare puts drivers side by side." },
      { target: "#mode-groups", section: "drive", title: "Start here: who drives", text: "Neuroevolution learns by itself, a generation at a time. FSM and PID are hand-written rules that use the same five sensors." },
      { target: ".playback", title: "Control the run", text: "Pause, step one frame, or speed up to 16× while the cars learn. Follow keeps the camera on the car in the lead." },
      { target: "#kpis", block: true, section: "drive", title: "See how it's going", text: "Live numbers update as the cars drive. The learning curve below them fills in after every generation." },
      { target: "#map-canvas", title: "Move around the map", text: "Drag to look around and scroll to zoom. Click a car to follow it. Press and hold anywhere to set a start or a destination." },
      { target: "#tab-compare", title: "Compare drivers", text: "Once you've tried a few drivers, Compare lists their results next to each other." },
      { target: "#help-open", title: "Help is always here", text: "Keyboard shortcuts, and this tour, are one click away." },
   ];

   /** True on the first visit, unless the URL asks for no tour. */
   static firstVisit() {
      if (/no-tour/.test(location.hash)) return false;
      try {
         return localStorage.getItem(GuidedTour.KEY) !== "done";
      } catch {
         return false;
      }
   }

   /** @param onStep {(step: object) => void} called before a step shows, e.g. to open its section */
   constructor({ onStep = () => {} } = {}) {
      this.onStep = onStep;
      this.i = -1;
      this.root = null;
      this.returnFocus = null;
      this.onKey = (e) => this.#key(e);
      this.onResize = () => this.#place();
   }

   get running() {
      return !!this.root;
   }

   start(at = 0) {
      if (this.running) return;
      this.returnFocus = document.activeElement;
      this.root = GuidedTour.#el("div", { class: "tour", role: "dialog", "aria-modal": "true", "aria-labelledby": "tour-title", "aria-describedby": "tour-text" });
      this.spot = GuidedTour.#el("div", { class: "tour-spot", "aria-hidden": "true" });
      this.card = GuidedTour.#el("div", { class: "tour-card" });
      this.titleEl = GuidedTour.#el("h2", { class: "tour-title", id: "tour-title" });
      this.textEl = GuidedTour.#el("p", { class: "tour-text", id: "tour-text" });
      this.dots = GuidedTour.#el("div", { class: "tour-dots", "aria-hidden": "true" });
      this.count = GuidedTour.#el("span", { class: "tour-count" });
      this.back = GuidedTour.#el("button", { type: "button", class: "btn btn-sm" }, "Back");
      this.next = GuidedTour.#el("button", { type: "button", class: "btn btn-sm btn-primary" }, "Next");
      const skip = GuidedTour.#el("button", { type: "button", class: "tour-skip" }, "Skip tour");
      for (let k = 0; k < GuidedTour.STEPS.length; k++) this.dots.append(GuidedTour.#el("span", { class: "tour-dot" }));
      this.back.addEventListener("click", () => this.go(this.i - 1));
      this.next.addEventListener("click", () => (this.i === GuidedTour.STEPS.length - 1 ? this.end() : this.go(this.i + 1)));
      skip.addEventListener("click", () => this.end());
      this.card.append(
         GuidedTour.#el("div", { class: "tour-head" }, this.count, skip),
         this.titleEl,
         this.textEl,
         GuidedTour.#el("div", { class: "tour-foot" }, this.dots, GuidedTour.#el("div", { class: "tour-buttons" }, this.back, this.next))
      );
      this.root.append(this.spot, this.card);
      document.body.append(this.root);
      document.addEventListener("keydown", this.onKey, true);
      window.addEventListener("resize", this.onResize);
      this.go(at);
   }

   go(i) {
      if (i < 0 || i >= GuidedTour.STEPS.length) return;
      const step = GuidedTour.STEPS[i];
      this.i = i;
      this.onStep(step);
      this.titleEl.textContent = step.title;
      this.textEl.textContent = step.text;
      this.count.textContent = `${i + 1} of ${GuidedTour.STEPS.length}`;
      this.back.hidden = i === 0;
      this.next.textContent = i === GuidedTour.STEPS.length - 1 ? "Done" : i === 0 ? "Show me" : "Next";
      [...this.dots.children].forEach((d, k) => d.classList.toggle("on", k === i));
      // Let a section that just opened lay out before measuring its parts.
      requestAnimationFrame(() => requestAnimationFrame(() => {
         this.#place();
         this.card.classList.remove("tour-in");
         void this.card.offsetWidth; // restart the entrance animation
         this.card.classList.add("tour-in");
         this.next.focus({ preventScroll: true });
      }));
   }

   end() {
      if (!this.running) return;
      try {
         localStorage.setItem(GuidedTour.KEY, "done");
      } catch {
         /* private mode: the tour simply runs again next time */
      }
      document.removeEventListener("keydown", this.onKey, true);
      window.removeEventListener("resize", this.onResize);
      this.root.remove();
      this.root = null;
      if (this.returnFocus && this.returnFocus.focus) this.returnFocus.focus({ preventScroll: true });
   }

   /** The element a step points at, if it is on screen. */
   #target(step) {
      if (!step.target) return null;
      let node = document.querySelector(step.target);
      if (node && step.block) node = node.closest(".block") || node;
      if (!node) return null;
      const r = node.getBoundingClientRect();
      return r.width > 0 && r.height > 0 ? r : null;
   }

   /** Spotlight the target and put the card beside it, or centre the card when there is none. */
   #place() {
      if (!this.running) return;
      const r = this.#target(GuidedTour.STEPS[this.i]);
      const vw = window.innerWidth, vh = window.innerHeight, pad = 8, gap = 14;
      const card = this.card.getBoundingClientRect();
      if (!r) {
         Object.assign(this.spot.style, { left: `${vw / 2}px`, top: `${vh / 2}px`, width: "0px", height: "0px" });
         this.spot.classList.add("tour-spot-none");
         Object.assign(this.card.style, { left: `${Math.max(12, (vw - card.width) / 2)}px`, top: `${Math.max(12, (vh - card.height) / 2)}px` });
         return;
      }
      this.spot.classList.remove("tour-spot-none");
      const s = { left: Math.max(4, r.left - pad), top: Math.max(4, r.top - pad), right: Math.min(vw - 4, r.right + pad), bottom: Math.min(vh - 4, r.bottom + pad) };
      Object.assign(this.spot.style, { left: `${s.left}px`, top: `${s.top}px`, width: `${s.right - s.left}px`, height: `${s.bottom - s.top}px` });
      // Right of the target, else below, else above, else over it at the bottom.
      let left, top;
      if (vw - s.right >= card.width + gap + 12) {
         left = s.right + gap;
         top = Math.min(Math.max(12, s.top), vh - card.height - 12);
      } else if (vh - s.bottom >= card.height + gap + 12) {
         top = s.bottom + gap;
         left = Math.min(Math.max(12, s.left), vw - card.width - 12);
      } else if (s.top >= card.height + gap + 12) {
         top = s.top - gap - card.height;
         left = Math.min(Math.max(12, s.left), vw - card.width - 12);
      } else {
         top = vh - card.height - 16;
         left = Math.max(12, (vw - card.width) / 2);
      }
      Object.assign(this.card.style, { left: `${left}px`, top: `${top}px` });
   }

   #key(e) {
      if (e.key === "Escape") this.end();
      else if (e.key === "ArrowRight" || (e.key === "Enter" && !(e.target instanceof HTMLButtonElement))) this.i === GuidedTour.STEPS.length - 1 ? this.end() : this.go(this.i + 1);
      else if (e.key === "ArrowLeft") this.go(this.i - 1);
      else if (e.key === "Tab") {
         // Keep focus inside the card.
         const items = [...this.card.querySelectorAll("button:not([hidden])")];
         const at = items.indexOf(document.activeElement);
         (items[(at + (e.shiftKey ? items.length - 1 : 1)) % items.length] || items[0]).focus();
      } else return;
      e.preventDefault();
      e.stopPropagation();
   }

   static #el(tag, attrs = {}, ...children) {
      const node = document.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
      node.append(...children);
      return node;
   }
}
