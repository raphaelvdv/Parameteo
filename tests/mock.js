// Réponses simulées des services appelés par Parameteo (aucun appel réseau réel pendant les tests).
const fs = require("fs");
const path = require("path");

const LEVELS = [1000, 975, 950, 925, 900, 850, 800, 700, 600, 500, 400, 300, 250, 200, 150, 100];
const ELEV = 1400; // altitude du point de grille du modèle (m)
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==", "base64");

const zOfP = p => 44330.8 * (1 - Math.pow(p / 1013.25, 0.190263));
const pOfZ = z => 1013.25 * Math.pow(1 - 2.25577e-5 * z, 5.25588);
const tFree = z => 14 - 7.5 * Math.min(z, 3000) / 1000 - 6.5 * Math.max(0, z - 3000) / 1000;
const pad = n => String(n).padStart(2, "0");

// Prévision horaire sur 2 jours à partir d'aujourd'hui, profil simple et reproductible.
// Le modèle change légèrement le profil pour que la comparaison des modèles ait quelque chose à montrer.
function forecast(lat, lon, model) {
  const now = new Date(), times = [];
  for (let d = 0; d < 2; d++) for (let h = 0; h < 24; h++) {
    const t = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + d, h));
    times.push(`${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}T${pad(h)}:00`);
  }
  const warm = model === "meteofrance_arpege_europe" ? 2 : 0, windAdd = model === "icon_seamless" ? 8 : 0;
  const H = { time: times }, put = (k, f) => { H[k] = times.map((t, i) => f(+t.slice(11, 13), i)); };
  const day = h => Math.max(0, Math.sin(Math.PI * (h - 8) / 12)); // 0 la nuit, 1 vers 14 h
  put("temperature_2m", h => +(tFree(ELEV) + warm + 6 * day(h) - 2).toFixed(1));
  put("dew_point_2m", h => +(tFree(ELEV) - 6).toFixed(1));
  put("surface_pressure", () => +pOfZ(ELEV).toFixed(1));
  put("pressure_msl", () => 1018);
  put("wind_speed_10m", () => 4 + windAdd / 2);
  put("wind_direction_10m", () => 220);
  put("wind_gusts_10m", () => 10 + windAdd);
  put("precipitation", () => 0);
  put("cloud_cover_low", () => 10);
  put("cloud_cover", () => 15);
  put("cloud_cover_mid", () => 5);
  put("cloud_cover_high", () => 20);
  put("snow_depth", () => 0);
  for (const L of LEVELS) {
    const z = zOfP(L);
    put(`geopotential_height_${L}hPa`, () => Math.round(z));
    put(`temperature_${L}hPa`, h => +(tFree(z) + warm + (z < ELEV + 800 ? 3 * day(h) * (1 - (z - ELEV) / 800) : 0)).toFixed(1));
    put(`relative_humidity_${L}hPa`, () => z < 3000 ? 55 : 35);
    put(`wind_speed_${L}hPa`, () => +(5 + z / 1000 * 4 + windAdd).toFixed(1));
    put(`wind_direction_${L}hPa`, () => (z > 2500 ? 260 : 240));
  }
  return { latitude: lat, longitude: lon, elevation: ELEV, utc_offset_seconds: 0, timezone: "GMT", hourly: H };
}

// Altitude IGN simulée : pente régulière de ~27° qui descend vers le sud
const ign = (lat, lon) => Math.round(1500 + (lat - 45.70) * 111200 * 0.5);

async function install(page, opts = {}) {
  const calls = { om: [], kk7: [], wmts: [], bra: [] };
  const leaflet = opts.leafletDir;
  await page.route("**/*", async route => {
    const url = route.request().url(), u = new URL(url);
    const json = (o, status = 200) => route.fulfill({ status, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(o) });
    if (u.protocol === "file:" || u.protocol === "data:") return route.continue();
    if (u.hostname === "cdnjs.cloudflare.com" && /leaflet/.test(u.pathname)) {
      const f = leaflet && path.join(leaflet, path.basename(u.pathname));
      if (f && fs.existsSync(f)) return route.fulfill({ status: 200, contentType: f.endsWith(".css") ? "text/css" : "application/javascript", body: fs.readFileSync(f) });
      return route.abort();
    }
    if (u.hostname === "api.open-meteo.com" && u.pathname === "/v1/forecast") {
      calls.om.push(url);
      const lats = (u.searchParams.get("latitude") || "").split(",").map(Number), lons = (u.searchParams.get("longitude") || "").split(",").map(Number);
      const model = u.searchParams.get("models"), out = lats.map((la, k) => forecast(la, lons[k], model));
      return json(out.length === 1 ? out[0] : out);
    }
    if (u.hostname === "api.open-meteo.com" && u.pathname === "/v1/elevation") {
      const n = (u.searchParams.get("latitude") || "").split(",").length; return json({ elevation: Array(n).fill(ELEV) });
    }
    if (u.hostname === "geocoding-api.open-meteo.com") return json({ results: [{ name: "Beaufort", latitude: 45.72, longitude: 6.5, admin1: "Auvergne-Rhône-Alpes", country_code: "FR", country: "France" }] });
    if (u.hostname === "www.data.gouv.fr" || u.hostname === "static.data.gouv.fr") {
      if (url.includes("4375c95d")) return json(JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "terrains.json"), "utf8")));
      return json([]);
    }
    if (u.hostname === "data.geopf.fr" && u.pathname === "/wmts") { calls.wmts.push(u.searchParams.get("LAYER")); return route.fulfill({ status: 200, contentType: "image/png", body: PNG }); }
    if (u.hostname === "public-api.meteofrance.fr" && u.pathname.startsWith("/public/DPBRA/v1/massif/BRA")) {
      if (!route.request().headers()["apikey"]) return json({ code: "900902", message: "Missing Credentials", description: "Invalid Credentials" }, 401);
      const id = +u.searchParams.get("id-massif"); calls.bra.push(id + ":" + u.searchParams.get("format"));
      if (id === 4) return route.fulfill({ status: 404, body: "" }); // Bauges : pas de bulletin (hors saison)
      if (u.searchParams.get("format") === "pdf") return route.fulfill({ status: 200, contentType: "application/pdf", headers: { "access-control-allow-origin": "*" }, body: "%PDF-1.4 simulé" });
      const day = k => { const d = new Date(Date.now() + k * 864e5); return d.toISOString().slice(0, 10); };
      const xml = fs.readFileSync(path.join(__dirname, "fixtures", "bra-exemple.xml"), "utf8").replace('ID="8" MASSIF="Belledonne"', `ID="${id}" MASSIF="MASSIF ${id}"`)
        .replace(/2023-10-28/g, day(2)).replace(/2023-10-27/g, day(1)).replace(/2023-10-26/g, day(0)).replace(/2023-10-2[0-5]/g, day(-3));
      return route.fulfill({ status: 200, contentType: "application/xml", headers: { "access-control-allow-origin": "*" }, body: xml });
    }
    if (u.hostname === "data.geopf.fr") {
      const la = (u.searchParams.get("lat") || "").split("|").map(Number), lo = (u.searchParams.get("lon") || "").split("|").map(Number);
      return json({ elevations: la.map((a, k) => ign(a, lo[k])) });
    }
    if (u.hostname === "api.windy.com" && u.pathname.startsWith("/webcams/api/v3/webcams")) {
      if (!route.request().headers()["x-windy-api-key"]) return json({ message: "Unauthorized" }, 401);
      const img = (k, sz) => `https://images-webcams.windy.com/${k}/${sz}.jpg`, cam = (id, lat, lon, title, upd, opt = {}) => ({ webcamId: id, title, status: "active", lastUpdatedOn: upd,
        location: { latitude: lat, longitude: lon, city: "Hauteluce" }, images: { current: { thumbnail: img(id, "thumb"), preview: img(id, "preview"), ...(opt.full ? { full: img(id, "full") } : {}) }, daylight: { thumbnail: img(id + "d", "thumb"), preview: img(id + "d", "preview") } },
        urls: { detail: `https://www.windy.com/webcams/${id}`, provider: opt.provider || null }, player: {} });
      const night = new Date(), noon = new Date(); night.setUTCHours(1, 0, 0, 0); noon.setUTCHours(11, 30, 0, 0);
      return json({ webcams: [cam(101, 45.7165, 6.4715, "Bisanne sommet", noon.toISOString(), { provider: "https://www.webcam-hd.com/bisanne" }),
        cam(102, 45.7300, 6.4900, "Les Saisies nuit", night.toISOString(), {}), cam(103, 45.9, 6.9, "Loin", noon.toISOString(), { full: true })] });
    }
    if (/webcam-hd\.com$|skaping\.com$|roundshot\.com$/.test(u.hostname)) return route.fulfill({ status: 200, contentType: "text/html", body: "<body style='margin:0;background:#123;color:#fff;font:20px sans-serif'>Webcam simulée</body>" });
    if (u.hostname === "images-webcams.windy.com" || u.hostname === "cam.example.org") return route.fulfill({ status: 200, contentType: "image/png", body: PNG });
    if (u.hostname === "api.pioupiou.fr") return json({ data: [] });
    if (/overpass/.test(u.hostname)) return json({ elements: [] });
    if (u.hostname === "geo.api.gouv.fr") return json([{ code: "73001", codeDepartement: "73" }]);
    if (u.hostname === "thermal.kk7.ch") { calls.kk7.push(url); return route.fulfill({ status: 200, contentType: "image/png", body: PNG }); }
    if (/tile|arcgisonline|opentopomap/.test(u.hostname)) return route.fulfill({ status: 200, contentType: "image/png", body: PNG });
    if (/fonts\.(googleapis|gstatic)\.com/.test(u.hostname)) return route.fulfill({ status: 200, contentType: "text/css", body: "" });
    return route.abort();
  });
  return calls;
}

module.exports = { install, forecast, LEVELS, ELEV };
