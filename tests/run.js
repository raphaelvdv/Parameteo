// Tests de Parameteo : node tests/run.js
// Charge index.html avec des réponses réseau simulées (tests/mock.js), vérifie les fonctions clés et l'interface,
// et range des captures dans tests/out/. Code de sortie 1 si un test échoue.
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const { chromium } = require("playwright");
const { install } = require("./mock");

const ROOT = path.join(__dirname, ".."), OUT = path.join(__dirname, "out"), CACHE = path.join(__dirname, ".cache");
fs.mkdirSync(OUT, { recursive: true });

// Copie de l'application avec un accès de test aux fonctions internes (le fichier publié n'est pas modifié)
const EXPOSE = ["scoreSpot", "analyzeSpot", "mergeSites", "parseIGC", "SP", "RULES", "kk7Key", "openFiche", "datasetOf", "thClass", "TH", "soarSpot", "camsHtml", "camFiche", "WC", "massifAt", "braParse", "braRiskAt", "renderBra", "rdClick", "BRA"];
function buildApp() {
  let s = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const end = s.lastIndexOf("})();", s.lastIndexOf("</script>"));
  if (end < 0) throw new Error("fin du script principal introuvable");
  s = s.slice(0, end) + `window.__T = { ${EXPOSE.join(", ")} };\n` + s.slice(end);
  const f = path.join(OUT, "app.html"); fs.writeFileSync(f, s); return "file://" + f;
}

// Leaflet en local (cdnjs n'est pas toujours joignable depuis l'environnement de test)
function leafletDir() {
  const dir = path.join(CACHE, "leaflet");
  if (fs.existsSync(path.join(dir, "leaflet.js"))) return dir;
  try {
    fs.mkdirSync(CACHE, { recursive: true });
    const tgz = execSync("npm pack leaflet@1.9.4 --silent", { cwd: CACHE }).toString().trim().split("\n").pop();
    execSync(`tar -xzf ${tgz} package/dist`, { cwd: CACHE });
    fs.renameSync(path.join(CACHE, "package", "dist"), dir); fs.rmSync(path.join(CACHE, "package"), { recursive: true, force: true }); fs.rmSync(path.join(CACHE, tgz));
    return dir;
  } catch (e) { console.warn("Leaflet indisponible, tests de carte ignorés :", e.message); return null; }
}

const results = [];
async function test(name, fn) {
  try { await fn(); results.push([true, name]); console.log("  ok  ", name); }
  catch (e) { results.push([false, name, e]); console.log("  ÉCHEC", name, "\n       ", e.message.split("\n")[0]); }
}
const assert = (c, m) => { if (!c) throw new Error(m); };

async function openPage(browser, url, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: opts.width || 1280, height: 900 }, colorScheme: opts.scheme || "light", deviceScaleFactor: 1 });
  const page = await ctx.newPage(), errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const calls = await install(page, { leafletDir: opts.leaflet });
  await page.goto(url + (opts.hash || "#voler"));
  await page.waitForTimeout(600);
  return { ctx, page, errors, calls };
}

async function search(page) {
  await page.evaluate(() => { document.getElementById("lat").value = "45.72"; document.getElementById("lon").value = "6.50"; document.getElementById("radius").value = "10"; });
  await page.click("#spotsBtn");
  await page.waitForFunction(() => document.querySelectorAll("#spotTbl tbody tr[data-row]").length > 0, null, { timeout: 30000 });
  await page.waitForFunction(() => !document.getElementById("spotsBtn").disabled, null, { timeout: 30000 });
}

(async () => {
  const url = buildApp(), leaflet = leafletDir(), browser = await chromium.launch();
  console.log("Parameteo : tests");

  for (const [scheme, width] of [["light", 1280], ["dark", 1280], ["light", 400]]) {
    await test(`chargement sans erreur (${scheme}, ${width} px)`, async () => {
      const { ctx, page, errors } = await openPage(browser, url, { scheme, width, leaflet });
      for (const tab of ["#situation", "#voler", "#rando"]) { await page.evaluate(h => { location.hash = h; }, tab); await page.waitForTimeout(300); }
      if (width <= 400) { const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth); assert(over <= 1, `défilement horizontal de ${over} px`); }
      assert(!errors.length, "erreurs : " + errors.join(" | "));
      await ctx.close();
    });
  }

  const { ctx, page, errors, calls } = await openPage(browser, url, { leaflet });

  await test("note déco : couleur du vent selon l'axe et la force", async () => {
    const out = await page.evaluate(() => {
      const { scoreSpot } = window.__T;
      const mk = (ori, dir, kmh, gust) => scoreSpot({ id: "x", name: "x", lat: 45.7, lon: 6.5, alt: 1500, ori },
        { wind: { dir, spd: kmh / 1.852 }, gust: gust / 1.852, rain: 0, spread: 8, low: 0, lowEff: 0, ceilZ: 2400, ceil0Z: 2500, exc: 2, wmax: 10, sun: null, z: 1500, top: null,
          a: { lfcI: null, cape: 0, cin: 0, cumulus: false }, diag: null, gap: 0 }, null);
      return [mk([180], 185, 12, 25).wc, mk([180], 270, 18, 30).wc, mk([180], 0, 22, 50).wc];
    });
    assert(JSON.stringify(out) === '["good","warn","bad"]', "obtenu " + JSON.stringify(out));
  });

  await test("cisaillement signalé sans changer la note thermique", async () => {
    const out = await page.evaluate(() => {
      const { scoreSpot, RULES } = window.__T, base = { wind: { dir: 180, spd: 5 }, gust: 5, rain: 0, spread: 8, low: 0, lowEff: 0, ceilZ: 2600, ceil0Z: 2700, exc: 1.5, wmax: 15, sun: null, z: 1500,
        a: { lfcI: null, cape: 0, cin: 0, cumulus: false }, diag: null, gap: 0 }, site = { id: "x", name: "x", lat: 45.7, lon: 6.5, alt: 1500, ori: [180] };
      const calm = scoreSpot(site, { ...base, top: { z: 2600, spd: 10, dir: 180, shear: 3 } }, null);
      const sh = scoreSpot(site, { ...base, top: { z: 2600, spd: 18, dir: 270, shear: RULES.aloft.shear + 5 } }, null);
      return { a: calm.T, b: sh.T, sh: sh.sh, calmSh: calm.sh };
    });
    assert(out.sh === true && out.calmSh === false, "drapeau de cisaillement " + JSON.stringify(out));
    assert(out.a === out.b, `note thermique modifiée (${out.a} → ${out.b})`);
  });

  await test("note soaring : force, axe de la pente, pluie, site interdit", async () => {
    const o = await page.evaluate(() => {
      const { scoreSpot } = window.__T, site = { id: "x", name: "x", lat: 45.7, lon: 6.5, alt: 1500, ori: [180] };
      const base = { gust: 28 / 1.852, rain: 0, spread: 8, low: 0, lowEff: 0, ceilZ: 1600, ceil0Z: 1700, exc: 0.3, wmax: 20, sun: null, z: 1500, top: null,
        ridge: { spd: 25, dir: 180 }, a: { lfcI: -1, cape: 0, cin: 0, cumulus: false }, diag: null, gap: 0 };
      const S = (dir, kmh, extra = {}, st = site) => scoreSpot(st, { ...base, wind: { dir, spd: kmh / 1.852 }, ...extra }, null);
      const ok = S(180, 22);
      return { ok: ok.S, okC: ok.sS, weak: S(180, 6).S, cross: S(270, 22).S, back: S(0, 22), rain: S(180, 22, { rain: 2 }).S, ffvl: S(180, 22, {}, { ...site, ffvl: { st: "interdit" } }).S,
        turb: S(180, 22, { ridge: { spd: 60, dir: 260 } }).S, strong: S(180, 33, { gust: 38 / 1.852 }).S };
    });
    assert(o.ok === 100 && o.okC === "good", "conditions idéales : " + JSON.stringify(o));
    assert(o.weak <= 20 && o.cross <= 20 && o.back.S <= 20, `vent faible / travers / arrière trop bien notés : ${o.weak}, ${o.cross}, ${o.back.S}`);
    assert(o.back.ws.some(x => /arrière/.test(x.t)), "raison « vent arrière » absente");
    assert(o.rain === 40 && o.ffvl === 0, `pluie ${o.rain} (attendu 40), interdit ${o.ffvl}`);
    assert(o.turb < o.ok && o.strong < o.ok && o.strong > 20, `flux perturbé ${o.turb}, vent fort ${o.strong}`);
  });

  await test("fusion des doublons : jamais entre deux fiches FFVL", async () => {
    const n = await page.evaluate(() => window.__T.mergeSites([
      { id: "a", kind: "takeoff", src: "FFVL", ffvl: {}, lat: 45.7150, lon: 6.4700, ori: [180], name: "Bisanne Sud" },
      { id: "b", kind: "takeoff", src: "FFVL", ffvl: {}, lat: 45.7170, lon: 6.4720, ori: [315], name: "Bisanne Nord-Ouest" },
      { id: "c", kind: "takeoff", src: "OSM", lat: 45.7151, lon: 6.4701, ori: [180], name: "Bisanne (OSM)" }]).length);
    assert(n === 2, `${n} sites après fusion (attendu 2)`);
  });

  await test("lecture IGC", async () => {
    const r = await page.evaluate(() => {
      const L = ["AXXX", "HFDTE070826"]; for (let k = 0; k < 40; k++) { const s = 36000 + k * 10, hh = String(Math.floor(s / 3600)).padStart(2, "0"), mm = String(Math.floor(s / 60) % 60).padStart(2, "0"), ss = String(s % 60).padStart(2, "0");
        L.push(`B${hh}${mm}${ss}4543200N00630000EA${String(1900 + k * 5).padStart(5, "0")}${String(1900 + k * 5).padStart(5, "0")}`); }
      const f = window.__T.parseIGC(L.join("\n")); return { date: f.date, n: f.fx.length, z: f.fx[39].z };
    });
    assert(r.date === "2026-08-07" && r.n === 40 && r.z === 2095, JSON.stringify(r));
  });

  await test("recherche des sites et classement", async () => {
    await search(page);
    const t = await page.evaluate(() => ({
      rows: document.querySelectorAll("#spotTbl tbody tr[data-row]").length,
      names: window.__T.SP.takeoffs.map(x => x.name),
      chips: document.querySelectorAll("#spotTbl .wfc").length,
      strips: document.querySelectorAll("#spotTbl .hstrip").length,
      cells: document.querySelectorAll("#spotTbl .hstrip i").length,
      aloft: document.querySelectorAll("#spotTbl .wft").length,
      pins: window.__T.SP.takeoffs.filter(x => x.marker && x.res && x.res.wind).map(x => { const e = x.marker.getElement(); return {
        wind: Math.round(x.res.wind.spd * 1.852), lab: e.querySelector(".dkw") && e.querySelector(".dkw").textContent, txt: e.textContent.replace(/[☀☁]/g, ""),
        arrow: !!e.querySelector("svg g[transform^=rotate]"), ori: e.querySelectorAll('svg path[fill="var(--good)"]').length, nOri: new Set(x.ori).size }; }),
      slope: document.querySelectorAll('#map .leaflet-marker-icon svg[style*="transform-origin:20px 4px"]').length }));
    assert(t.pins.length, "aucun marqueur de déco");
    assert(t.pins.every(p => p.arrow && +p.lab === p.wind && p.txt === String(p.wind)), "marqueur : flèche et vent du déco attendus, sans note : " + JSON.stringify(t.pins[0]));
    assert(t.pins.every(p => p.ori === p.nOri), "orientations du déco absentes de la rose : " + JSON.stringify(t.pins.map(p => [p.ori, p.nOri])));
    assert(t.slope === 0, "flèche de pente IGN encore affichée sur la carte");
    assert(t.rows >= 4, `${t.rows} lignes`);
    assert(t.names.some(n => /Bisanne.*Sud/i.test(n)) && t.names.some(n => /Bisanne.*Nord/i.test(n)), "Bisanne Sud et Nord-Ouest attendus : " + t.names.join(", "));
    assert(t.chips === t.rows, `pastilles de vent ${t.chips}/${t.rows}`);
    assert(t.strips === t.rows && t.cells >= t.rows * 5, `frises ${t.strips}/${t.rows}, ${t.cells} cases`);
    assert(t.aloft > 0, "aucun vent au plafond affiché");
  });

  await test("fiche : frise horaire cliquable", async () => {
    assert(leaflet, "Leaflet indisponible");
    await page.click("#spotTbl tbody tr[data-row]");
    await page.waitForSelector("#ficheBody .hgrid");
    const before = await page.evaluate(() => window.__T.SP.hour);
    const target = await page.evaluate(() => [...document.querySelectorAll("#ficheBody [data-sethour]")].map(b => +b.dataset.sethour).find(k => k !== window.__T.SP.hour));
    await page.click(`#ficheBody [data-sethour="${target}"]`);
    await page.waitForSelector(`#ficheBody .hh.on[data-sethour="${target}"]`);
    const after = await page.evaluate(() => ({ h: window.__T.SP.hour, sel: document.getElementById("spotHour").value }));
    assert(after.h === target && +after.sel === target && before !== target, JSON.stringify({ before, target, after }));
    await page.screenshot({ path: path.join(OUT, "fiche.png"), fullPage: false });
  });

  await test("fiche : comparaison des modèles", async () => {
    assert(leaflet, "Leaflet indisponible");
    await page.click("#ficheBody [data-cmpmod]");
    await page.waitForSelector("#mcmp .mtab", { timeout: 20000 });
    const r = await page.evaluate(() => ({ rows: document.querySelectorAll("#mcmp .mtab tbody tr").length, errs: document.querySelectorAll("#mcmp .mtab td[colspan]").length, verdict: document.querySelector("#mcmp .why li")?.textContent }));
    assert(r.rows === 3 && r.errs === 0, JSON.stringify(r));
    assert(/Modèles (divergents|concordants)/.test(r.verdict || ""), "verdict : " + r.verdict);
    assert(calls.om.some(u => /models=meteofrance_arpege_europe/.test(u)) && calls.om.some(u => /models=icon_seamless/.test(u)), "appels ARPEGE / ICON absents");
    const n = calls.om.length; await page.click("#ficheBody [data-cmpmod], #mcmp").catch(() => {}); // une seconde demande passe par le cache
    assert(calls.om.length === n, "requêtes Open-Meteo répétées malgré le cache");
    await page.locator("#fiche").screenshot({ path: path.join(OUT, "fiche-modeles.png") });
  });

  await test("calque kk7 : saison, moment et paramètre src", async () => {
    assert(leaflet, "Leaflet indisponible");
    const key = await page.evaluate(() => window.__T.kk7Key());
    assert(/^thermals_(jan|apr|jul|oct)_(04|07|10)$/.test(key), "clé " + key);
    await page.evaluate(() => { const { SP } = window.__T; SP.kk7.addTo(SP.map); });
    await page.waitForTimeout(800);
    assert(calls.kk7.length > 0, "aucune tuile kk7 demandée");
    assert(calls.kk7.every(u => u.includes(`/tiles/${key}/`) && /\?src=/.test(u)), "adresse : " + calls.kk7[0]);
    assert(calls.kk7.length <= 40, `${calls.kk7.length} tuiles : préchargement ?`);
    const n = await page.evaluate(() => document.querySelectorAll(".leaflet-control-attribution a[href*='kk7']").length);
    assert(n > 0, "attribution kk7 absente");
  });

  await test("prévision des thermiques sur la carte", async () => {
    assert(leaflet, "Leaflet indisponible");
    const cls = await page.evaluate(() => { const f = window.__T.thClass; return [f(null, 1, 0), f(200, 1, 0), f(800, 1, 0), f(800, 0.3, 0), f(2000, 1.5, 0), f(2000, 1.5, 1)]; });
    assert(JSON.stringify(cls) === "[0,0,2,1,4,0]", "classes " + JSON.stringify(cls));
    await page.evaluate(() => { const { SP } = window.__T, sel = document.getElementById("spotHour"), k = SP.times.findIndex(t => t.slice(11, 13) === "14");
      sel.value = k; sel.dispatchEvent(new Event("change")); SP.map.setView([45.72, 6.5], 11); });
    await page.waitForFunction(() => /14:00/.test(document.querySelector(".thleg .thmsg")?.textContent || ""), null, { timeout: 20000 });
    await page.waitForFunction(() => /mailles/.test(document.querySelector(".thleg .thmsg")?.textContent || ""), null, { timeout: 20000 });
    const r = await page.evaluate(() => ({ leg: document.querySelector(".thleg .thmsg").textContent, cells: document.querySelectorAll(".leaflet-overlay-pane path").length, labels: document.querySelectorAll(".thlab").length }));
    const n = +(r.leg.match(/(\d+) mailles/) || [])[1];
    assert(n > 0 && n <= 64, "mailles : " + r.leg);
    assert(r.cells > 0 && r.labels > 0, JSON.stringify(r));
    const light = calls.om.filter(u => /temperature_400hPa/.test(u) && !/temperature_300hPa/.test(u));
    assert(light.length > 0, "requête légère absente");
    const before = calls.om.length; await page.evaluate(() => { const { SP } = window.__T; SP.map.panBy([5, 0]); }); await page.waitForTimeout(1200);
    assert(calls.om.length === before, `${calls.om.length - before} requêtes en plus pour un petit déplacement (cache)`);
    await page.locator("#map").screenshot({ path: path.join(OUT, "carte-thermiques.png") });
  });

  await test("carte agrandie : largeur de la page, hauteur de l'écran, plein écran", async () => {
    const r = await page.evaluate(() => { const m = document.getElementById("map").getBoundingClientRect(), sd = document.getElementById("spotsSide").getBoundingClientRect(); return { w: m.width + sd.width, h: m.height, vw: innerWidth, vh: innerHeight }; });
    assert(r.w >= r.vw - 120 && Math.abs(r.h - (r.vh - 24)) <= 2, "carte trop petite : " + JSON.stringify(r));
    await page.click("#mapMax");
    const f = await page.evaluate(() => { const m = document.getElementById("map").getBoundingClientRect(); return { pos: getComputedStyle(document.getElementById("spotsGrid")).position, top: m.top, h: m.height, vh: innerHeight }; });
    assert(f.pos === "fixed" && f.top <= 9 && f.h >= f.vh - 18, "plein écran : " + JSON.stringify(f));
    await page.keyboard.press("Escape");
    assert(await page.evaluate(() => !document.getElementById("spotsGrid").classList.contains("map-max")), "Échap ne quitte pas le plein écran");
  });

  await test("classement soaring : bouton, tri, fiche, mémorisation", async () => {
    await page.click('#rankMode [data-mode="soar"]');
    const t = await page.evaluate(() => ({ th: document.getElementById("th2").textContent, pressed: document.querySelector('#rankMode [data-mode="soar"]').getAttribute("aria-pressed"),
      ls: localStorage.getItem("emagramme-rank"), shown: [...document.querySelectorAll("#spotTbl tbody tr[data-row]")].map(r => +r.cells[1].textContent),
      want: [...document.querySelectorAll("#spotTbl tbody tr[data-row]")].map(r => window.__T.SP.takeoffs.find(x => x.id === r.dataset.row).sc.S) }));
    assert(t.th === "Soar." && t.pressed === "true" && t.ls === "soar", JSON.stringify(t));
    assert(JSON.stringify(t.shown) === JSON.stringify(t.want), "notes affichées ≠ notes soaring");
    assert(t.want.every((v, k) => !k || t.want[k - 1] >= v), "classement non trié par note soaring : " + t.want.join(","));
    await page.locator("#spotsSide").screenshot({ path: path.join(OUT, "classement-soaring.png") });
    await page.click("#spotTbl tbody tr[data-row]");
    await page.waitForSelector("#ficheBody .hgrid");
    const f = await page.evaluate(() => ({ sec: /Soaring \(vol de pente\)/.test(document.getElementById("ficheBody").textContent), row: [...document.querySelectorAll("#ficheBody .hgrid .hl")].map(e => e.textContent) }));
    assert(f.sec && f.row.includes("Soaring"), JSON.stringify(f));
    await page.click("#ficheBack");
    await page.click('#rankMode [data-mode="therm"]');
    assert(await page.evaluate(() => document.getElementById("th2").textContent) === "Therm.", "retour au classement thermique");
  });

  await test("webcams : images FFVL directes, webcam-hd intégrées, vignettes Windy proches, image de jour, lien fournisseur", async () => {
    const h = await page.evaluate(() => window.__T.camsHtml({ cams: ["https://cam.example.org/webcam.jpg?x=1", "https://www.webcam-hd.com/page"] }));
    assert(/<img[^>]+cam\.example\.org\/webcam\.jpg\?x=1&amp;t=/.test(h) && (h.match(/<img/g) || []).length === 1, "image FFVL directe attendue (une seule) : " + h);
    const w = await page.evaluate(() => window.__T.camsHtml({ cams: ["http://m.webcam-hd.com/st_francois_longchamp/", "https://app.webcam-hd.com/ste-foy-tarentaise/plan-bois", "https://www.lessaisies.com/webcams.html",
      "https://www.skaping.com/grandlac/revard", "https://www.skaping.com/", "http://tignes.roundshot.com/toviere"] }));
    const fr = [...w.matchAll(/<iframe src="([^"]+)"/g)].map(m => m[1]);
    assert(JSON.stringify(fr) === JSON.stringify(["https://app.webcam-hd.com/st_francois_longchamp", "https://app.webcam-hd.com/ste-foy-tarentaise/plan-bois", "https://www.skaping.com/grandlac/revard", "https://tignes.roundshot.com/toviere/"]), "cadres dans la fiche : " + JSON.stringify(fr));
    const o = await openPage(browser, url, { leaflet });
    await o.page.evaluate(() => { localStorage.setItem("emagramme-windy-key", "cle-de-test"); }); await o.page.reload(); await o.page.waitForTimeout(500);
    await search(o.page);
    await o.page.waitForFunction(() => window.__T.WC.list.length === 3, null, { timeout: 10000 });
    await o.page.evaluate(() => window.__T.openFiche(window.__T.SP.takeoffs.find(t => /Bisanne.*Sud/i.test(t.name)).id));
    await o.page.waitForSelector("#ficheBody .camth");
    const th = await o.page.evaluate(() => [...document.querySelectorAll("#ficheBody .camth")].map(b => b.dataset.cam));
    assert(th.includes("101") && !th.includes("103"), "vignettes proches : " + th.join(","));
    await o.page.click('#ficheBody .camth[data-cam="101"]');
    await o.page.waitForSelector("#ficheBody .cam-whd iframe");
    const f = await o.page.evaluate(() => ({ src: document.querySelector("#ficheBody .cam-whd iframe").getAttribute("src"), prov: [...document.querySelectorAll("#ficheBody a.btn")].map(a => a.href) }));
    assert(f.src === "https://app.webcam-hd.com/bisanne" && f.prov.some(u => /webcam-hd\.com/.test(u)), "fiche webcam (fournisseur en cadre) : " + JSON.stringify(f));
    await o.page.click("#ficheBody [data-cv]");
    const v = await o.page.evaluate(() => ({ open: document.getElementById("camView").open, src: document.querySelector("#cvB iframe") && document.querySelector("#cvB iframe").getAttribute("src"), t: document.getElementById("cvT").textContent }));
    assert(v.open && v.src === "https://app.webcam-hd.com/bisanne" && v.t === "Bisanne sommet", "visionneuse plein écran : " + JSON.stringify(v));
    await o.page.screenshot({ path: path.join(OUT, "webcam-plein-ecran.png") });
    await o.page.click("#cvX");
    assert(await o.page.evaluate(() => !document.getElementById("camView").open && !document.getElementById("cvB").innerHTML), "visionneuse non refermée");
    const n = await o.page.evaluate(() => { const T = window.__T, d = document.createElement("div"); d.innerHTML = T.camFiche(T.WC.list.find(w => w.id === 102)); const e = d.querySelector(".cam-img");
      const full = document.createElement("div"); full.innerHTML = T.camFiche(T.WC.list.find(w => w.id === 103));
      return { src: e && e.getAttribute("src"), txt: d.textContent, full: full.querySelector(".cam-img").getAttribute("src"), fullCls: full.querySelector(".cam-img").className }; });
    assert(/102d\/preview/.test(n.src) && /nuit/.test(n.txt), "de nuit, l'image de jour est attendue : " + JSON.stringify(n));
    assert(/103\/full/.test(n.full) && !/small/.test(n.fullCls), "pleine résolution si la clé la fournit : " + JSON.stringify(n));
    assert(!o.errors.length, o.errors.join(" | "));
    await o.page.locator("#spotsSide").screenshot({ path: path.join(OUT, "webcam-fiche.png") });
    await o.ctx.close();
  });

  await test("ski de rando : massif du lieu, lecture du bulletin d'avalanche (exemple officiel)", async () => {
    const xml = fs.readFileSync(path.join(__dirname, "fixtures", "bra-exemple.xml"), "utf8");
    const o = await page.evaluate(x => { const { massifAt, braParse, braRiskAt } = window.__T, B = braParse(x), m = (a, b) => { const r = massifAt(a, b); return [r.id, r.far]; };
      return { bis: m(45.72, 6.50), cham: m(45.92, 6.87), lyon: m(45.76, 4.84), fr: m(42.50, 2.04),
        B: { r1: B.r1, r2: B.r2, e2: B.e2, alt: B.alt, max: B.max, asp: B.aspects.join(","), snow: B.snow.levels.length, limN: B.snow.limN, fresh: B.fresh.days.length, met: B.meteo.rows.length, hist: B.hist.length, j2: B.j2, stab: !!B.stab, qual: !!B.qual },
        hi: braRiskAt(B, 2500).r, lo: braRiskAt(B, 1800).r, none: braParse("<message>Pas de bulletin</message>").none }; }, xml);
    assert(o.bis[0] === 5 && !o.bis[1] && o.cham[0] === 3 && o.lyon[1] === true && o.fr[0] === 73, "massifs : " + JSON.stringify(o));
    assert(JSON.stringify(o.B) === JSON.stringify({ r1: 2, r2: 3, e2: 2, alt: 2100, max: 3, asp: "NE,S,NW", snow: 3, limN: 1600, fresh: 6, met: 4, hist: 1, j2: 2, stab: true, qual: true }), "bulletin lu : " + JSON.stringify(o.B));
    assert(o.hi === 3 && o.lo === 2 && o.none === true, "risque selon l'altitude / hors saison : " + JSON.stringify(o));
  });

  await test("ski de rando : onglet, bulletin avec clé, carte des pentes, point touché, sans clé, hors saison, hors massif", async () => {
    const o = await openPage(browser, url, { leaflet, hash: "#situation" });
    const at = async (la, lo) => { await o.page.evaluate(([a, b]) => { document.getElementById("lat").value = a; document.getElementById("lon").value = b; }, [la, lo]); };
    await at("45.72", "6.50"); await o.page.click("#tab-rando"); await o.page.waitForTimeout(400);
    const nk = await o.page.evaluate(() => ({ h: document.getElementById("bra-h").textContent, link: [...document.querySelectorAll("#braBody a")].map(a => a.href) }));
    assert(/Beaufortain/.test(nk.h) && nk.link.includes("https://meteofrance.com/meteo-montagne/beaufortain"), "sans clé : " + JSON.stringify(nk));
    assert(o.calls.wmts.includes("GEOGRAPHICALGRIDSYSTEMS.SLOPES.MOUNTAIN") && o.calls.wmts.includes("GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2"), "tuiles IGN : " + [...new Set(o.calls.wmts)].join(","));
    assert(!o.calls.bra.length, "aucune requête de bulletin sans clé");
    await o.page.evaluate(() => { localStorage.setItem("emagramme-mf-key", "cle-de-test"); }); await o.page.reload(); await o.page.waitForTimeout(500);
    await at("45.72", "6.50"); await o.page.evaluate(() => window.__T.renderBra());
    await o.page.waitForSelector("#braBody .bra-grid", { timeout: 10000 });
    const b = await o.page.evaluate(() => ({ max: document.querySelector(".bra-top .bra-lvl").textContent, split: document.querySelector(".bra-split").textContent.replace(/\s+/g, " "),
      bad: document.querySelectorAll('.bra-rose path[fill="var(--sc-bad)"]').length, tables: document.querySelectorAll(".bra-data table").length, fs: document.querySelectorAll(".bra-fs > div").length,
      old: !!document.querySelector("#braBody .msg.err"), active: document.getElementById("tab-rando").getAttribute("aria-selected") }));
    assert(b.active === "true" && b.max === "3" && /Au-dessus de 2100 m 3 Marqué puis 2/.test(b.split) && b.bad === 3 && b.tables === 2 && b.fs === 6 && !b.old, "bulletin affiché : " + JSON.stringify(b));
    assert(o.calls.bra.includes("5:xml"), "requête du bulletin du Beaufortain : " + o.calls.bra.join(","));
    await o.page.evaluate(() => window.__T.rdClick(45.72, 6.50));
    await o.page.waitForSelector("#rdPoint dl");
    const pt = await o.page.evaluate(() => document.getElementById("rdPoint").textContent.replace(/\s+/g, " "));
    assert(/Altitude ?2612 m/.test(pt) && /Pente ?27°/.test(pt) && /Exposition ?S \(180°\)/.test(pt) && /au-dessus de 2100 m 3 Marqué/.test(pt) && /citée parmi les pentes les plus dangereuses/.test(pt), "point touché : " + pt);
    await o.page.locator("#bra").screenshot({ path: path.join(OUT, "rando-bulletin.png") });
    await o.page.locator("#rdCarte").screenshot({ path: path.join(OUT, "rando-carte.png") });
    await o.page.click("#braPdf"); await o.page.waitForTimeout(400);
    assert(o.calls.bra.includes("5:pdf"), "PDF demandé avec la clé : " + o.calls.bra.join(","));
    await at("45.62", "6.06"); await o.page.evaluate(() => window.__T.renderBra()); await o.page.waitForTimeout(300);
    const hs = await o.page.evaluate(() => document.getElementById("braBody").textContent);
    assert(/Pas de bulletin en cours/.test(hs) && /Bauges/.test(await o.page.textContent("#bra-h")), "hors saison : " + hs);
    await at("45.76", "4.84"); await o.page.evaluate(() => window.__T.renderBra()); await o.page.waitForTimeout(200);
    assert(/Hors des massifs/.test(await o.page.textContent("#bra-h")), "hors massif");
    await at("45.72", "6.50"); await o.page.evaluate(() => window.__T.renderBra()); await o.page.waitForSelector("#braBody .bra-grid");
    await o.page.setViewportSize({ width: 400, height: 800 }); await o.page.waitForTimeout(300);
    const over = await o.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert(over <= 1, `défilement horizontal de ${over} px à 400 px`);
    await o.page.locator("#bra").screenshot({ path: path.join(OUT, "rando-bulletin-400.png") });
    assert(!o.errors.length, o.errors.join(" | "));
    await o.ctx.close();
  });
  await test("aucune erreur JavaScript pendant le parcours", async () => { assert(!errors.length, errors.join(" | ")); });
  await ctx.close();

  // Captures du classement : clair, sombre, téléphone
  for (const [scheme, width] of [["light", 1280], ["dark", 1280], ["light", 400]]) {
    await test(`capture du classement (${scheme}, ${width} px)`, async () => {
      const o = await openPage(browser, url, { scheme, width, leaflet });
      await search(o.page);
      if (width <= 400) { const over = await o.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth); assert(over <= 1, `défilement horizontal de ${over} px`); }
      await o.page.locator("#spotsList").screenshot({ path: path.join(OUT, `classement-${scheme}-${width}.png`) });
      assert(!o.errors.length, o.errors.join(" | "));
      await o.ctx.close();
    });
  }

  await browser.close();
  const bad = results.filter(r => !r[0]);
  console.log(`\n${results.length - bad.length}/${results.length} tests réussis. Captures : tests/out/`);
  process.exit(bad.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
