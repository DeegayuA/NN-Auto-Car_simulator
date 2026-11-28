/**
 * charts.js — Small HiDPI line chart for learning curves. Nice y ticks, a
 * legend with each line's latest value, min/max downsampling to the plot
 * width, and designed empty / single-point states. Hover (or focus + ←/→)
 * shows a crosshair and every line's value at that point in the legend.
 */
class LineChart {
   static FONT = "500 11px Inter, system-ui, sans-serif";
   static FONT_BOLD = "600 11px Inter, system-ui, sans-serif";

   #last = null; // {series, theme} of the latest draw, for hover redraws
   #plot = null; // {x0, x1, n} of the latest draw
   #hover = -1; // hovered point index, -1 = none

   constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");
      canvas.addEventListener("pointermove", (e) => {
         if (!this.#plot || this.#plot.n < 2) return;
         const { x0, x1, n } = this.#plot;
         const x = e.clientX - canvas.getBoundingClientRect().left;
         this.#setHover(Math.round(((x - x0) / Math.max(1, x1 - x0)) * (n - 1)));
      });
      canvas.addEventListener("pointerleave", () => this.#setHover(-1));
      canvas.addEventListener("blur", () => this.#setHover(-1));
      canvas.addEventListener("keydown", (e) => {
         const n = this.#plot ? this.#plot.n : 0;
         if (n < 2 || (e.key === "Escape" && this.#hover < 0)) return;
         const at = this.#hover < 0 ? n : this.#hover; // first ← lands on the latest point
         const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: n - 1, Escape: -1 }[e.key];
         if (to === undefined) return;
         e.preventDefault();
         e.stopPropagation();
         this.#setHover(to);
      });
   }

   #setHover(k) {
      const n = this.#plot ? this.#plot.n : 0;
      const next = k < 0 || n < 2 ? -1 : Math.min(n - 1, Math.max(0, k));
      if (next === this.#hover) return;
      this.#hover = next;
      if (this.#last) this.draw(this.#last.series, this.#last.theme);
   }

   /** series: {title, lines:[{label, values:number[]}]}; theme: palette from getTheme(). */
   draw(series, theme) {
      this.#last = { series, theme };
      const { canvas, ctx } = this;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (w === 0 || h === 0) return;
      const dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.round(w * dpr)) canvas.width = Math.round(w * dpr);
      if (canvas.height !== Math.round(h * dpr)) canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const lines = (series && series.lines) || [];
      let lo = Infinity;
      let hi = -Infinity;
      let n = 0;
      for (const line of lines) {
         n = Math.max(n, line.values.length);
         for (const v of line.values) {
            if (!Number.isFinite(v)) continue;
            if (v < lo) lo = v;
            if (v > hi) hi = v;
         }
      }

      if (this.#hover >= n) this.#hover = -1;
      const at = this.#hover;
      const top = this.#legend(lines, w, theme, at) + 8;
      const bottom = h - 18;
      ctx.font = LineChart.FONT;

      if (!Number.isFinite(lo)) {
         this.#plot = null;
         ctx.strokeStyle = theme.chartGrid;
         ctx.lineWidth = 1;
         ctx.beginPath();
         ctx.moveTo(0, bottom + 0.5);
         ctx.lineTo(w, bottom + 0.5);
         ctx.stroke();
         ctx.fillStyle = theme.chartText;
         ctx.textAlign = "center";
         ctx.textBaseline = "middle";
         ctx.fillText("Waiting for data", w / 2, (top + bottom) / 2);
         return;
      }

      // Flat, or flat up to float noise (0.1 vs 0.1 + 2e-17): pad so the axis has real ticks.
      if (hi - lo <= Math.max(Math.abs(lo), Math.abs(hi)) * 1e-9) {
         const d = Math.abs(lo) * 0.1 || 1;
         lo -= d;
         hi += d;
      }
      const ticks = LineChart.ticks(lo, hi, 4);
      const labels = ticks.values.map((v) => LineChart.format(v, ticks.step));
      const x0 = Math.ceil(labels.reduce((m, s) => Math.max(m, ctx.measureText(s).width), 0)) + 8;
      const x1 = w - 4;
      const Y = (v) => bottom - ((v - ticks.min) / (ticks.max - ticks.min)) * (bottom - top);
      const X = (k) => (n > 1 ? x0 + ((x1 - x0) * k) / (n - 1) : (x0 + x1) / 2);
      this.#plot = { x0, x1, n };

      ctx.lineWidth = 1;
      ctx.strokeStyle = theme.chartGrid;
      ctx.fillStyle = theme.chartText;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.beginPath();
      ticks.values.forEach((v, i) => {
         const y = Math.round(Y(v)) + 0.5;
         ctx.moveTo(x0, y);
         ctx.lineTo(x1, y);
         ctx.fillText(labels[i], x0 - 6, y);
      });
      ctx.stroke();

      ctx.textBaseline = "alphabetic";
      ctx.textAlign = "left";
      ctx.fillText("1", x0, h - 4);
      if (n > 1) {
         ctx.textAlign = "right";
         ctx.fillText(String(n), x1, h - 4);
      }

      ctx.lineWidth = 1.75;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      lines.forEach((line, i) => {
         const color = theme.series[i % theme.series.length];
         ctx.strokeStyle = color;
         ctx.fillStyle = color;
         this.#trace(line.values, X, Y, Math.max(1, Math.floor(x1 - x0)));
      });

      if (at < 0) return;
      // Crosshair: hairline at the hovered point, a ringed dot per line, and the point number on the axis.
      const x = Math.round(X(at)) + 0.5;
      ctx.strokeStyle = theme.chartText;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x, bottom);
      ctx.stroke();
      lines.forEach((line, i) => {
         const v = line.values[at];
         if (!Number.isFinite(v)) return;
         ctx.beginPath();
         ctx.arc(x, Y(v), 4, 0, Math.PI * 2);
         ctx.fillStyle = theme.series[i % theme.series.length];
         ctx.fill();
         ctx.lineWidth = 2;
         ctx.strokeStyle = theme.netNode;
         ctx.stroke();
      });
      const label = String(at + 1);
      const lw = ctx.measureText(label).width + 8;
      const lx = Math.min(x1 - lw / 2, Math.max(x0 + lw / 2, x));
      ctx.fillStyle = theme.netNode;
      ctx.fillRect(lx - lw / 2, h - 16, lw, 14);
      ctx.fillStyle = theme.netText;
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      ctx.font = LineChart.FONT_BOLD;
      ctx.fillText(label, lx, h - 4);
   }

   /** Draw one line; more points than pixel columns collapse to per-column min/max. */
   #trace(values, X, Y, cols) {
      const { ctx } = this;
      const len = values.length;
      if (len === 1) {
         if (!Number.isFinite(values[0])) return;
         ctx.beginPath();
         ctx.arc(X(0), Y(values[0]), 3, 0, Math.PI * 2);
         ctx.fill();
         return;
      }
      ctx.beginPath();
      if (len <= cols) {
         let pen = false;
         for (let k = 0; k < len; k++) {
            const v = values[k];
            if (!Number.isFinite(v)) {
               pen = false;
               continue;
            }
            pen ? ctx.lineTo(X(k), Y(v)) : ctx.moveTo(X(k), Y(v));
            pen = true;
         }
      } else {
         for (let c = 0; c < cols; c++) {
            const a = Math.floor((c * len) / cols);
            const b = Math.max(a + 1, Math.floor(((c + 1) * len) / cols));
            let mn = Infinity;
            let mx = -Infinity;
            for (let k = a; k < b; k++) {
               const v = values[k];
               if (Number.isFinite(v)) {
                  if (v < mn) mn = v;
                  if (v > mx) mx = v;
               }
            }
            if (mn === Infinity) continue;
            const x = X((a + b - 1) / 2);
            c === 0 ? ctx.moveTo(x, Y(mn)) : ctx.lineTo(x, Y(mn));
            if (mx !== mn) ctx.lineTo(x, Y(mx));
         }
      }
      ctx.stroke();
   }

   /** Legend rows ("— label value"), wrapping to the width; values at point `at`, else the latest. Returns the height used. */
   #legend(lines, w, theme, at = -1) {
      const { ctx } = this;
      const rowH = 16;
      let x = 0;
      let y = 8;
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      lines.forEach((line, i) => {
         const v = at >= 0 ? line.values[at] : LineChart.#lastFinite(line.values);
         const value = v == null || !Number.isFinite(v) ? "–" : LineChart.format(v);
         ctx.font = LineChart.FONT;
         const lw = ctx.measureText(line.label).width;
         ctx.font = LineChart.FONT_BOLD;
         const vw = ctx.measureText(value).width;
         const itemW = 14 + lw + 6 + vw;
         if (x > 0 && x + itemW > w) {
            x = 0;
            y += rowH;
         }
         ctx.fillStyle = theme.series[i % theme.series.length];
         ctx.fillRect(x, y - 1, 10, 3);
         ctx.font = LineChart.FONT;
         ctx.fillStyle = theme.chartText;
         ctx.fillText(line.label, x + 14, y);
         ctx.font = LineChart.FONT_BOLD;
         ctx.fillStyle = theme.netText;
         ctx.fillText(value, x + 14 + lw + 6, y);
         x += itemW + 16;
      });
      return lines.length ? y + rowH / 2 : 0;
   }

   static #lastFinite(values) {
      for (let k = values.length - 1; k >= 0; k--) if (Number.isFinite(values[k])) return values[k];
      return null;
   }

   /** "Nice" 1-2-5 tick step giving about `count` ticks that cover [lo, hi]. */
   static ticks(lo, hi, count) {
      const raw = (hi - lo) / (count - 1);
      const e = Math.floor(Math.log10(raw));
      const f = raw / 10 ** e;
      const step = (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * 10 ** e;
      const first = Math.floor(lo / step);
      const last = Math.ceil(hi / step);
      const values = [];
      for (let k = 0; k <= last - first; k++) values.push((first + k) * step); // count from 0: cannot stall on float spacing
      return { min: first * step, max: last * step, step, values };
   }

   /** Compact number: 12.3k, 1.2M, 1.2e-4; decimals follow the tick step when given, else trailing zeros go (96, not 96.0). */
   static format(v, step = 0) {
      if (v === 0) return "0";
      const a = Math.abs(v);
      if (a >= 1e6) return `${+(v / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M`;
      if (a >= 1e4) return `${+(v / 1e3).toFixed(a >= 1e5 ? 0 : 1)}k`;
      if (!step && a < 1e-3) return v.toExponential(1);
      if (step) return v.toFixed(Math.min(6, Math.max(0, -Math.floor(Math.log10(step)))));
      return String(+v.toFixed(a >= 100 ? 0 : a >= 10 ? 1 : a >= 1 ? 2 : 3));
   }
}
