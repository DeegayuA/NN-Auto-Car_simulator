/**
 * neuroVisualizer.js — Live diagram of a NeuralNetwork, inputs left, actions
 * right. Synapse colour = sign, opacity/width = |w| relative to the layer's
 * strongest weight. Wide layers (> DENSE neurons) draw as dots and keep only
 * about KEEP of their strongest synapses so big networks stay readable.
 */
const NetworkView = {
   DENSE: 24,
   KEEP: 300,
   ALPHA: [0.06, 0.16, 0.34, 0.7],
   WIDTH: [0.5, 0.8, 1.2, 1.8],
   CLEAR_LINES: 120, // above this many synapses per layer, alpha fades so dense layers stay legible
   FONT: "500 10px Inter, system-ui, sans-serif",
   bins: new Uint32Array(64),

   /**
    * @param net {sizes, W, b, a} — W[l][j*sizes[l]+i] connects input i to output j
    * @param opts {inputLabels, outputLabels, highlight} — highlight = active output index, or an
    *   array of them (4-actuator networks can fire forward and left together)
    */
   draw(ctx, net, theme, { inputLabels = [], outputLabels = [], highlight = -1 } = {}) {
      const active = [].concat(highlight).filter((i) => i >= 0);
      const canvas = ctx.canvas;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (w === 0 || h === 0) return;
      const dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.round(w * dpr)) canvas.width = Math.round(w * dpr);
      if (canvas.height !== Math.round(h * dpr)) canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      if (!net) return;

      ctx.font = this.FONT;
      const labelW = (labels) => labels.reduce((m, s) => Math.max(m, ctx.measureText(s).width), 0);
      const left = 12 + labelW(inputLabels) + (inputLabels.length ? 8 : 0);
      const right = w - 12 - labelW(outputLabels) - (outputLabels.length ? 8 : 0);
      const layout = this.layout(net.sizes, left, right, 14, h - 24);

      for (let l = 0; l < net.W.length; l++) this.drawSynapses(ctx, net, l, layout, theme);
      for (let l = 0; l < net.sizes.length; l++) this.drawNodes(ctx, net, l, layout[l], theme, l === net.sizes.length - 1 ? active : []);

      this.drawLabels(ctx, layout[0], inputLabels, "right", theme, []);
      this.drawLabels(ctx, layout[layout.length - 1], outputLabels, "left", theme, active);

      ctx.fillStyle = theme.netMuted;
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      for (let l = 0; l < layout.length; l++) ctx.fillText(String(net.sizes[l]), layout[l].x, h - 6);
   },

   /** Column x and node y positions per layer. */
   layout(sizes, left, right, top, bottom) {
      return sizes.map((n, l) => {
         const x = sizes.length > 1 ? left + ((right - left) * l) / (sizes.length - 1) : (left + right) / 2;
         const step = n > 1 ? Math.min((bottom - top) / (n - 1), 22) : 0;
         const y0 = (top + bottom) / 2 - (step * (n - 1)) / 2;
         const r = n > this.DENSE ? 1.6 : Math.max(2.5, Math.min(6, step * 0.32 || 6));
         return { x, y0, step, r, n };
      });
   },

   drawSynapses(ctx, net, l, layout, theme) {
      const W = net.W[l];
      const nIn = net.sizes[l];
      const from = layout[l];
      const to = layout[l + 1];
      let maxAbs = 0;
      for (let k = 0; k < W.length; k++) maxAbs = Math.max(maxAbs, Math.abs(W[k]));
      if (maxAbs === 0) return;
      const dense = nIn > this.DENSE || net.sizes[l + 1] > this.DENSE;
      const min = dense ? this.threshold(W, maxAbs) : 0;

      const paths = [[], []].map(() => this.ALPHA.map(() => new Path2D()));
      let drawn = 0;
      for (let k = 0; k < W.length; k++) {
         const a = Math.abs(W[k]);
         if (a < min) continue;
         drawn++;
         const bucket = Math.min(3, Math.floor((a / maxAbs) * 4));
         const i = k % nIn;
         const j = (k - i) / nIn;
         const path = paths[W[k] >= 0 ? 0 : 1][bucket];
         path.moveTo(from.x, from.y0 + i * from.step);
         path.lineTo(to.x, to.y0 + j * to.step);
      }
      const fade = Math.min(1, Math.sqrt(this.CLEAR_LINES / Math.max(1, drawn)));
      ctx.lineCap = "round";
      for (let s = 0; s < 2; s++) {
         ctx.strokeStyle = s === 0 ? theme.netPos : theme.netNeg;
         for (let b = 0; b < this.ALPHA.length; b++) {
            ctx.globalAlpha = this.ALPHA[b] * fade;
            ctx.lineWidth = this.WIDTH[b];
            ctx.stroke(paths[s][b]);
         }
      }
      ctx.globalAlpha = 1;
   },

   /** |w| cut-off that keeps roughly KEEP of the strongest weights (64-bin histogram, O(n)). */
   threshold(W, maxAbs) {
      if (W.length <= this.KEEP) return 0;
      const bins = this.bins.fill(0);
      for (let k = 0; k < W.length; k++) bins[Math.min(63, Math.floor((Math.abs(W[k]) / maxAbs) * 64))]++;
      let count = 0;
      for (let i = 63; i >= 0; i--) {
         count += bins[i];
         if (count >= this.KEEP) return (i / 64) * maxAbs;
      }
      return 0;
   },

   drawNodes(ctx, net, l, col, theme, active) {
      const act = net.a && net.a[l];
      let norm = 1;
      if (act) for (let i = 0; i < act.length; i++) norm = Math.max(norm, Math.abs(act[i]));
      const dots = col.n > this.DENSE;

      for (let i = 0; i < col.n; i++) {
         const y = col.y0 + i * col.step;
         const v = act ? act[i] / norm : 0;
         ctx.beginPath();
         ctx.arc(col.x, y, col.r, 0, Math.PI * 2);
         if (!dots) {
            ctx.fillStyle = theme.netNode;
            ctx.fill();
         }
         ctx.globalAlpha = dots ? 0.2 + 0.8 * Math.abs(v) : Math.abs(v);
         ctx.fillStyle = v >= 0 ? theme.netPos : theme.netNeg;
         ctx.fill();
         ctx.globalAlpha = 1;
         if (!dots) {
            ctx.lineWidth = 1;
            ctx.strokeStyle = theme.netNodeEdge;
            ctx.stroke();
         }
         if (active.includes(i)) {
            ctx.beginPath();
            ctx.arc(col.x, y, col.r + 3, 0, Math.PI * 2);
            ctx.lineWidth = 2;
            ctx.strokeStyle = theme.netPos;
            ctx.stroke();
         }
      }
   },

   drawLabels(ctx, col, labels, align, theme, active) {
      if (!labels.length) return;
      const every = Math.max(1, Math.ceil(10 / (col.step || 10))); // skip labels that would overlap
      const x = align === "right" ? col.x - col.r - 6 : col.x + col.r + (active.length ? 8 : 6);
      ctx.textAlign = align;
      ctx.textBaseline = "middle";
      for (let i = 0; i < Math.min(labels.length, col.n); i += every) {
         const on = active.includes(i);
         ctx.font = on ? "700 10px Inter, system-ui, sans-serif" : this.FONT;
         ctx.fillStyle = on ? theme.netText : theme.netMuted;
         ctx.fillText(labels[i], x, col.y0 + i * col.step);
      }
      ctx.font = this.FONT;
   },
};
