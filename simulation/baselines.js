/**
 * baselines.js — The Milestone 1 rule-based controllers.
 *
 * Both see only the LiDAR beams (beam 0 = leftmost, value 1 − t or 0) and
 * write the same four binary actuators as the network. Parameters are read
 * live from cfg.baseline.
 *
 * Ported from the v2.1 evaluation harness (experiments/harness/env.js). The
 * proportional controller's steering sign is corrected here: the v2.1 version
 * computed err = −Σ w·s and steered left when err > 0, i.e. towards the side
 * with the nearer obstacle.
 */

/** Finite-state heuristic: drive on, turn towards the freer side, lift off when close. */
class FsmController {
   constructor(cfg) {
      this.cfg = cfg;
   }

   /** @param s {Float32Array} beam readings @returns {{forward,left,right,reverse}} */
   act(s) {
      const { fsmBlock, fsmBrake, fsmAsymmetry } = this.cfg.baseline;
      const n = this.cfg.sensors.rays;
      const centre = s[Math.floor((n - 1) / 2)];
      let leftSide = 0, rightSide = 0;
      for (let i = 0; i < Math.floor(n / 2); i++) leftSide += s[i];
      for (let i = Math.ceil(n / 2); i < n; i++) rightSide += s[i];

      let left = false, right = false;
      if (centre > fsmBlock || Math.abs(leftSide - rightSide) > fsmAsymmetry) {
         if (leftSide > rightSide) right = true;
         else left = true;
      }
      return { forward: centre <= fsmBrake, left, right, reverse: false };
   }
}

/** Proportional steering on the left/right beam imbalance, through a dead-band. */
class PidController {
   constructor(cfg) {
      this.cfg = cfg;
   }

   act(s) {
      const { pidKp, pidDeadband, pidBrake } = this.cfg.baseline;
      const n = this.cfg.sensors.rays;
      const half = (n - 1) / 2;
      let imbalance = 0; // > 0 when obstacles are nearer on the right
      for (let i = 0; i < n; i++) imbalance += (half > 0 ? (i - half) / half : 0) * s[i];
      const u = (pidKp * imbalance) / n;
      const centre = s[Math.floor(half)];
      return { forward: centre <= pidBrake, left: u > pidDeadband, right: u < -pidDeadband, reverse: false };
   }
}
