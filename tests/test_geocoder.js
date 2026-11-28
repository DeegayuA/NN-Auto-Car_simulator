/**
 * Place search: the Photon request, the result parser, and the fallback to
 * Nominatim when Photon fails. Features are trimmed from real Photon answers.
 */
const feature = (coordinates, properties) => ({ type: "Feature", properties, geometry: { type: "Point", coordinates } });
const LK = { county: "Gampaha District", state: "Western Province", country: "Sri Lanka", countrycode: "LK" };

const SAMPLE = {
  type: "FeatureCollection",
  features: [
    feature([79.9516883, 7.0020731], { osm_type: "N", osm_id: 1, osm_key: "place", osm_value: "town", type: "city", name: "Kadawatha", ...LK }),
    feature([79.9551, 7.0101], { osm_type: "W", osm_id: 2, osm_key: "highway", osm_value: "primary", type: "street", name: "Kadawatha Bypass Road", city: "Kadawatha", ...LK }),
    feature([79.9552, 7.0102], { osm_type: "W", osm_id: 3, osm_key: "highway", osm_value: "primary", type: "street", name: "Kadawatha Bypass Road", city: "Kadawatha", ...LK }),
    feature([79.9012, 6.7972], { osm_type: "W", osm_id: 4, osm_key: "amenity", osm_value: "university", type: "house", name: "University of Moratuwa", street: "Katubedda-Kospelena Road", district: "Kuduwamulla", city: "Rawathawatta", ...LK, county: "Colombo District" }),
    feature([79.9, 6.79], { osm_type: "W", osm_id: 5, osm_key: "building", osm_value: "yes", type: "house", name: "Department of Building Economics", city: "Moratuwa", ...LK }),
    feature([79.916, 7.119], { osm_type: "R", osm_id: 6, osm_key: "boundary", osm_value: "administrative", type: "county", name: "Gampaha District", state: "Western Province", country: "Sri Lanka", countrycode: "LK" }),
    feature([79.86, 6.9], { osm_type: "N", osm_id: 7, osm_key: "place", osm_value: "house", type: "house", housenumber: "12", street: "Galle Road", city: "Colombo", ...LK }),
    feature([2.3514, 48.8575], { osm_type: "R", osm_id: 8, osm_key: "place", osm_value: "city", type: "city", name: "Paris", state: "Île-de-France", country: "France", countrycode: "FR" }),
    feature([], { osm_type: "N", osm_id: 9, osm_key: "place", osm_value: "village", name: "Nowhere" }),
    feature([80, 7], { osm_type: "N", osm_id: 10, osm_key: "place", osm_value: "village" }),
  ],
};

const NOMINATIM_ROW = {
  osm_type: "node",
  osm_id: 3289447451,
  name: "Gampaha",
  display_name: "Gampaha, Gampaha District, Western Province, 11000, Sri Lanka",
  lat: "7.0925595",
  lon: "79.9951396",
  type: "city",
  address: { country_code: "lk" },
};

const answer = (json, ok = true) => ({ ok, status: ok ? 200 : 503, json: async () => json });

module.exports = {
  name: "Place search (Photon, Nominatim fallback)",
  async run(t) {
    const sim = t.loadSim({ seed: 1 });
    const G = sim.Geocoder;
    const near = { lat: 7.00207, lon: 79.95168 };

    // --- request ------------------------------------------------------------
    const url = G.photonUrl("Kadawatha junction", { near });
    t.assert(url.startsWith("https://photon.komoot.io/api/?q=Kadawatha%20junction&limit=8&lang=en&lat=7.0021&lon=79.9517") && url.endsWith("&bbox=79.4,5.8,82.0,9.9"),
      "Photon URL: query, 8 results in English, biased to the map centre, Sri Lanka box", url);
    const world = G.photonUrl("Paris", { worldwide: true });
    t.assert(!/bbox=/.test(world) && !/lat=/.test(world), "worldwide: no box; no centre: no bias", world);

    // --- parser ---------------------------------------------------------------
    const places = G.parsePhoton(SAMPLE);
    const by = (name) => places.find((p) => p.name === name);
    const town = by("Kadawatha");
    t.assert(town && town.kind === "town" && town.region === "Gampaha District" && town.lat === 7.0020731 && town.lon === 79.9516883 && town.countryCode === "lk" && town.id === "N/1" && town.displayName === "Kadawatha, Gampaha District",
      "a town: name, kind, region without the country, position, id", JSON.stringify(town));
    t.assert(places.filter((p) => p.name === "Kadawatha Bypass Road").length === 1 && by("Kadawatha Bypass Road").kind === "road" && by("Kadawatha Bypass Road").region === "Kadawatha, Gampaha District",
      "a road is a 'road', and a second piece of it in the same region is left out");
    t.assert(by("University of Moratuwa").kind === "university" && by("University of Moratuwa").region === "Katubedda-Kospelena Road, Kuduwamulla, Rawathawatta, Colombo District",
      "a university: its street and the places around it", by("University of Moratuwa").region);
    t.assert(by("Department of Building Economics").kind === "building", "building=yes reads as 'building'");
    t.assert(by("Gampaha District").kind === "county" && by("Gampaha District").region === "Western Province", "a boundary takes its type ('county')");
    t.assert(by("12 Galle Road") && by("12 Galle Road").region === "Colombo, Gampaha District", "an address without a name is named by number and street", JSON.stringify(by("12 Galle Road")));
    t.assert(by("Paris") && by("Paris").region === "Île-de-France, France" && by("Paris").countryCode === "fr", "outside Sri Lanka the country is named");
    t.assert(!by("Nowhere") && places.length === 7, "features without a position or a name are left out", places.length);
    t.assert(G.parsePhoton(null).length === 0 && G.parsePhoton({}).length === 0 && G.parsePhoton({ features: [null] }).length === 0, "answers that aren't feature collections give no places");

    // --- search -----------------------------------------------------------------
    const urls = [];
    sim.set("fetch", async (u) => {
      urls.push(u);
      return answer(SAMPLE);
    });
    const hit = await G.search("  Kadawatha ", { near });
    t.assert(hit.source === "photon" && hit.places.length === 7 && urls.length === 1 && /^https:\/\/photon\.komoot\.io\/api\/\?q=Kadawatha&/.test(urls[0]), "search asks Photon once, with the trimmed query", urls[0]);
    const short = await G.search("K");
    t.assert(short.places.length === 0 && urls.length === 1, "a one-letter query asks nobody");

    urls.length = 0;
    sim.set("fetch", async (u) => {
      urls.push(u);
      return /photon/.test(u) ? answer({}, false) : answer([NOMINATIM_ROW]);
    });
    const typing = await G.search("Gampaha").then(() => null, (e) => e);
    t.assert(typing && /503/.test(typing.message) && urls.length === 1, "search as you type (no fallback): Photon's error, and Nominatim isn't asked (its policy forbids typeahead)", typing && typing.message);
    urls.length = 0;
    const fb = await G.search("Gampaha", { fallback: true });
    t.assert(fb.source === "nominatim" && urls.length === 2 && /nominatim/.test(urls[1]) && /countrycodes=lk/.test(urls[1]), "a search the user asked for: Photon failing (HTTP 503), Nominatim answers, still in Sri Lanka", urls.join(" "));
    t.assert(fb.places[0].name === "Gampaha" && fb.places[0].region === "Gampaha District, Western Province" && fb.places[0].lat === 7.0925595, "Nominatim places get a region too (no postcode, no 'Sri Lanka')", JSON.stringify(fb.places[0]));

    urls.length = 0;
    sim.set("fetch", (u, opts) => {
      urls.push(u);
      return new Promise((_, reject) => opts.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
    });
    const ctrl = new AbortController();
    const pending = G.search("Negombo", { signal: ctrl.signal, fallback: true });
    ctrl.abort();
    const err = await pending.then(() => null, (e) => e);
    t.assert(err && err.name === "AbortError" && urls.length === 1, "a cancelled search rejects and asks nobody else", urls.length);
  },
};
