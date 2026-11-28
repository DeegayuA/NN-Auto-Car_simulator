/**
 * presets.js — Sri Lankan places offered in the Map tab.
 *
 * Centres were resolved with Nominatim (2026-09-27) and moved to the main
 * road junction / town centre. Presets with `bundle` work offline; the rest
 * are fetched live from Overpass (then cached). Regenerate a bundle with
 * `node tools/fetchOsm.js <id>`.
 */
const MAP_PRESETS = [
   { id: "kadawatha", name: "Kadawatha", region: "Gampaha District, Western Province", lat: 7.0020731, lon: 79.9516883, radiusM: 2400, bundle: "maps/bundled/kadawatha.js" },
   { id: "colombo", name: "Colombo Fort", region: "Colombo District, Western Province", lat: 6.9343455, lon: 79.84482, radiusM: 2400, bundle: "maps/bundled/colombo.js" },
   { id: "moratuwa", name: "University of Moratuwa", region: "Katubedda, Colombo District, Western Province", lat: 6.7972274, lon: 79.9012242, radiusM: 2400 },
   { id: "kiribathgoda", name: "Kiribathgoda", region: "Gampaha District, Western Province", lat: 6.978151, lon: 79.9269935, radiusM: 2400 },
   { id: "gampaha", name: "Gampaha", region: "Gampaha District, Western Province", lat: 7.0925595, lon: 79.9951396, radiusM: 2400 },
   { id: "negombo", name: "Negombo", region: "Gampaha District, Western Province", lat: 7.2094282, lon: 79.833117, radiusM: 2400 },
   { id: "nugegoda", name: "Nugegoda", region: "Colombo District, Western Province", lat: 6.8699688, lon: 79.8882835, radiusM: 2400 },
   { id: "kandy", name: "Kandy", region: "Kandy District, Central Province", lat: 7.2931208, lon: 80.6350358, radiusM: 2400 },
   { id: "galle", name: "Galle Fort", region: "Galle District, Southern Province", lat: 6.0304681, lon: 80.216919, radiusM: 2400 },
   { id: "kurunegala", name: "Kurunegala", region: "Kurunegala District, North Western Province", lat: 7.4870464, lon: 80.364908, radiusM: 2400 },
   { id: "anuradhapura", name: "Anuradhapura", region: "Anuradhapura District, North Central Province", lat: 8.334985, lon: 80.4106096, radiusM: 2400 },
   { id: "jaffna", name: "Jaffna", region: "Jaffna District, Northern Province", lat: 9.665093, lon: 80.0093029, radiusM: 2400 },
   { id: "matara", name: "Matara", region: "Matara District, Southern Province", lat: 5.9449107, lon: 80.5487787, radiusM: 2400 },
   { id: "batticaloa", name: "Batticaloa", region: "Batticaloa District, Eastern Province", lat: 7.7356027, lon: 81.6941956, radiusM: 2400 },
   { id: "trincomalee", name: "Trincomalee", region: "Trincomalee District, Eastern Province", lat: 8.576425, lon: 81.2344952, radiusM: 2400 },
];

const DEFAULT_PRESET_ID = "kadawatha";
