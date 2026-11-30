/**
 * baseMap.js — Raster map tiles under the roads: CARTO (light or dark,
 * following the theme) or OpenStreetMap, with the Humanitarian style from
 * OpenStreetMap France whenever the chosen one can't be used here.
 *
 * Tiles are placed in screen space from the camera and the map's local Web
 * Mercator projection (x = (lon − lon0)·k, y = −(mercY(lat) − mercY(lat0))·ky),
 * in doubles, so they stay steady however far the view is from the world
 * origin. The tile zoom follows the camera scale; while a tile loads, the
 * nearest loaded ancestor is scaled up in its place. Images are only drawn,
 * never read back, so no CORS is needed and pages opened from file:// work.
 *
 * CARTO needs a free key (carto.com/basemaps/apikey) since 23 September 2026;
 * without one it serves "API key required" tiles. OpenStreetMap's servers
 * refuse pages opened from a file (no Referer). OpenStreetMap France serves
 * the Humanitarian style with no key or Referer, for public non-profit sites
 * with moderate traffic and a visible credit, so it stands in for both.
 */
class BaseMap {
   static SOURCES = {
      carto: {
         maxZoom: 18, // keyed tiles end at z18 (z19+ answer 403); deeper views scale z18 up
         themed: true, // has a dark style; the others are dimmed in the dark theme
         url: (z, x, y, { dark, hidpi, key }) => `https://basemaps.cartocdn.com/rastertiles/${dark ? "dark_all" : "light_all"}/${z}/${x}/${y}${hidpi ? "@2x" : ""}.png?key=${encodeURIComponent(key)}`,
      },
      osm: {
         maxZoom: 19,
         url: (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`,
      },
      hot: {
         maxZoom: 20,
         url: (z, x, y) => `https://${"abc"[(x + y) % 3]}.tile.openstreetmap.fr/hot/${z}/${x}/${y}.png`,
      },
   };
   static FALLBACK = "hot"; // needs no key and works from file://
   static DARK_ALPHA = 0.15; // light-only tiles over the dark land: faint, so the map keeps the dark theme
   static LIGHT_ALPHA = 0.35; // faint, so raster roads that drift from the loaded OSM roads don't read as a second road
   static TILE_PX = 256; // CSS px a tile is drawn at (±40 % between zoom levels)
   static CACHE = 400; // images kept; the least recently drawn go first
   static MAX_LOADING = 16; // requests in flight
   static ANCESTORS = 6; // zoom levels searched upwards for a stand-in
   static RETRY_MS = 30000; // wait before asking again for a tile that failed
   static TROUBLE_AFTER = 4; // failures in a row before reporting trouble and only probing

   #tiles = new Map(); // url -> {img, state: "loading" | "ok" | "failed" | "cancelled", frame, retryAt}; least recently drawn first
   #loading = 0;
   #frame = 0;
   #streak = 0; // failures since the last success
   #probeAt = 0;

   /** @param opts {{ onTrouble?: () => void }} called once when tiles keep failing (offline, blocked, rate limited) */
   constructor({ onTrouble } = {}) {
      this.onTrouble = onTrouble;
   }

   /** Why `source` can't show tiles here, or "" when it can (or is "none"); the fallback shows instead. */
   static unavailable(source, key) {
      if (source === "carto" && !key) return "CARTO's tiles need a key, free for non-commercial use, so the Humanitarian map from OpenStreetMap France shows until you add one.";
      if (source === "osm" && location.protocol === "file:") return "OpenStreetMap's tile servers refuse pages opened from a file, so the Humanitarian map from OpenStreetMap France shows. Open the app from a web address for OpenStreetMap's own tiles.";
      return "";
   }

   /** The source actually drawn for the chosen one: itself, or the fallback when it can't be used here. */
   static pick(source, key) {
      return BaseMap.unavailable(source, key) ? BaseMap.FALLBACK : source;
   }

   /** Attribution HTML for a drawn source (the roads are OpenStreetMap data whatever the base map). */
   static credit(source) {
      const osm = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>';
      if (source === "carto") return `${osm} © <a href="https://carto.com/attributions" target="_blank" rel="noopener">CARTO</a>`;
      if (source === "hot") return `${osm} · <a href="https://www.hotosm.org/" target="_blank" rel="noopener">HOT</a> style hosted by <a href="https://www.openstreetmap.fr/" target="_blank" rel="noopener">OSM France</a>`;
      return osm;
   }

   /**
    * Draw the tiles covering the camera view (resets ctx's transform).
    * @param ctx {CanvasRenderingContext2D}
    * @param cam {Camera}
    * @param proj {{ lat0: number, lon0: number, k: number, ky: number }} mapData.meta.projection
    * @param opts {{ source: string, dark: boolean, key: string }} source: the chosen one (see pick); key: the CARTO key
    * @returns {boolean} false when the source is "none"
    */
   draw(ctx, cam, proj, { source, dark, key }) {
      const src = BaseMap.SOURCES[BaseMap.pick(source, key)];
      if (!src) return false;
      const frame = ++this.#frame;
      const now = performance.now();
      const style = { dark, hidpi: cam.dpr > 1, key };
      const span = 360 * cam.zoom; // screen px across the world, per unit of k
      const z = Math.max(0, Math.min(src.maxZoom, Math.round(Math.log2((span * proj.k) / BaseMap.TILE_PX))));
      const n = 2 ** z;
      // Tile coordinate (fx, fy) lands on screen at (ax·fx + bx, ay·fy + by).
      const my0 = (Math.asinh(Math.tan((proj.lat0 * Math.PI) / 180)) * 180) / Math.PI;
      const ax = (span * proj.k) / n, ay = (span * proj.ky) / n;
      const bx = ((-180 - proj.lon0) * proj.k - cam.x) * cam.zoom + cam.width / 2;
      const by = ((my0 - 180) * proj.ky - cam.y) * cam.zoom + cam.height / 2;
      const x0 = Math.floor(-bx / ax), x1 = Math.floor((cam.width - bx) / ax);
      const y0 = Math.max(0, Math.floor(-by / ay)), y1 = Math.min(n - 1, Math.floor((cam.height - by) / ay));

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = src.themed ? 1 : dark ? BaseMap.DARK_ALPHA : BaseMap.LIGHT_ALPHA;
      const dpr = cam.dpr;
      const wanted = [];
      for (let ty = y0; ty <= y1; ty++) {
         // Device-pixel edges, rounded so neighbouring tiles meet without seams.
         const top = Math.round((ay * ty + by) * dpr), h = Math.round((ay * (ty + 1) + by) * dpr) - top;
         for (let tx = x0; tx <= x1; tx++) {
            const left = Math.round((ax * tx + bx) * dpr), w = Math.round((ax * (tx + 1) + bx) * dpr) - left;
            const x = ((tx % n) + n) % n; // the world repeats east–west
            const url = src.url(z, x, ty, style);
            const tile = this.#touch(url, frame);
            if (tile?.state === "ok") {
               ctx.drawImage(tile.img, left, top, w, h);
               continue;
            }
            if (!tile || (tile.state === "failed" && now >= tile.retryAt)) {
               wanted.push({ url, d: Math.hypot(ax * (tx + 0.5) + bx - cam.width / 2, ay * (ty + 0.5) + by - cam.height / 2) });
            }
            // Stand-in until it loads: the nearest loaded ancestor, scaled up.
            for (let up = 1; up <= Math.min(z, BaseMap.ANCESTORS); up++) {
               const parent = this.#touch(src.url(z - up, x >> up, ty >> up, style), frame);
               if (parent?.state !== "ok") continue;
               const s = parent.img.naturalWidth >> up; // source px per wanted tile
               const mask = (1 << up) - 1;
               ctx.drawImage(parent.img, (x & mask) * s, (ty & mask) * s, s, s, left, top, w, h);
               break;
            }
         }
      }

      ctx.globalAlpha = 1;

      // Ask for missing tiles nearest the middle first; after repeated failures only probe now and then.
      const cap = this.#streak < BaseMap.TROUBLE_AFTER ? BaseMap.MAX_LOADING : now >= this.#probeAt ? 1 : 0;
      wanted.sort((a, b) => a.d - b.d);
      for (const { url } of wanted) {
         if (this.#loading >= cap) break;
         this.#load(url, frame);
      }
      // Drop requests the view no longer needs, then the least recently drawn images over the cache size.
      for (const [url, tile] of this.#tiles) {
         if (tile.state !== "loading" || tile.frame === frame) continue;
         tile.state = "cancelled";
         tile.img.src = "";
         this.#loading--;
         this.#tiles.delete(url);
      }
      for (const url of this.#tiles.keys()) {
         if (this.#tiles.size <= BaseMap.CACHE) break;
         this.#tiles.delete(url);
      }
      return true;
   }

   /** The tile for `url`, marked as drawn this frame (moved to the most recent end). */
   #touch(url, frame) {
      const tile = this.#tiles.get(url);
      if (!tile) return null;
      this.#tiles.delete(url);
      this.#tiles.set(url, tile);
      tile.frame = frame;
      return tile;
   }

   #load(url, frame) {
      const img = new Image();
      const tile = { img, state: "loading", frame, retryAt: 0 };
      this.#tiles.delete(url); // a failed tile asked for again
      this.#tiles.set(url, tile);
      this.#loading++;
      img.src = url;
      // decode() also moves decoding off the frame that first draws the tile.
      img.decode().then(
         () => {
            if (tile.state !== "loading") return;
            tile.state = "ok";
            this.#loading--;
            this.#streak = 0;
         },
         () => {
            if (tile.state !== "loading") return;
            tile.state = "failed";
            tile.retryAt = performance.now() + BaseMap.RETRY_MS;
            this.#loading--;
            if (++this.#streak >= BaseMap.TROUBLE_AFTER) this.#probeAt = tile.retryAt;
            if (this.#streak === BaseMap.TROUBLE_AFTER) this.onTrouble?.();
         }
      );
   }
}
