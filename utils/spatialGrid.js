/**
 * Uniform grid over axis-aligned bounding boxes.
 *
 * Items (segments, polygon indices, anything) are bucketed by bbox once; a
 * query returns every item whose bbox overlaps the query box, each exactly
 * once. Used for LiDAR/collision culling, route lookups and polygon union.
 */
class SpatialGrid {
   constructor(cellSize = 256) {
      this.cellSize = cellSize;
      this.cells = new Map();
      this._stamp = 0;
      this._count = 0;
   }

   static fromSegments(segs, cellSize = 256) {
      const grid = new SpatialGrid(cellSize);
      for (const seg of segs) grid.insertSegment(seg);
      return grid;
   }

   get size() {
      return this._count;
   }

   // Small-integer keys (fast Map lookups) for cells within ±16384 of the origin;
   // cells further out may share a bucket, which queries still filter by bbox.
   #key(cx, cy) {
      return (cx + 0x4000) * 0x8000 + (cy + 0x4000);
   }

   insert(item, minX, minY, maxX, maxY) {
      const entry = { item, minX, minY, maxX, maxY, s: 0 };
      const cs = this.cellSize;
      const c0x = Math.floor(minX / cs), c1x = Math.floor(maxX / cs);
      const c0y = Math.floor(minY / cs), c1y = Math.floor(maxY / cs);
      for (let cx = c0x; cx <= c1x; cx++) {
         for (let cy = c0y; cy <= c1y; cy++) {
            const k = this.#key(cx, cy);
            let bucket = this.cells.get(k);
            if (!bucket) this.cells.set(k, (bucket = []));
            bucket.push(entry);
         }
      }
      this._count++;
   }

   insertSegment(seg) {
      this.insert(
         seg,
         Math.min(seg.p1.x, seg.p2.x), Math.min(seg.p1.y, seg.p2.y),
         Math.max(seg.p1.x, seg.p2.x), Math.max(seg.p1.y, seg.p2.y)
      );
   }

   /** Remove an item inserted with this bbox. */
   remove(item, minX, minY, maxX, maxY) {
      const cs = this.cellSize;
      let found = false;
      for (let cx = Math.floor(minX / cs); cx <= Math.floor(maxX / cs); cx++) {
         for (let cy = Math.floor(minY / cs); cy <= Math.floor(maxY / cs); cy++) {
            const k = this.#key(cx, cy);
            const bucket = this.cells.get(k);
            const i = bucket ? bucket.findIndex((e) => e.item === item) : -1;
            if (i < 0) continue;
            bucket[i] = bucket[bucket.length - 1];
            bucket.pop();
            if (!bucket.length) this.cells.delete(k);
            found = true;
         }
      }
      if (found) this._count--;
   }

   removeSegment(seg) {
      this.remove(
         seg,
         Math.min(seg.p1.x, seg.p2.x), Math.min(seg.p1.y, seg.p2.y),
         Math.max(seg.p1.x, seg.p2.x), Math.max(seg.p1.y, seg.p2.y)
      );
   }

   /** Items whose bbox overlaps [minX,maxX]×[minY,maxY] (inclusive). */
   query(minX, minY, maxX, maxY) {
      const s = ++this._stamp;
      const out = [];
      const cs = this.cellSize;
      const c0x = Math.floor(minX / cs), c1x = Math.floor(maxX / cs);
      const c0y = Math.floor(minY / cs), c1y = Math.floor(maxY / cs);
      for (let cx = c0x; cx <= c1x; cx++) {
         for (let cy = c0y; cy <= c1y; cy++) {
            const bucket = this.cells.get(this.#key(cx, cy));
            if (!bucket) continue;
            for (let i = 0; i < bucket.length; i++) {
               const e = bucket[i];
               if (e.s === s) continue;
               e.s = s;
               if (e.maxX < minX || e.minX > maxX || e.maxY < minY || e.minY > maxY) continue;
               out.push(e.item);
            }
         }
      }
      return out;
   }

   queryRadius(point, r) {
      return this.query(point.x - r, point.y - r, point.x + r, point.y + r);
   }
}
