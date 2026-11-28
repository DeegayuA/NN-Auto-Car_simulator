/**
 * geocoder.js — Place search as you type. Photon (photon.komoot.io) searches
 * OpenStreetMap, is free, allows typeahead and answers cross-origin requests
 * even from a page opened as a file; it plays the part of Google's place
 * search, which needs a paid key. Results are biased to the map centre and
 * kept to Sri Lanka unless the search is worldwide. When Photon fails or
 * takes too long, Nominatim (OsmImporter.search) can answer instead, but only
 * for a search the user asked for (Enter, a button): its usage policy forbids
 * search as you type.
 *
 * A place is {id, name, kind, region, displayName, lat, lon, countryCode}.
 */
const Geocoder = (() => {
   const PHOTON = "https://photon.komoot.io/api/";
   const SRI_LANKA_BBOX = "79.4,5.8,82.0,9.9"; // west, south, east, north
   const LIMIT = 8;
   const TIMEOUT_MS = 6000; // then Nominatim is asked instead

   /**
    * Photon request for `query`, ranked by distance from `near` ({lat, lon}).
    * @returns {string}
    */
   function photonUrl(query, { near = null, worldwide = false } = {}) {
      let url = `${PHOTON}?q=${encodeURIComponent(query)}&limit=${LIMIT}&lang=en`;
      if (near && Number.isFinite(near.lat) && Number.isFinite(near.lon)) url += `&lat=${near.lat.toFixed(4)}&lon=${near.lon.toFixed(4)}`;
      if (!worldwide) url += `&bbox=${SRI_LANKA_BBOX}`;
      return url;
   }

   /** What a feature is, in words: "town", "road", "university", "county". */
   function kindOf(p) {
      if (p.osm_key === "highway") return "road";
      if (p.osm_key === "boundary") return p.type || "area";
      const value = p.osm_value === "yes" ? p.osm_key : p.osm_value;
      return String(value || p.type || "place").replace(/_/g, " ");
   }

   /**
    * Places from a Photon GeoJSON answer; features without a name or a
    * position are left out, and so are repeats of a name in the same region.
    * The country is named only outside Sri Lanka.
    * @returns {object[]}
    */
   function parsePhoton(json) {
      const out = [];
      const seen = new Set();
      for (const f of (json && Array.isArray(json.features) ? json.features : [])) {
         const p = (f && f.properties) || {};
         const [lon, lat] = (f && f.geometry && f.geometry.coordinates) || [];
         const name = p.name || [p.housenumber, p.street].filter(Boolean).join(" ");
         if (!name || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
         const countryCode = String(p.countrycode || "").toLowerCase();
         const parts = [p.name && p.street, p.locality || p.district, p.city, p.county || p.state, countryCode === "lk" ? null : p.country];
         const region = [...new Set(parts.filter((s) => s && s !== name))].join(", ");
         if (seen.has(`${name}|${region}`)) continue;
         seen.add(`${name}|${region}`);
         out.push({ id: `${p.osm_type}/${p.osm_id}`, name, kind: kindOf(p), region, displayName: [name, region].filter(Boolean).join(", "), lat, lon, countryCode });
      }
      return out;
   }

   /** Photon's places for `query`; rejects on an HTTP error or after TIMEOUT_MS. */
   async function photon(query, { near, worldwide, signal }) {
      const ctrl = new AbortController();
      const forward = () => ctrl.abort();
      signal?.addEventListener("abort", forward);
      const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
      try {
         const res = await fetch(photonUrl(query, { near, worldwide }), { signal: ctrl.signal });
         if (!res.ok) throw new Error(`HTTP ${res.status}`);
         return parsePhoton(await res.json());
      } finally {
         clearTimeout(timer);
         signal?.removeEventListener("abort", forward);
      }
   }

   /**
    * Places matching `query`: Photon's, or, with fallback, Nominatim's when
    * Photon fails (without, Photon's error). A cancelled search rejects with
    * the signal's AbortError and asks nobody else.
    * @param opts {{near?: {lat: number, lon: number}, worldwide?: boolean, fallback?: boolean, signal?: AbortSignal}}
    * @returns {Promise<{places: object[], source: "photon"|"nominatim"}>}
    */
   async function search(query, { near = null, worldwide = false, fallback = false, signal } = {}) {
      const q = String(query ?? "").trim();
      if (q.length < 2) return { places: [], source: "photon" };
      try {
         return { places: await photon(q, { near, worldwide, signal }), source: "photon" };
      } catch (err) {
         if (signal?.aborted || !fallback) throw err;
      }
      const places = await OsmImporter.search(q, { signal, worldwide });
      // Nominatim names every level up to the country; the region is what follows the name, less postcodes and Sri Lanka.
      const region = (p) => String(p.displayName).split(", ").slice(1).filter((s) => !/^\d+$/.test(s) && s !== "Sri Lanka").join(", ");
      return { places: places.map((p) => ({ ...p, region: region(p) })), source: "nominatim" };
   }

   return { photonUrl, parsePhoton, search };
})();
