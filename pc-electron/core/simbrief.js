// SimBrief import (public fetcher, no API key). Same mapping as the Android SimBrief.parse.
const MAX_POINTS = 150;

function thin(all, max) {
  const n = all.length; if (n <= max) return all;
  const out = []; for (let i = 0; i < max; i++) out.push(all[Math.round(i * (n - 1) / (max - 1))]); return out;
}

const cleanProc = v => String(v || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);

function parse(j) {
  const p = { error: "", callsign: "", dep: "", arr: "", depRwy: "", arrRwy: "", model: "", cruise: "", route: "", sid: "", star: "", points: [] };
  try {
    const st = (j.fetch && j.fetch.status) || "";
    if (st && !String(st).toLowerCase().startsWith("success")) {
      const l = String(st).toLowerCase();
      p.error = /user|pilot|id/.test(l) ? "user" : "noplan"; if (/no flight|no plan/.test(l)) p.error = "noplan"; return p;
    }
    const o = j.origin, d = j.destination, g = j.general || {}, a = j.atc || {}, ac = j.aircraft || {};
    if (!o || !d) { p.error = "noplan"; return p; }
    p.dep = String(o.icao_code || "").toUpperCase(); p.arr = String(d.icao_code || "").toUpperCase();
    p.depRwy = String(o.plan_rwy || "").toUpperCase(); p.arrRwy = String(d.plan_rwy || "").toUpperCase();
    p.callsign = String(a.callsign || "").toUpperCase();
    if (!p.callsign) p.callsign = (String(g.icao_airline || "") + String(g.flight_number || "")).toUpperCase();
    p.cruise = String(g.initial_altitude || ""); p.route = String(g.route || "");
    p.sid = cleanProc(g.sid_ident); p.star = cleanProc(g.star_ident);
    p.model = String(ac.icaocode || "").toUpperCase(); p.reg = String(ac.reg || "").toUpperCase();
    if (!p.dep || !p.arr) { p.error = "noplan"; return p; }
    let fx = j.navlog && j.navlog.fix; if (fx && !Array.isArray(fx)) fx = [fx];
    const all = [];
    // fixes flagged is_sid_star: before the first enroute fix = SID ("S"), after the last one = STAR ("A")
    const list = fx || [], isProc = f => String(f.is_sid_star || "0") === "1" && f.type !== "apt";
    let first = -1, last = -1;
    list.forEach((f, i) => { if (f.type !== "apt" && String(f.is_sid_star || "0") !== "1") { if (first < 0) first = i; last = i; } });
    list.forEach((f, i) => {
      const la = parseFloat(f.pos_lat), lo = parseFloat(f.pos_long);
      if (!Number.isFinite(la) || !Number.isFinite(lo)) return;
      const flag = isProc(f) ? (first < 0 ? (i < list.length / 2 ? "S" : "A") : i < first ? "S" : i > last ? "A" : "") : "";
      all.push([la, lo, parseInt(f.altitude_feet) || 0, String(f.ident || ""), flag]);
    });
    p.points = thin(all, MAX_POINTS);
  } catch (e) { p.error = "bad"; }
  return p;
}

async function fetchPlan(userOrId, fetchFn = fetch) {
  const u = String(userOrId || "").trim();
  if (!u) return { error: "user" };
  const q = /^\d+$/.test(u) ? "userid=" + u : "username=" + encodeURIComponent(u);
  try {
    const r = await fetchFn("https://www.simbrief.com/api/xml.fetcher.php?" + q + "&json=1");
    return parse(await r.json());
  } catch (e) { return { error: "net" }; }
}

module.exports = { parse, fetchPlan, thin };
