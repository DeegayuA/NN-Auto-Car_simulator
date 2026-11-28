/**
 * steeringModule.js — Keyboard controller for manual driving and human demonstrations.
 *
 * Maps Arrow / WASD keys to the four actuators (forward, left, right, reverse).
 */

class KeyboardDriver {
   #onKeyDown;
   #onKeyUp;
   #onBlur;

   /**
    * @param target {EventTarget|null} DOM element or window to attach listeners to
    */
   constructor(target = null) {
      this.target = target || (typeof window !== "undefined" ? window : null);
      this.keys = {
         up: false,
         down: false,
         left: false,
         right: false,
      };

      this.#onKeyDown = (e) => this.#handleKey(e, true);
      this.#onKeyUp = (e) => this.#handleKey(e, false);
      this.#onBlur = () => this.#release(); // a key let go in another window never sends keyup here

      if (this.target && this.target.addEventListener) {
         this.target.addEventListener("keydown", this.#onKeyDown);
         this.target.addEventListener("keyup", this.#onKeyUp);
         this.target.addEventListener("blur", this.#onBlur);
      }
   }

   #release() {
      for (const k in this.keys) this.keys[k] = false;
   }

   #handleKey(e, isDown) {
      if (!e || !e.key) return;
      // Keys typed into a field (place search, a slider) are the field's; a release always counts.
      if (isDown && e.target?.closest?.("input, select, textarea, [contenteditable]")) return;
      const key = e.key.toLowerCase();
      let matched = false;

      if (key === "arrowup" || key === "w") {
         this.keys.up = isDown;
         matched = true;
      } else if (key === "arrowdown" || key === "s") {
         this.keys.down = isDown;
         matched = true;
      } else if (key === "arrowleft" || key === "a") {
         this.keys.left = isDown;
         matched = true;
      } else if (key === "arrowright" || key === "d") {
         this.keys.right = isDown;
         matched = true;
      }

      if (matched && isDown && !e.ctrlKey && !e.metaKey && !e.altKey) {
         // Avoid scrolling the page with arrow keys while driving
         if (e.preventDefault && (key.startsWith("arrow") || key === " ")) {
            e.preventDefault();
         }
      }
   }

   /** True while any drive key is held. */
   get anyKey() {
      const k = this.keys;
      return k.up || k.down || k.left || k.right;
   }

   /** The four actuators as the keys press them. */
   controls() {
      const k = this.keys;
      return { forward: k.up, left: k.left, right: k.right, reverse: k.down };
   }

   /**
    * Remove attached listeners.
    */
   dispose() {
      if (this.target && this.target.removeEventListener) {
         this.target.removeEventListener("keydown", this.#onKeyDown);
         this.target.removeEventListener("keyup", this.#onKeyUp);
         this.target.removeEventListener("blur", this.#onBlur);
      }
      this.#release();
   }
}
