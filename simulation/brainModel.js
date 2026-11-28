/**
 * brainModel.js — Hand-written multilayer perceptron, Adam optimiser and losses.
 *
 * For L = sizes.length - 1 weight layers, l = 0 … L-1:
 *   W[l]   row-major sizes[l+1] × sizes[l]; W[l][j*sizes[l] + i] links input i to neuron j
 *   b[l]   biases of layer l+1
 *   z[l]   = W[l]·a[l] + b[l]      pre-activation of layer l+1
 *   a[l+1] = act(z[l])             a[0] = copy of the input, a[L] = output (linear)
 *   delta[l] = dLoss/dz[l]         backprop scratch
 * Every buffer is preallocated: forward/backward allocate nothing. Gradients
 * accumulate (+=) in gW/gb until zeroGrad(); Adam.step() consumes and clears them.
 * "step" (logistic > 0.5, i.e. z > 0) is the Milestone 1 GA unit: forward only.
 */
class NeuralNetwork {
   static ACTIVATIONS = ["step", "sigmoid", "tanh", "relu", "leaky_relu"];
   static LEAKY_SLOPE = 0.01;

   /**
    * @param {number[]} sizes  neurons per layer, input first, e.g. [12, 32, 24, 7]
    * @param {object} opts  hidden: step|sigmoid|tanh|relu|leaky_relu; output: linear (softmax/logistic live in the loss);
    *   init: auto (He for ReLU layers, Xavier for the rest) | xavier | he | zero;
    *   float64: Float64Array storage (gradient checks)
    */
   constructor(sizes, { hidden = "tanh", output = "linear", init = "auto", float64 = false } = {}) {
      if (!Array.isArray(sizes) || sizes.length < 2 || !sizes.every((n) => Number.isInteger(n) && n > 0))
         throw new Error(`NeuralNetwork: invalid layer sizes [${sizes}]`);
      if (!NeuralNetwork.ACTIVATIONS.includes(hidden)) throw new Error(`NeuralNetwork: unknown activation "${hidden}"`);
      if (output !== "linear") throw new Error(`NeuralNetwork: unsupported output "${output}"`);
      if (!["auto", "xavier", "he", "zero"].includes(init)) throw new Error(`NeuralNetwork: unknown init "${init}"`);

      this.sizes = sizes.slice();
      this.hidden = hidden;
      this.output = output;
      this.meta = {};
      const Arr = float64 ? Float64Array : Float32Array;
      const L = sizes.length - 1;
      this.W = [];
      this.b = [];
      this.gW = [];
      this.gb = [];
      this.z = [];
      this.delta = [];
      this.a = [new Arr(sizes[0])];
      for (let l = 0; l < L; l++) {
         const nIn = sizes[l], nOut = sizes[l + 1];
         const W = new Arr(nOut * nIn);
         if (init !== "zero") {
            const he = init === "he" || (init === "auto" && l < L - 1 && (hidden === "relu" || hidden === "leaky_relu"));
            const scale = he ? Math.sqrt(2 / nIn) : Math.sqrt(6 / (nIn + nOut));
            for (let k = 0; k < W.length; k++) W[k] = scale * (he ? randomGaussian() : 2 * Math.random() - 1);
         }
         this.W.push(W);
         this.b.push(new Arr(nOut));
         this.gW.push(new Arr(nOut * nIn));
         this.gb.push(new Arr(nOut));
         this.z.push(new Arr(nOut));
         this.delta.push(new Arr(nOut));
         this.a.push(new Arr(nOut));
      }
   }

   /** Runs the network. Returns the internal output buffer a[L]: copy it to keep it. */
   forward(input) {
      const a0 = this.a[0];
      if (input.length !== a0.length) throw new Error(`NeuralNetwork: expected ${a0.length} inputs, got ${input.length}`);
      for (let i = 0; i < a0.length; i++) a0[i] = input[i];
      const L = this.W.length;
      for (let l = 0; l < L; l++) {
         const W = this.W[l], b = this.b[l], x = this.a[l], z = this.z[l], y = this.a[l + 1];
         const nIn = x.length, nOut = y.length;
         for (let j = 0, row = 0; j < nOut; j++, row += nIn) {
            let s = b[j];
            for (let i = 0; i < nIn; i++) s += W[row + i] * x[i];
            z[j] = s;
         }
         const act = l < L - 1 ? this.hidden : this.output;
         if (act === "tanh") for (let j = 0; j < nOut; j++) y[j] = Math.tanh(z[j]);
         else if (act === "sigmoid") for (let j = 0; j < nOut; j++) y[j] = 1 / (1 + Math.exp(-z[j]));
         else if (act === "step") for (let j = 0; j < nOut; j++) y[j] = z[j] > 0 ? 1 : 0;
         else if (act === "relu") for (let j = 0; j < nOut; j++) y[j] = z[j] > 0 ? z[j] : 0;
         else if (act === "leaky_relu") for (let j = 0; j < nOut; j++) y[j] = z[j] > 0 ? z[j] : NeuralNetwork.LEAKY_SLOPE * z[j];
         else y.set(z);
      }
      return this.a[L];
   }

   /** Backpropagates dOut = dLoss/d(output) of the last forward() call; adds to gW/gb. */
   backward(dOut) {
      if (this.hidden === "step") throw new Error("step activation is not differentiable — train with sigmoid instead");
      const L = this.W.length;
      const top = this.delta[L - 1];
      if (dOut.length !== top.length) throw new Error(`NeuralNetwork: expected ${top.length} output gradients, got ${dOut.length}`);
      for (let j = 0; j < top.length; j++) top[j] = dOut[j]; // linear output
      for (let l = L - 1; l >= 0; l--) {
         const d = this.delta[l], x = this.a[l], gW = this.gW[l], gb = this.gb[l];
         const nIn = x.length, nOut = d.length;
         for (let j = 0, row = 0; j < nOut; j++, row += nIn) {
            const g = d[j];
            if (g === 0) continue;
            gb[j] += g;
            for (let i = 0; i < nIn; i++) gW[row + i] += g * x[i];
         }
         if (l === 0) break;

         // delta[l-1] = (W[l]ᵀ · delta[l]) ⊙ act'(z[l-1]); x = a[l] = act(z[l-1])
         const W = this.W[l], prev = this.delta[l - 1], zp = this.z[l - 1];
         prev.fill(0);
         for (let j = 0, row = 0; j < nOut; j++, row += nIn) {
            const g = d[j];
            if (g === 0) continue;
            for (let i = 0; i < nIn; i++) prev[i] += W[row + i] * g;
         }
         const act = this.hidden;
         if (act === "tanh") for (let i = 0; i < nIn; i++) prev[i] *= 1 - x[i] * x[i];
         else if (act === "sigmoid") for (let i = 0; i < nIn; i++) prev[i] *= x[i] * (1 - x[i]);
         else if (act === "relu") for (let i = 0; i < nIn; i++) prev[i] = zp[i] > 0 ? prev[i] : 0;
         else if (act === "leaky_relu") for (let i = 0; i < nIn; i++) prev[i] = zp[i] > 0 ? prev[i] : NeuralNetwork.LEAKY_SLOPE * prev[i];
      }
   }

   zeroGrad() {
      for (let l = 0; l < this.W.length; l++) {
         this.gW[l].fill(0);
         this.gb[l].fill(0);
      }
   }

   paramCount() {
      let n = 0;
      for (let l = 0; l < this.W.length; l++) n += this.W[l].length + this.b[l].length;
      return n;
   }

   /** Flat parameter vector W0,b0,W1,b1,… (Float32Array, Float64Array for float64 nets). */
   getParams(out = new this.W[0].constructor(this.paramCount())) {
      let o = 0;
      for (let l = 0; l < this.W.length; l++) {
         out.set(this.W[l], o);
         o += this.W[l].length;
         out.set(this.b[l], o);
         o += this.b[l].length;
      }
      return out;
   }

   setParams(vec) {
      const n = this.paramCount();
      if (vec.length !== n) throw new Error(`NeuralNetwork: expected ${n} parameters, got ${vec.length}`);
      let o = 0;
      for (let l = 0; l < this.W.length; l++) {
         const W = this.W[l], b = this.b[l];
         for (let k = 0; k < W.length; k++) W[k] = vec[o++];
         for (let k = 0; k < b.length; k++) b[k] = vec[o++];
      }
   }

   /** Copies parameters and activation (not meta) from a network of the same sizes. */
   copyFrom(net) {
      if (net.sizes.join() !== this.sizes.join())
         throw new Error(`NeuralNetwork: cannot copy [${net.sizes}] into [${this.sizes}]`);
      this.hidden = net.hidden;
      for (let l = 0; l < this.W.length; l++) {
         this.W[l].set(net.W[l]);
         this.b[l].set(net.b[l]);
      }
      return this;
   }

   clone() {
      const float64 = this.W[0] instanceof Float64Array;
      const net = new NeuralNetwork(this.sizes, { hidden: this.hidden, output: this.output, init: "zero", float64 });
      net.copyFrom(this);
      net.meta = JSON.parse(JSON.stringify(this.meta));
      return net;
   }

   /**
    * A copy with other layer sizes or activation that keeps every weight both
    * shapes share. New neurons get random incoming and zero outgoing weights,
    * so adding neurons or inputs leaves the output unchanged. Removing them,
    * or changing the depth, does change it: a layer with no counterpart (and
    * the output layer after a depth change) starts from random weights.
    * @param sizes {number[]} new sizes, input first
    * @param inputMap {number[]|null} for each new input, the old input it takes over (-1: none); null pairs by index
    */
   reshaped(sizes, { hidden = this.hidden, inputMap = null } = {}) {
      const net = new NeuralNetwork(sizes, { hidden, float64: this.W[0] instanceof Float64Array });
      const Lold = this.W.length, Lnew = net.W.length;
      for (let l = 0; l < Lnew; l++) {
         const kept = l === Lnew - 1 ? Lnew === Lold : l < Lold - 1;
         if (!kept) continue;
         const oldIn = this.sizes[l], nIn = sizes[l];
         for (let j = 0; j < Math.min(sizes[l + 1], this.sizes[l + 1]); j++) {
            net.b[l][j] = this.b[l][j];
            for (let i = 0; i < nIn; i++) {
               const oi = l === 0 && inputMap ? inputMap[i] : i;
               net.W[l][j * nIn + i] = oi >= 0 && oi < oldIn ? this.W[l][j * oldIn + oi] : 0;
            }
         }
      }
      net.meta = JSON.parse(JSON.stringify(this.meta));
      return net;
   }

   isCompatible(inputSize, outputSize) {
      return this.sizes[0] === inputSize && this.sizes[this.sizes.length - 1] === outputSize;
   }

   /** Index of the largest value (first one on ties). */
   static argmax(arr) {
      let best = 0;
      for (let i = 1; i < arr.length; i++) if (arr[i] > arr[best]) best = i;
      return best;
   }

   /** Float32 values are written with 9 significant digits: exact for float32, ~37% smaller. */
   toJSON() {
      const nums = (arr) => Array.from(arr, arr instanceof Float32Array ? (v) => +v.toPrecision(9) : (v) => v);
      return {
         version: 3,
         sizes: this.sizes.slice(),
         hidden: this.hidden,
         output: this.output,
         weights: this.W.map(nums),
         biases: this.b.map(nums),
         meta: this.meta,
      };
   }

   /** Rebuilds a network from toJSON() output; throws Error("Invalid network file: …") on bad data. */
   static fromJSON(obj) {
      const fail = (why) => {
         throw new Error(`Invalid network file: ${why}`);
      };
      if (!obj || typeof obj !== "object") fail("not a network object");
      if (obj.version !== 3) fail(`unsupported version ${obj.version} (expected 3)`);
      const { sizes, weights, biases, meta } = obj;
      if (!Array.isArray(sizes) || sizes.length < 2 || !sizes.every((n) => Number.isInteger(n) && n > 0))
         fail("layer sizes must be a list of at least two positive integers");
      if (!NeuralNetwork.ACTIVATIONS.includes(obj.hidden)) fail(`unknown activation "${obj.hidden}"`);
      if (obj.output !== "linear") fail(`unsupported output "${obj.output}"`);
      const L = sizes.length - 1;
      if (!Array.isArray(weights) || !Array.isArray(biases) || weights.length !== L || biases.length !== L)
         fail(`expected ${L} weight and bias layers for sizes [${sizes}]`);
      const check = (arr, n, name) => {
         if (!Array.isArray(arr)) fail(`${name} is not a list of numbers`);
         if (arr.length !== n) fail(`${name} has ${arr.length} values, expected ${n}`);
         // fround: a finite double beyond the float32 range would load as Infinity.
         if (!arr.every((v) => Number.isFinite(v) && Number.isFinite(Math.fround(v))))
            fail(`${name} contains a missing, non-finite or out-of-range number`);
      };
      for (let l = 0; l < L; l++) {
         check(weights[l], sizes[l] * sizes[l + 1], `weights[${l}]`);
         check(biases[l], sizes[l + 1], `biases[${l}]`);
      }
      if (meta !== undefined && (meta === null || typeof meta !== "object" || Array.isArray(meta))) fail("meta must be an object");

      const net = new NeuralNetwork(sizes, { hidden: obj.hidden, init: "zero" });
      for (let l = 0; l < L; l++) {
         net.W[l].set(weights[l]);
         net.b[l].set(biases[l]);
      }
      net.meta = meta ? JSON.parse(JSON.stringify(meta)) : {};
      return net;
   }
}

/**
 * Adam with global-norm gradient clipping and decoupled (AdamW) weight decay on
 * weights only. lr and the other fields may be changed between steps.
 */
class Adam {
   constructor(net, { lr = 1e-3, beta1 = 0.9, beta2 = 0.999, eps = 1e-8, weightDecay = 0, clipNorm = 5 } = {}) {
      this.net = net;
      this.lr = lr;
      this.beta1 = beta1;
      this.beta2 = beta2;
      this.eps = eps;
      this.weightDecay = weightDecay;
      this.clipNorm = clipNorm;
      this.t = 0;
      const zeros = (arr) => new arr.constructor(arr.length);
      this.mW = net.W.map(zeros);
      this.vW = net.W.map(zeros);
      this.mb = net.b.map(zeros);
      this.vb = net.b.map(zeros);
   }

   /**
    * Updates the parameters from the accumulated gradients × scale (e.g. 1/batch),
    * then zeroes them. Returns the pre-clip gradient norm; a non-finite gradient
    * skips the update so one bad sample cannot poison the weights.
    */
   step(scale = 1) {
      const net = this.net;
      let sq = 0;
      for (let l = 0; l < net.W.length; l++) {
         const gW = net.gW[l], gb = net.gb[l];
         for (let k = 0; k < gW.length; k++) sq += gW[k] * gW[k];
         for (let k = 0; k < gb.length; k++) sq += gb[k] * gb[k];
      }
      const norm = Math.sqrt(sq) * Math.abs(scale);
      if (Number.isFinite(norm)) {
         const k = this.clipNorm > 0 && norm > this.clipNorm ? (scale * this.clipNorm) / norm : scale;
         this.t++;
         const bc1 = 1 - Math.pow(this.beta1, this.t);
         const bc2 = 1 - Math.pow(this.beta2, this.t);
         for (let l = 0; l < net.W.length; l++) {
            this.#update(net.W[l], net.gW[l], this.mW[l], this.vW[l], k, bc1, bc2, this.weightDecay);
            this.#update(net.b[l], net.gb[l], this.mb[l], this.vb[l], k, bc1, bc2, 0);
         }
      }
      net.zeroGrad();
      return norm;
   }

   #update(p, g, m, v, k, bc1, bc2, decay) {
      const lr = this.lr, b1 = this.beta1, b2 = this.beta2, eps = this.eps;
      for (let i = 0; i < p.length; i++) {
         const gi = g[i] * k;
         m[i] = b1 * m[i] + (1 - b1) * gi;
         v[i] = b2 * v[i] + (1 - b2) * gi * gi;
         p[i] -= lr * (m[i] / bc1 / (Math.sqrt(v[i] / bc2) + eps) + decay * p[i]);
      }
   }
}

/**
 * Losses return {loss, grad} with grad = dLoss/d(output), ready for backward().
 * grad and probs are shared buffers, valid until the next Losses call. A class,
 * action or target count that does not fit the output throws instead of
 * silently training on NaN.
 */
const Losses = (() => {
   let probs = new Float64Array(0);
   let grad = new Float64Array(0);
   const buffers = (n) => {
      if (grad.length !== n) {
         probs = new Float64Array(n);
         grad = new Float64Array(n);
      }
   };
   const checkIndex = (fn, name, k, n) => {
      if (!Number.isInteger(k) || k < 0 || k >= n) throw new Error(`Losses.${fn}: ${name} ${k} outside 0..${n - 1}`);
   };
   return {
      /** Cross-entropy of softmax(logits) against class `target`, times `weight` (class weighting). */
      softmaxCrossEntropy(logits, target, weight = 1) {
         const n = logits.length;
         checkIndex("softmaxCrossEntropy", "target", target, n);
         buffers(n);
         let max = -Infinity;
         for (let i = 0; i < n; i++) if (logits[i] > max) max = logits[i];
         let sum = 0;
         for (let i = 0; i < n; i++) {
            probs[i] = Math.exp(logits[i] - max);
            sum += probs[i];
         }
         for (let i = 0; i < n; i++) {
            probs[i] /= sum;
            grad[i] = weight * (probs[i] - (i === target ? 1 : 0));
         }
         return { loss: weight * (max + Math.log(sum) - logits[target]), grad, probs };
      },

      /** Huber loss on the taken action's value only (DQN TD error). */
      huberAction(q, action, target, delta = 1) {
         checkIndex("huberAction", "action", action, q.length);
         buffers(q.length);
         const d = q[action] - target, ad = Math.abs(d);
         grad.fill(0);
         grad[action] = clamp(d, -delta, delta);
         return { loss: ad <= delta ? 0.5 * d * d : delta * (ad - 0.5 * delta), grad };
      },

      /**
       * Summed binary cross-entropy of logistic(logits) against 0/1 `targets`
       * (actuator heads). `weights` are per-output positive-class weights
       * (pos_weight): loss_k = w·t·softplus(−z) + (1−t)·softplus(z). Stable for any logit.
       */
      bceWithLogits(logits, targets, weights = null) {
         const n = logits.length;
         if (targets.length !== n || (weights && weights.length !== n))
            throw new Error(`Losses.bceWithLogits: expected ${n} targets${weights ? " and weights" : ""}, got ${targets.length}${weights ? `/${weights.length}` : ""}`);
         buffers(n);
         let loss = 0;
         for (let i = 0; i < n; i++) {
            const z = logits[i], t = targets[i], w = weights ? weights[i] : 1;
            const tail = Math.log1p(Math.exp(-Math.abs(z))); // softplus(±z) = max(±z, 0) + tail
            probs[i] = 1 / (1 + Math.exp(-z));
            grad[i] = w * t * (probs[i] - 1) + (1 - t) * probs[i];
            loss += w * t * (Math.max(-z, 0) + tail) + (1 - t) * (Math.max(z, 0) + tail);
         }
         return { loss, grad, probs };
      },
   };
})();

/** Numerically stable softmax as a new Float32Array. */
function softmax(logits) {
   const n = logits.length, out = new Float32Array(n);
   let max = -Infinity;
   for (let i = 0; i < n; i++) if (logits[i] > max) max = logits[i];
   let sum = 0;
   for (let i = 0; i < n; i++) {
      out[i] = Math.exp(logits[i] - max);
      sum += out[i];
   }
   for (let i = 0; i < n; i++) out[i] /= sum;
   return out;
}
