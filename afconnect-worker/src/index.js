import { parseMetar, wxSig, nextLetter } from "./atis.js";
import { distSeg, runwayEnds } from "./taxi.js";
import { groundFor } from "./botground.js";
import { hear as botHear, mkBot, advance as botAdvance, posOf as botPos, planOf as botPlan, statusOf as botStatus, MAX_BOTS, perf as botPerf } from "./bots.js";
import BOTS_HTML from "./aibots.js";
import { fetchGraph, diag as taxiDiag, nearest, startFor, noUturn, exitAhead, exitInfo, exitsAhead, noBackRunway, holdNode, holdNodes, pickHold, route as taxiRoute, legs as taxiLegs, spokenName, dist as gDist } from "./taxi.js";
// Community backend for the Abflug Android client (v1.5.0) on Cloudflare Workers.
// All state lives in one Durable Object (in memory, TTL-based).
import ATC_HTML from "./atc.js";
import MAP_HTML from "./map.js";
import MANAGER_HTML from "./manager.js";
import PLAYERS_HTML from "./players.js";
import TRAIN_HTML from "./train.js";
import EVENTS_HTML from "./events.js";
import REPLAY_HTML from "./replay.js";
import LOGBOOK_HTML from "./logbook.js";
import FRIENDS_HTML from "./friends.js";
const ROUTE_MAX = 200;   // SimBrief route points kept per flight
const TTL_MS = 60_000;
const ASSIGN_TTL_MS = 12 * 3600_000;
const TOWER_TTL_MS = 120_000;   // an airport expires this long after its owner's page last refreshed it (the page sends a heartbeat every 45 s)
const MAX_TOWERS = 50;
// Positions of one airport: key = ICAO (TWR, kept for old towers) or ICAO_GND / _APP / _CTR.
// A claimed position (the page sends a `holder` id + heartbeat) is freed POS_TTL_MS after the last heartbeat.
const ROLE_COOLDOWN_MS = 120_000;
const POS_TTL_MS = 120_000;
const POS_NAMES = ["GND", "TWR", "APP", "CTR", "ALL"];   // ALL = the airport owner working every role at once (one record, does not occupy the other slots)
const HANDOFF_TTL_MS = 120_000, PEND_TTL_MS = 120_000;
const POS_SPOKEN = { GND: "ground", TWR: "tower", APP: "approach", CTR: "center" };
// Which positions can answer each request when staffed (next one up covers the one below it).
const COVER = { clearance: ["GND", "TWR", "ALL"], pushback: ["GND", "TWR", "ALL"], taxi: ["GND", "TWR", "ALL"], takeoff: ["TWR", "ALL"], land: ["TWR", "ALL"], climb: ["APP", "TWR", "CTR", "ALL"], descent: ["APP", "TWR", "CTR", "ALL"] };
const parseTowerName = s => {
  const m = /^([A-Z0-9]{2,8}?)(?:_(GND|TWR|APP|CTR|ALL))?$/.exec(String(s || "").trim().toUpperCase());
  if (!m) return null;
  const pos = m[2] || "APT";   // plain ICAO = the airport itself (symbol, ATIS); roles are ICAO_GND / _TWR / _APP / _CTR
  return { apt: m[1], pos, name: pos === "APT" ? m[1] : m[1] + "_" + pos };
};
// short public id for a holder id (ids themselves are secrets: they are what proves you own a role)
const hid = h => { let x = 2166136261; for (const ch of String(h || "")) x = Math.imul(x ^ ch.charCodeAt(0), 16777619) >>> 0; return x.toString(36).slice(0, 6); };
const MAX_TRAFFIC = 500;
const TIMEOUT_MS = 5 * 60_000;           // crash or landing without clearance: first time that day
const TIMEOUT_REPEAT_MS = 5 * 60_000;    // repeated the same (UTC) day (same as the first: 5 min)
// Unauthorised actions: taxi / altitude = 1 penalty point; runway / landing = 1 violation. Both counters reset daily (UTC).
// 10 penalties = 5 min timeout, 3 violations = 15 min timeout (counter restarts at 0 after the timeout).
const VIOL_PTS = { taxi: 1, alt: 3 };
// Reputation score (replaces penalties/violations/timeouts): starts at 500, 0..1000, one star per 200 points. Manual punishments (timeout/ban) stay in /players.
const REP_START = 500, REP_MAX = 1000;
const REP_VIOL = { taxi: 5, alt: 5, runway: 20, landing: 40 };   // actions without clearance
const REP = { flight: 15, takeoff: 5, landing: 10, gw: 1, ops: 2, crash: 100, midair: 100, atcMidair: 50, atcSep: 10 };
const starsOf = p => Math.max(0, Math.min(5, Math.floor(((p && Number.isFinite(p.rep) ? p.rep : REP_START)) / 200)));
const WARN_DEFAULT = 2;   // warnings per UTC day before penalties/violations count (public section)
const PEN_LIMIT = 10, VIO_LIMIT = 3, PEN_TIMEOUT_MS = 5 * 60_000, VIO_TIMEOUT_MS = 15 * 60_000;
const DEM_STAT = { 1: "lv_twr", 2: "lv_app", 3: "app_s" };   // stat that is lost (grade drops one level) when an ATC causes a mid-air collision
// Controller grades: everyone starts at Ground (DEL/GND); Network members have every role. Stats never go down, so grades never drop.
const ROLE_GRADE = { GND: 0, TWR: 1, APP: 2, CTR: 3, ALL: 0 };
const GRADE_NAMES = ["Trainee", "Junior", "Senior", "Chief"];   // controller grades (progress only; roles are not locked while GATE.on is false)
// Tower and Approach unlock by reaching training level 10 (lv_twr / lv_app, one session without strikes-out or collision); Center keeps the Approach-time requirement
const TRAIN_LV = 10;
const GRADE_REQ = [null, { lv_twr: TRAIN_LV }, { lv_app: TRAIN_LV }, { app_s: 30 * 3600 }];
const OLD_GRADE_REQ = [null, { atc_s: 3 * 3600, gw: 50 }, { atc_s: 10 * 3600, ops: 50 }];   // only to grandfather controllers who already earned a grade
const PILOT_GRADES = [["Captain", 100 * 3600, 100], ["Commercial", 25 * 3600, 25], ["Private", 5 * 3600, 5], ["Student", 0, 0]];
// Role gate by controller grade: OFF = everyone can take every role. Grades, training and progress keep working; set on:true to lock roles again.
export const GATE = { on: false };
export const TEST = { skipGrades: false, warnLimit: null };   // tests turn the role gate off
function atcGrade(p) { if (p && Number.isInteger(p.gov)) return p.gov; let g = 0; while (g < 3) { const r = GRADE_REQ[g + 1]; if (!p || Object.keys(r).some(k => (p[k] || 0) < r[k])) break; g++; } return g; }
// shoulder board: 1-4 stripes = Student/Private/Commercial/Captain (hours + flights)
function stripesOf(p) { const f = p ? p.flight_s || 0 : 0, n = p ? p.flights || 0 : 0, i = PILOT_GRADES.findIndex(x => f >= x[1] && n >= x[2]); return PILOT_GRADES.length - (i < 0 ? PILOT_GRADES.length - 1 : i); }
function pilotGrade(p) { const f = p ? p.flight_s || 0 : 0, n = p ? p.flights || 0 : 0; return (PILOT_GRADES.find(x => f >= x[1] && n >= x[2]) || PILOT_GRADES[3])[0]; }
// Training mode (/train): the session runs in the browser; one result report per session earns CAPPED real credit.
const TRAIN = { MIN_S: 120, MAX_S: 7200, FACTOR: 0.5, DAY_ATC_S: 3600, CAP: { atc_s: 5 * 3600, app_s: 15 * 3600, ops: 25 }, DAY_OPS: 15, MIN_HANDLED: 3, MIN_OPS_HANDLED: 5, PER_HANDLED_S: 20 };
const CRASH_SHOW_MS = 10 * 60_000;     // the X stays on the maps this long
const CRASH_LOCK_MS = 30 * 60_000, TIMEOUT_VIOL_MS = 5 * 60_000;   // crash/mid-air = 30 min out; a controller can time a pilot out up to 5 min after a no-clearance action
const HARD_LANDING_FPM = -1500;        // landing_fpm at or below this = crash
const TA_COOLDOWN_MS = 30_000;         // per viewer + other aircraft
const RA_REPEAT_MS = 8_000;           // an RA is repeated this often while it lasts
const TA_MIN_GS = 60;                  // both aircraft must be airborne-fast

// The Android app refuses callsigns starting with "ATC_". Controllers can use
// "ATC-SBBR", "ATC SBBR" or "TWR-SBBR" instead; we present them as "ATC_SBBR".
const normCallsign = cs => {
  if (typeof cs !== "string") return cs;
  const m = cs.trim().match(/^(?:ATC|TWR|TOWER)[-_ .]+([A-Za-z0-9]{2,8})$/i);
  return m ? "ATC_" + m[1].toUpperCase() : cs;
};

// How the Android app decides to draw a tower (TrafficClassification.detectControlTower):
// callsign contains "ATC_" AND (airplane_model is a 3-4 char airport code OR airplane_livery is a function name).
const towerFields = cs => {
  const m = /^ATC_([A-Z0-9]+)(?:_(?:GND|TWR|APP|CTR|ALL))?$/.exec(cs || "");
  if (!m) return null;
  return { airplane_model: /^[A-Z0-9]{3,4}$/.test(m[1]) ? m[1] : "", airplane_livery: "TOWER", livery: "TOWER" };
};

const pick = (d, ...names) => {
  for (const n of names) if (d && d[n] !== undefined && d[n] !== null && d[n] !== "") return d[n];
  return undefined;
};
const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });

// A virtual tower is listed to every player as an aircraft the app classifies as a tower.
function towerAircraft(t, distance) {
  const callsign = "ATC_" + t.name;
  let h = 2166136261;
  for (const ch of callsign) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return {
    icao_address: "7" + h.toString(16).padStart(8, "0").slice(0, 5).toUpperCase(),
    callsign, latitude: t.latitude, longitude: t.longitude,
    altitude_ft: t.altitude_ft, altitude: t.altitude_ft, heading_true: 0, track: 0,
    ground_speed: 0, velocity_knots: 0, vertical_speed_ft_min: 0, vertical_speed: 0,
    squawk: "0000", squawk_code: "0000", ...towerFields(callsign),
    timestamp: Math.floor(Date.now() / 1000), assigned_squawk: null, virtual_tower: true, member: !!t.member,
    position: t.pos || "TWR", airport: t.apt || t.name, claimed: !!t.holder, freq: t.freq || "",
    distance_miles: Math.round(distance * 10) / 10,
  };
}

async function keyIcao(key) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return [...new Uint8Array(h)].slice(0, 3).map(b => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}
function haversineMi(lat1, lon1, lat2, lon2) {
  const r = 3958.8, rad = Math.PI / 180;
  const dp = (lat2 - lat1) * rad, dl = (lon2 - lon1) * rad;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dl / 2) ** 2;
  return 2 * r * Math.asin(Math.sqrt(a));
}


// ---- TA/RA: is aircraft b a threat to aircraft a? Null or {level:"ta"|"ra", dz_cpa, clock, rel_alt_ft, vs_trend, range_nm, tau_s} ----
// RA (resolution advisory) = the same conflict but tighter: closest approach within 25 s, < 0.5 nm, < 600 ft (relaxed 12 s, 0.25 nm, 400 ft).
// Normal: closest approach within 40 s, < 1.0 nm, < 1000 ft vertical. Relaxed (either plane near its airport): 20 s, 0.4 nm, 600 ft.
// Formation flying (relative speed < 20 kt) and diverging traffic never alert.
function computeTA(a, b) {
  const n = v => { const x = Number(v); return v === null || v === undefined || v === "" || !Number.isFinite(x) ? null : x; };
  const A = { la: n(a.latitude), lo: n(a.longitude), h: n(a.heading_true), g: n(a.ground_speed), z: n(a.altitude_ft), v: n(a.vertical_speed_ft_min) ?? 0 };
  const B = { la: n(b.latitude), lo: n(b.longitude), h: n(b.heading_true), g: n(b.ground_speed), z: n(b.altitude_ft), v: n(b.vertical_speed_ft_min) ?? 0 };
  for (const o of [A, B]) if (o.la === null || o.lo === null || o.h === null || o.g === null || o.z === null) return null;
  if (A.g < TA_MIN_GS || B.g < TA_MIN_GS) return null;
  const rad = Math.PI / 180, relaxed = a.terminal === true || b.terminal === true;
  const x = (B.lo - A.lo) * 60 * Math.cos((A.la + B.la) / 2 * rad), y = (B.la - A.la) * 60;   // nm, b relative to a
  const rvx = (B.g * Math.sin(B.h * rad) - A.g * Math.sin(A.h * rad)) / 3600;                  // nm/s
  const rvy = (B.g * Math.cos(B.h * rad) - A.g * Math.cos(A.h * rad)) / 3600;
  const v2 = rvx * rvx + rvy * rvy;
  if (Math.sqrt(v2) * 3600 < 20) return null;
  const dot = x * rvx + y * rvy;
  if (dot >= 0) return null;
  const t = -dot / v2;
  if (t > (relaxed ? 20 : 40)) return null;
  const miss = Math.hypot(x + rvx * t, y + rvy * t);
  if (miss > (relaxed ? 0.4 : 1.0)) return null;
  const dz = B.z - A.z, dzCpa = dz + (B.v - A.v) / 60 * t, dzAt = Math.abs(dzCpa);
  if (dzAt > (relaxed ? 600 : 1000) || Math.abs(dz) > (relaxed ? 1000 : 1500)) return null;
  const rel = ((Math.atan2(x, y) / rad - A.h) % 360 + 360) % 360;
  let clock = Math.round(rel / 30); if (clock === 0) clock = 12;
  const ra = t <= (relaxed ? 12 : 25) && miss <= (relaxed ? 0.25 : 0.5) && dzAt <= (relaxed ? 400 : 600);
  return { level: ra ? "ra" : "ta", dz_cpa: dzCpa, clock, rel_alt_ft: Math.round(dz / 100) * 100, vs_trend: B.v > 300 ? 1 : B.v < -300 ? -1 : 0, range_nm: Math.round(Math.hypot(x, y) * 10) / 10, tau_s: Math.round(t) };
}

// ---- Traffic information (below a TA): converging or close traffic worth a call. Null or {clock, range, rel_alt_ft, dir, vs}. Whatever computeTA already flags is left to the TA/RA.
// Called when within 10 nm and 2000 ft, or on course to pass within 3 nm / 2000 ft in under 90 s.
function trafficInfo(a, b) {
  const n = v => { const x = Number(v); return v === null || v === undefined || v === "" || !Number.isFinite(x) ? null : x; };
  const A = { la: n(a.latitude), lo: n(a.longitude), h: n(a.heading_true), g: n(a.ground_speed), z: n(a.altitude_ft), v: n(a.vertical_speed_ft_min) ?? 0 };
  const B = { la: n(b.latitude), lo: n(b.longitude), h: n(b.heading_true), g: n(b.ground_speed), z: n(b.altitude_ft), v: n(b.vertical_speed_ft_min) ?? 0 };
  for (const o of [A, B]) if (o.la === null || o.lo === null || o.h === null || o.g === null || o.z === null) return null;
  if (A.g < TA_MIN_GS || B.g < TA_MIN_GS || computeTA(a, b)) return null;
  const rad = Math.PI / 180;
  const x = (B.lo - A.lo) * 60 * Math.cos((A.la + B.la) / 2 * rad), y = (B.la - A.la) * 60, range = Math.hypot(x, y), dz = B.z - A.z;
  if (range > 12 || Math.abs(dz) > 2500) return null;
  const rvx = (B.g * Math.sin(B.h * rad) - A.g * Math.sin(A.h * rad)) / 3600, rvy = (B.g * Math.cos(B.h * rad) - A.g * Math.cos(A.h * rad)) / 3600, v2 = rvx * rvx + rvy * rvy;
  if (Math.sqrt(v2) * 3600 < 20) return null;
  const dot = x * rvx + y * rvy;
  if (dot >= 0) return null;   // diverging
  const t = -dot / v2, miss = Math.hypot(x + rvx * t, y + rvy * t), dzCpa = Math.abs(dz + (B.v - A.v) / 60 * t);
  if (t > 90 || miss > 3 || dzCpa > 2000) return null;
  const rel = ((Math.atan2(x, y) / rad - A.h) % 360 + 360) % 360;
  let clock = Math.round(rel / 30); if (clock === 0) clock = 12;
  const dh = ((B.h - A.h) % 360 + 360) % 360, dir = dh > 135 && dh < 225 ? "opp" : (dh <= 45 || dh >= 315) ? "same" : Math.sin(dh * rad) > 0 ? "lr" : "rl";
  return { clock, range: Math.max(1, Math.round(range)), rel_alt_ft: Math.round(dz / 100) * 100, dir, vs: B.v > 300 ? 1 : B.v < -300 ? -1 : 0 };
}

// ---- ILS frame of a runway: position relative to the threshold. along = nm before the threshold on the approach side, cross = nm right of the extended centre line (flying inbound).
// ils = {thr:{lat,lon}, hdg (true), mv (true - magnetic runway heading), elev (ft), rwy}
function ilsPos(ils, la, lo) {
  const rad = Math.PI / 180, H = ils.hdg * rad, dx = (lo - ils.thr.lon) * 60 * Math.cos(ils.thr.lat * rad), dy = (la - ils.thr.lat) * 60;
  return { along: -(dx * Math.sin(H) + dy * Math.cos(H)), cross: dx * Math.cos(H) - dy * Math.sin(H) };
}
const n180 = a => { a = ((a % 360) + 360) % 360; return a > 180 ? a - 360 : a; };

// ---- SID / STAR: the pilot's plan fields `sid` / `star`, else taken from the route text (first / last token, e.g. AMVU5A ... DOTK1A; a leading DCT means no SID)
const PROC_RE = /^[A-Z]{3,6}\d[A-Z]?$/;
const cleanProc = v => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
function procOf(plan) {
  plan = plan || {};
  let sid = cleanProc(plan.sid), star = cleanProc(plan.star);
  if (!sid || !star) {
    const t = String(plan.flightplan_route || "").toUpperCase().split(/\s+/).filter(Boolean);
    if (t.length >= 2) {
      if (!sid && t[0] !== "DCT" && PROC_RE.test(t[0])) sid = t[0];
      if (!star && PROC_RE.test(t[t.length - 1]) && t[t.length - 1] !== sid) star = t[t.length - 1];
    }
  }
  return { sid, star };
}
TEST.procOf = procOf;
// nm still to fly along the stored route (from the aircraft to the route's last point); null without a usable route
function routeToGo(c, p, wpi) {
  const pts = c && c.route && c.route.points;
  if (!pts || pts.length < 2 || !Number.isFinite(wpi)) return null;
  const la = Number(p.latitude), lo = Number(p.longitude);
  if (!Number.isFinite(la) || !Number.isFinite(lo)) return null;
  const hav = (a, b, c2, d) => haversineMi(a, b, c2, d) * 0.868976;
  const i = Math.max(0, Math.min(pts.length - 1, wpi));
  let sum = hav(la, lo, pts[i][0], pts[i][1]);
  for (let k = i; k + 1 < pts.length; k++) sum += hav(pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1]);
  return sum;
}
TEST.routeToGo = routeToGo;

// ---- Auto-ATC (basic clearances for pilots when no human controller covers the airport) ----
// Newest released app versions: bump when a new APK / PC build is published; clients older than this show an update notice.
const FR_MAX = 100, FR_PENDING_MAX = 30, FR_BLOCK_MAX = 100;   // friends: per account
const LOG_MAX = 200, LOG_MERGE_MS = 60_000;   // logbook: newest flights kept per account; touchdown then airborne again within this = same flight (touch-and-go, bounce)
const FLIGHT_MIN_AIR_S = 180;   // airborne at least 3 min, then touchdown (no crash) = flight completed
const LATEST = { android: "1.4.1", pc: "2.4.1" };
const REQ_TYPES = ["clearance", "pushback", "taxi", "takeoff", "land", "climb", "descent", "mayday", "mayday_cancel"];
const MAYDAY_MS = 30 * 60_000, MAYDAY_NEAR_MI = 30;
const REQ_LOCK_MS = { takeoff: 90_000, land: 120_000 };
const TOWER_COVER_MI = 8;   // a human tower this close to the aircraft (or named like its airport) takes the request
// radio frequency "118.300" (118.000-136.975), "" when empty/invalid
const normFreq = v => { const m = /^(\d{3})\.(\d{1,3})$/.exec(String(v ?? "").trim()); if (!m) return ""; const f = m[1] + "." + m[2].padEnd(3, "0"); const n = Number(f); return n >= 118 && n <= 136.975 ? f : ""; };
// heard when either side is untuned ("all") or both are on the same frequency
const tunedTo = (a, b) => !a || !b || a === b;
const fqPick = (str, types) => { const m = {}; for (const kv of String(str || "").split(";")) { const [k, v] = kv.split("="); if (k && v && /^\d{3}\.\d{1,3}$/.test(v)) m[k] = v; } for (const t of types) if (m[t]) return m[t]; return ""; };
const PHRASE = {
  en: {
    clearance: (dest, r, sq, init, q, sid) => `Startup approved, cleared ${dest ? "to " + dest + ", " : ""}${sid ? "via " + sid + " departure, " : ""}flight planned route${r ? ", departure runway " + r : ""}${init ? ", initial climb " + init : ""}, squawk ${sq}${q ? ", QNH " + q : ""}`,
    wind: w => `Wind ${w}`, qnh: q => `QNH ${q}`, noSpd: "No ATC speed restrictions", spd: k => `Reduce speed to ${k} knots`,
    tod: (a, q, r) => `Descend to ${a}${q ? ", QNH " + q : ""}${r ? ", expect ILS runway " + r : ""}`,
    todVia: (s, a, q, r) => `Descend via STAR ${s} to ${a}${q ? ", QNH " + q : ""}${r ? ", expect ILS runway " + r : ""}`,
    climbVia: (s, a) => `Climb via SID ${s} to ${altSay(a)}`,
    taxiClr: "Taxi to the holding point",
    taxi: r => r ? `Taxi to holding point runway ${r}` : "Taxi to the holding point",
    pushback: (r, f) => `Startup and pushback approved${f ? ", facing " + f : ""}${r ? ", expect runway " + r : ""}`,
    direct: f => `Proceed direct ${f}`, expectRwy: r => `Expect runway ${r}`,
    gTaxiOut: (r, via) => `Taxi to holding point runway ${r}${via ? " via " + via : ""}`,
    gTaxiGate: (g, via) => `Taxi to ${g ? "gate " + g : "the gate"}${via ? " via " + via : ""}`,
    gHold: (via, r) => `${via ? "Taxi via " + via + ", hold" : "Hold"} short of runway ${r}`,
    gVia: via => `Taxi via ${via}`,
    gCross: r => `cross runway ${r}`, gGive: cs => `give way to ${cs}`, gWord: "Runway", gVacate: "vacate via",
    takeoff: (r, w) => cap1((w ? `Wind ${w}, ` : "") + (r ? `runway ${r}, cleared for takeoff` : "cleared for takeoff")),
    land: (r, w) => cap1((w ? `Wind ${w}, ` : "") + (r ? `runway ${r}, cleared to land` : "cleared to land")),
    busyTakeoff: (r, n, why) => `Hold position, runway ${r} occupied${why ? " by " + ({ dep: "departing traffic", land: "landing traffic", emerg: "emergency traffic" }[why] || "traffic") : ""}, number ${n}`,
    busyLand: (r, n, why) => `Runway ${r} occupied${why ? " by " + ({ dep: "departing traffic", land: "landing traffic", emerg: "emergency traffic" }[why] || "traffic") : ""}, number ${n}, extend and request again`,
    lineUp: (r, mi) => `Runway ${r}, line up and wait${mi ? ", landing traffic " + mi + " miles final" : ""}`,
    traffic: (ty, i) => `Traffic, ${ty || "traffic"}, ${i.clock} o'clock, ${i.range} miles, ${{ opp: "opposite direction", same: "same direction", lr: "crossing left to right", rl: "crossing right to left" }[i.dir]}, ${Math.abs(i.rel_alt_ft) < 300 ? "same altitude" : Math.abs(i.rel_alt_ft) + " feet " + (i.rel_alt_ft > 0 ? "above" : "below")}${i.vs ? (i.vs > 0 ? ", climbing" : ", descending") : ""}`,
    vec: (d, h, a) => `Turn ${d === "L" ? "left" : "right"} heading ${h}${a ? ", descend to " + a : ""}, report established`,
    clearIls: r => `Cleared ILS approach runway ${r}, report established`,
    seq: (n, t, g) => `Number ${n}, follow ${t}, ${g} miles ahead`,
    confirm: t => `Confirm: ${t}`, confAlt: a => `Confirm cleared altitude ${a}`,
    unable: { climb: "Roger, maintain present altitude, advise ready to climb", tod: "Roger, maintain present altitude, advise ready to descend", spd: "Roger, speed at your discretion", dir: "Roger, say intentions" },
    climb: a => `Climb to ${altSay(a)}`, descent: a => `Descend to ${altSay(a)}`,
    mayday: "Roger Mayday, say intentions",
    maydayNear: (cs, mi) => `Mayday traffic, ${cs} declared an emergency ${mi} miles from you, keep clear`,
    maydayEnd: "Mayday cancelled",
    departure: f => `Contact departure${f ? " " + f : ""}`,
    approach: f => `Contact approach${f ? " " + f : ""}`,
    tower: f => `Contact tower${f ? " " + f : ""}`,
    welcome: (a, f) => `Welcome to ${a}${f ? ", contact ground " + f : ""}`,
    goAround: r => `Go around, runway ${r} occupied`,
    vTaxi: "Hold position, you are not cleared to taxi",
    vRunway: r => `Hold position, you are on ${r ? "runway " + r : "the runway"} without clearance, vacate`,
    vLand: r => `Landing without clearance${r ? " on runway " + r : ""}, vacate the runway`,
    vacate: (side, twy, n) => n >= 3 ? "I need you to clear the runway now" : (n === 2 ? "Please vacate" : "Vacate") + (side ? " " + { L: "left", R: "right" }[side] : " the runway") + (twy ? " via " + twy : ""),
    crossR: r => r ? `Cross runway ${r}` : "Cross the runway",
    cleared: "Cleared",
  },
  pt: {
    clearance: (dest, r, sq, init, q, sid) => `Partida autorizada, autorizado${dest ? " para " + dest : ""}${sid ? " via " + sid : ""}, rota do plano de voo${r ? ", pista de saída " + r : ""}${init ? ", subida inicial " + init : ""}, código ${sq}${q ? ", QNH " + q : ""}`,
    wind: w => `Vento ${w}`, qnh: q => `QNH ${q}`, noSpd: "Sem restrição de velocidade do ATC", spd: k => `Reduza a velocidade para ${k} nós`,
    tod: (a, q, r) => `Desça para ${a}${q ? ", QNH " + q : ""}${r ? ", espere ILS pista " + r : ""}`,
    todVia: (s, a, q, r) => `Desça via STAR ${s} para ${a}${q ? ", QNH " + q : ""}${r ? ", espere ILS pista " + r : ""}`,
    climbVia: (s, a) => `Suba via SID ${s} para ${a >= TRANS_ALT ? altSay(a) : a + " pés"}`,
    taxiClr: "Táxi para o ponto de espera",
    taxi: r => r ? `Táxi para o ponto de espera da pista ${r}` : "Táxi para o ponto de espera",
    pushback: (r, f) => `Partida e pushback autorizados${f ? ", de frente para " + f : ""}${r ? ", espere a pista " + r : ""}`,
    direct: f => `Proceda direto a ${f}`, expectRwy: r => `Espere a pista ${r}`,
    gTaxiOut: (r, via) => `Táxi para o ponto de espera da pista ${r}${via ? " via " + via : ""}`,
    gTaxiGate: (g, via) => `Táxi para ${g ? "o portão " + g : "o portão"}${via ? " via " + via : ""}`,
    gHold: (via, r) => `${via ? "Táxi via " + via + ", aguarde" : "Aguarde"} antes da pista ${r}`,
    gVia: via => `Táxi via ${via}`,
    gCross: r => `cruze a pista ${r}`, gGive: cs => `dê passagem a ${cs}`, gWord: "Pista", gVacate: "livre via",
    takeoff: (r, w) => cap1((w ? `Vento ${w}, ` : "") + (r ? `pista ${r}, autorizado a decolar` : "autorizado a decolar")),
    land: (r, w) => cap1((w ? `Vento ${w}, ` : "") + (r ? `pista ${r}, autorizado a pousar` : "autorizado a pousar")),
    busyTakeoff: (r, n, why) => `Aguarde na posição, pista ${r} ocupada${why ? " por " + ({ dep: "tráfego em decolagem", land: "tráfego em pouso", emerg: "tráfego em emergência" }[why] || "tráfego") : ""}, número ${n}`,
    busyLand: (r, n, why) => `Pista ${r} ocupada${why ? " por " + ({ dep: "tráfego em decolagem", land: "tráfego em pouso", emerg: "tráfego em emergência" }[why] || "tráfego") : ""}, número ${n}, prolongue e solicite novamente`,
    lineUp: (r, mi) => `Pista ${r}, entre e aguarde${mi ? ", tráfego em final a " + mi + " milhas" : ""}`,
    traffic: (ty, i) => `Tráfego, ${ty || "tráfego"}, ${i.clock} horas, ${i.range} milhas, ${{ opp: "sentido oposto", same: "mesmo sentido", lr: "cruzando da esquerda para a direita", rl: "cruzando da direita para a esquerda" }[i.dir]}, ${Math.abs(i.rel_alt_ft) < 300 ? "mesma altitude" : Math.abs(i.rel_alt_ft) + " pés " + (i.rel_alt_ft > 0 ? "acima" : "abaixo")}${i.vs ? (i.vs > 0 ? ", subindo" : ", descendo") : ""}`,
    vec: (d, h, a) => `Vire à ${d === "L" ? "esquerda" : "direita"} proa ${h}${a ? ", desça para " + a : ""}, informe estabelecido`,
    clearIls: r => `Autorizado aproximação ILS pista ${r}, informe estabelecido`,
    seq: (n, t, g) => `Número ${n}, siga ${t}, ${g} milhas à frente`,
    confirm: t => `Confirme: ${t}`, confAlt: a => `Confirme altitude autorizada ${a}`,
    unable: { climb: "Recebido, mantenha altitude atual, informe pronto para subir", tod: "Recebido, mantenha altitude atual, informe pronto para descer", spd: "Recebido, velocidade a seu critério", dir: "Recebido, informe intenções" },
    climb: a => `Suba para ${a >= TRANS_ALT ? altSay(a) : a + " pés"}`, descent: a => `Desça para ${a >= TRANS_ALT ? altSay(a) : a + " pés"}`,
    mayday: "Mayday recebido, informe intenções",
    maydayNear: (cs, mi) => `Tráfego em Mayday, ${cs} declarou emergência a ${mi} milhas, mantenha-se afastado`,
    maydayEnd: "Mayday cancelado",
    departure: f => `Contate a saída${f ? " " + f : ""}`,
    approach: f => `Contate a aproximação${f ? " " + f : ""}`,
    tower: f => `Contate a torre${f ? " " + f : ""}`,
    welcome: (a, f) => `Bem-vindo a ${a}${f ? ", contate o solo " + f : ""}`,
    goAround: r => `Arremeta, pista ${r} ocupada`,
    vTaxi: "Aguarde na posição, você não está autorizado a taxiar",
    vRunway: r => `Aguarde na posição, você está ${r ? "na pista " + r : "na pista"} sem autorização, desocupe`,
    vLand: r => `Pouso sem autorização${r ? " na pista " + r : ""}, desocupe a pista`,
    vacate: (side, twy, n) => n >= 3 ? "Preciso que você livre a pista agora" : (n === 2 ? "Por favor, livre a pista" : "Livre a pista") + (side ? " à " + { L: "esquerda", R: "direita" }[side] : "") + (twy ? " via " + twy : ""),
    crossR: r => r ? `Cruze a pista ${r}` : "Cruze a pista",
    cleared: "Autorizado",
  },
};
const REQ_LABEL = { clearance: "clearance", pushback: "pushback", taxi: "taxi", takeoff: "takeoff", land: "landing", climb: "climb", descent: "descent" };
// "100"/"FL100" = flight level, "5000"/"5000ft" = feet (numbers below 1000 are flight levels); returns feet or 0
const parseAlt = v => { const t = String(v ?? "").trim().toUpperCase().replace(/\s+/g, ""); const m = /^(FL)?(\d{1,5})(FT)?$/.exec(t); if (!m) return 0; let n = Number(m[2]); if (m[1] || (!m[3] && n < 1000)) n *= 100; return n >= 500 && n <= 60000 ? n : 0; };
const TRANS_ALT = 5000;
const pad3 = n => String(Math.round(n)).padStart(3, "0");
const cap1 = t => t.charAt(0).toUpperCase() + t.slice(1);
// "230 degrees 4 knots" / "variable 3 knots" / "calm" / with gusts, from parseMetar().wind; "" when unknown
const windSay = (w, lang) => { if (!w || !w.wind) return ""; const x = w.wind, pt = lang === "pt"; if (!x.spd) return pt ? "calmo" : "calm"; const g = x.gst && x.gst > x.spd ? (pt ? ", rajadas " : " gusting ") + x.gst : ""; return (x.dir === null ? (pt ? "variável" : "variable") : pad3(x.dir || 360) + (pt ? " graus" : " degrees")) + " " + x.spd + (pt ? " nós" : " knots") + g; };
const FACE = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"], FACE_PT = ["norte", "nordeste", "leste", "sudeste", "sul", "sudoeste", "oeste", "noroeste"];
const faceSay = (rwy, lang) => { const n = /^(\d{1,2})/.exec(rwy || ""); if (!n) return ""; return (lang === "pt" ? FACE_PT : FACE)[Math.round((Number(n[1]) * 10 % 360) / 45) % 8]; };
const altSay = ft => ft >= TRANS_ALT ? "FL" + String(Math.round(ft / 100)).padStart(3, "0") : ft + " feet";
const cleanRunway = v => {
  const m = /^(\d{1,2})([LRC]?)$/.exec(String(v || "").toUpperCase().replace(/\s/g, ""));
  if (!m) return "";
  const n = Number(m[1]);
  return n >= 1 && n <= 36 ? String(n).padStart(2, "0") + m[2] : "";
};

// opposite end of a runway: 29L <-> 11R
const oppRunway = r => { const m = /^(\d\d)([LRC]?)$/.exec(r); if (!m) return r; const n = ((Number(m[1]) + 17) % 36) + 1; return String(n).padStart(2, "0") + ({ L: "R", R: "L", C: "C", "": "" })[m[2]]; };
const spokenRwy = r => String(r || "").replace(/^(\d)(?=\D|$)/, "0$1");
const rwyKey = (apt, r) => (apt || "?") + "/" + [r, oppRunway(r)].sort()[0];
const CLR_MS = { cross: 5 * 60_000, taxi: 30 * 60_000, takeoff: 10 * 60_000, land: 15 * 60_000 };   // how long a clearance given by a controller stays valid
const GRACE_MS = 20_000, VIOL_SHOW_MS = 30_000, VIOL_RENEW_MS = 20_000, MAX_VIOL = 100;
const PUSH_MS = 3000;
const VOICE_TTL_MS = 5 * 60 * 1000, VOICE_MAX_CLIPS = 120, VOICE_MAX_B64 = 250_000, VOICE_LISTEN_MS = 60_000;
const up =v => String(v || "").trim().toUpperCase();

// Hash of the caller's IP (never stored or sent in clear); used to keep one person from opening many airports with fresh browser ids.
const pid = pk => pk.startsWith("a:") ? pk : "k:" + hid(pk) + hid(pk + "x");
const ipTag = request => { const ip = request.headers.get("CF-Connecting-IP"); return ip ? "ip" + hid(ip) + hid(ip + "x") : ""; };
// Sections: "net" (ATC Network members), "casual" (clearances are suggestions, no penalties) and "expert" (default, all rules). Separate worlds, like the network.
const secOf = x => (x && x.sec) || (x && x.member ? "net" : "expert");
const reqSec = request => request.headers.get("X-Sec") || (request.headers.get("X-Member") === "1" ? "net" : "expert");
function modeFlag() { return "expert"; }   // casual/expert split removed: one public section
// Group code: Worker var GROUP_CODE; clients send it as X-Group header (or ?group=). The Hub only ever sees X-Member 1/0, never the code.
function memberFlag(request, env, url) {
  const gc = String(env.GROUP_CODE || "").trim();
  const got = String(request.headers.get("X-Group") || url.searchParams.get("group") || "").trim();
  return !!gc && got === gc;
}

// ATC credential: Worker var ATC_CODES (comma separated, each "CODE" or "CODE=Name"), issued by the network management to controllers.
// Only meaningful for group members. X-Atc to the Hub: "1" valid, "0" invalid/missing, "n" no codes configured (rule off).
function atcFlag(request, env, url, member) {
  const codes = String(env.ATC_CODES || "").split(",").map(s => s.split("=")[0].trim()).filter(Boolean);
  if (!codes.length) return "n";
  const got = String(request.headers.get("X-Atc") || url.searchParams.get("atc") || "").trim();
  return member && got && codes.includes(got) ? "1" : "0";
}
// Manager: Worker var MANAGER_CODES (comma separated). A manager can generate/revoke ATC credentials from /manager. X-Mgr to the Hub: "1"/"0".
function mgrFlag(request, env, url) {
  const codes = String(env.MANAGER_CODES || "").split(",").map(s => s.trim()).filter(Boolean);
  const got = String(request.headers.get("X-Manager") || url.searchParams.get("manager") || "").trim();
  return codes.length && got && codes.includes(got) ? "1" : "0";
}
function atcName(request, env, url) {
  const got = String(request.headers.get("X-Atc") || url.searchParams.get("atc") || "").trim();
  if (!got) return "";
  for (const e of String(env.ATC_CODES || "").split(",")) { const [c, ...n] = e.split("="); if (c.trim() === got) return n.join("=").trim().slice(0, 40); }
  return "";
}
const atcRaw = (request, url) => String(request.headers.get("X-Atc") || url.searchParams.get("atc") || "").trim().slice(0, 40);
const CRED_ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function newCred() { const b = crypto.getRandomValues(new Uint8Array(10)); const c = [...b].map(x => CRED_ALPHA[x % 32]).join(""); return "ATC-" + c.slice(0, 5) + "-" + c.slice(5); }

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/atc" || url.pathname === "/atc/")
      return new Response(ATC_HTML, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
    if (url.pathname === "/map" || url.pathname === "/map/")
      return new Response(MAP_HTML, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
    if (url.pathname === "/train" || url.pathname === "/train/")
      return new Response(TRAIN_HTML, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
    if (url.pathname === "/events" || url.pathname === "/events/")
      return new Response(EVENTS_HTML, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
    if (url.pathname === "/friends" || url.pathname === "/friends/")
      return new Response(FRIENDS_HTML, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
    if (url.pathname === "/logbook" || url.pathname === "/logbook/")
      return new Response(LOGBOOK_HTML, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
    if (url.pathname === "/replay" || url.pathname === "/replay/")
      return new Response(REPLAY_HTML, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
    if (url.pathname === "/players" || url.pathname === "/players/")
      return new Response(PLAYERS_HTML, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
    if (url.pathname === "/aipilots" || url.pathname === "/aipilots/")
      return new Response(BOTS_HTML, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
    if (url.pathname === "/manager" || url.pathname === "/manager/")
      return new Response(MANAGER_HTML, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
    if (url.pathname === "/ws") {
      if (request.headers.get("Upgrade") !== "websocket") return json({ error: "websocket expected" }, 426);
      const wk = (url.searchParams.get("key") || "").trim();
      const allowed = (env.ABFLUG_KEYS || "").split(",").map(s => s.trim()).filter(Boolean);
      if (!wk || (allowed.length && !wk.startsWith("afa_") && !allowed.includes(wk))) return json({ error: "invalid api key" }, 401);
      const h = new Headers(request.headers); h.set("X-API-Key", wk); const mem = memberFlag(request, env, url); h.set("X-Member", mem ? "1" : "0"); h.set("X-Sec", mem ? "net" : modeFlag(request, url)); h.set("X-Atc", atcFlag(request, env, url, mem)); h.set("X-Atc-Raw", atcRaw(request, url)); h.set("X-Atc-Name", atcName(request, env, url)); h.set("X-IP", ipTag(request));
      return env.HUB.get(env.HUB.idFromName("global")).fetch(request, { headers: h });
    }
    if (/^\/airspace\/[a-z]{2}\.json$/.test(url.pathname)) return airspaceProxy(url.pathname.slice(10, 12));
    if (!url.pathname.startsWith("/api/")) return json({ name: "abflug-community", ok: true });
    const key = (request.headers.get("X-API-Key") || (url.pathname === "/api/debug" ? url.searchParams.get("key") : "") || "").trim();
    if (url.pathname !== "/api/health" && url.pathname !== "/api/stats") {
      const allowed = (env.ABFLUG_KEYS || "").split(",").map(s => s.trim()).filter(Boolean);
      if (!key || (allowed.length && !key.startsWith("afa_") && !allowed.includes(key))) return json({ error: "invalid api key" }, 401);
    }
    if (env.DEBUG) console.log(request.method, url.pathname + url.search, (await request.clone().text()).slice(0, 600));
    const stub = env.HUB.get(env.HUB.idFromName("global"));
    const hh = new Headers(request.headers); hh.delete("X-Group"); hh.delete("X-Atc"); hh.delete("X-Manager"); hh.set("X-Atc-Raw", atcRaw(request, url)); hh.set("X-Atc-Name", atcName(request, env, url)); hh.set("X-Mgr", mgrFlag(request, env, url)); const mem2 = memberFlag(request, env, url); hh.set("X-Member", mem2 ? "1" : "0"); hh.set("X-Sec", mem2 ? "net" : modeFlag(request, url)); hh.delete("X-Mode"); hh.set("X-Atc", atcFlag(request, env, url, mem2)); hh.set("X-IP", ipTag(request));
    return stub.fetch(request, { headers: hh });
  },
};

// GET /airspace/<cc>.json: OpenAIP's per-country airspace export (no CORS headers upstream) passed through untouched, so no CPU is spent parsing it; the page simplifies and caches it
async function airspaceProxy(cc) {
  const h = { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=86400" };
  try {
    const r = await fetch("https://storage.openaip.net/openaip-system-exports/" + cc + "_asp.geojson", { cf: { cacheTtl: 86400, cacheEverything: true } });
    if (!r.ok) return new Response(JSON.stringify({ error: "no_airspace", status: r.status }), { status: r.status === 404 || r.status === 403 ? 404 : 502, headers: { ...h, "Cache-Control": "public, max-age=3600" } });
    return new Response(r.body, { headers: h });
  } catch (e) { return new Response(JSON.stringify({ error: "fetch_failed" }), { status: 502, headers: { ...h, "Cache-Control": "no-store" } }); }
}

const AIRSPACE_NM = { GND: 5, TWR: 15, APP: 50 };
// ---- Events: scheduled sessions managers create; accounts sign up for pilot slots (callsign/dep/arr) and controller slots (airport/role) ----
const EV_MAX = 60, EV_PILOT_MAX = 80, EV_CTL_MAX = 30, EV_CTL_POS = ["GND", "TWR", "APP", "CTR"];
const evClean = (v, n) => String(v ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, n);
const evIcao = v => /^[A-Z0-9]{2,8}$/.test(String(v || "").trim().toUpperCase()) ? String(v).trim().toUpperCase() : "";
function evTime(v) { if (typeof v === "number" && isFinite(v)) return v; const t = Date.parse(String(v || "")); return isFinite(t) ? t : NaN; }

const CTR_SIZES = [100, 200, 300];   // Center radius choices (nm), centred on the airport it is claimed at
const aspNm = r => r.pos === "CTR" ? (CTR_SIZES.includes(Number(r.radius)) ? Number(r.radius) : 200) : (AIRSPACE_NM[r.pos] || 50);
// Real airspace for TWR / APP: the controller page sends the CTR / TMA outline(s) of the airport (from its openAIP data) with the claim. The Worker only checks it is sane
// (<= 4 rings, <= 800 numbers each, every vertex within the cap, one ring contains the airport); anything else is dropped and the fixed circle stays in force.
const POLY_CAP_NM = { TWR: 50, APP: 150 };
function ringHas(r, lat, lon) { let ins = false; const n = r.length / 2; for (let i = 0, j = n - 1; i < n; j = i++) { const xi = r[2 * i], yi = r[2 * i + 1], xj = r[2 * j], yj = r[2 * j + 1]; if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) ins = !ins; } return ins; }
function polyHas(poly, lat, lon) { for (let i = 0; i < poly.rings.length; i++) { const b = poly.bb[i]; if (lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3]) continue; if (ringHas(poly.rings[i], lat, lon)) return true; } return false; }
function cleanPoly(raw, lat, lon, pos) {
  const cap = POLY_CAP_NM[pos];
  if (!cap || !Array.isArray(raw) || !raw.length || raw.length > 4) return null;
  const cl = Math.max(.08, Math.cos(lat * Math.PI / 180)), rings = [], bb = []; let total = 0, maxNm = 0, hit = false;
  for (const rr of raw) {
    if (!Array.isArray(rr) || rr.length < 6 || rr.length % 2 || rr.length > 800) return null;
    total += rr.length; if (total > 2400) return null;
    const r = [], b = [181, 91, -181, -91]; let px = null;
    for (let i = 0; i < rr.length; i += 2) {
      const x = Math.round(Number(rr[i]) * 1e4) / 1e4, y = Math.round(Number(rr[i + 1]) * 1e4) / 1e4;
      if (!(Math.abs(x) <= 180 && Math.abs(y) <= 90)) return null;
      if (px !== null && Math.abs(x - px) > 180) return null;   // crosses the antimeridian: not supported
      px = x;
      let dx = x - lon; if (dx > 180) dx -= 360; if (dx < -180) dx += 360;
      const nm = Math.hypot((y - lat) * 60, dx * 60 * cl); if (nm > cap) return null; if (nm > maxNm) maxNm = nm;
      r.push(x, y); if (x < b[0]) b[0] = x; if (x > b[2]) b[2] = x; if (y < b[1]) b[1] = y; if (y > b[3]) b[3] = y;
    }
    if (ringHas(r, lat, lon)) hit = true;
    rings.push(r); bb.push(b);
  }
  if (!hit) return null;
  return { rings, bb, nm: Math.ceil(maxNm) };
}
const TOK_TTL_MS = 90 * 86_400_000;
export class Hub {
  constructor(ctx) {
    this.towers = new Map(); this.creds = new Map(); this.events = new Map(); this.etrk = new Map(); this.lbAct = new Map(); this.fr = new Map(); this.frRate = new Map(); this.credOn = false; this.wx = new Map(); this.crashes = new Map(); this.ta = new Map(); this.tinfo = new Map(); this.ra = new Map(); this.sepV = new Map();
    this.voiceStreams = new Map(); this.latestVoiceByPeer = new Map();
    this.prof = new Map(); this.accts = new Map(); this.toks = new Map(); this.loginFail = new Map(); this.regLog = new Map(); this.locks = new Map(); this.holderKey = new Map(); this.gwLast = new Map(); this.lastClaim = new Map(); this.clients = new Map(); this.msgs = new Map(); this.rwy = new Map(); this.rwyQ = new Map(); this.gfx = new Map(); this.apts = new Map(); this.bots = new Map(); this.botRwy = new Map(); this.botSeq = 0; this.botT = 0; this.botSaved = 0; this.tres = new Map(); this.stands = new Map(); this.violations = []; this.clips = new Map(); this.listeners = new Map(); this.msgSeq = 0; this.since = Date.now(); this.counts = {};
    ctx.blockConcurrencyWhile(async () => {
      for (const [k, v] of await ctx.storage.list({ prefix: "tower:" })) this.towers.set(k.slice(6), v);
      for (const [k, v] of await ctx.storage.list({ prefix: "cred:" })) this.creds.set(k.slice(5), v);
      this.credOn = !!(await ctx.storage.get("credon")) || this.creds.size > 0;
      for (const [k, v] of await ctx.storage.list({ prefix: "crash:" })) this.crashes.set(k.slice(6), v);
      for (const [k, v] of await ctx.storage.list({ prefix: "lock:" })) this.locks.set(k.slice(5), v);
      for (const [k, v] of await ctx.storage.list({ prefix: "prof:" })) this.prof.set(k.slice(5), v);
      for (const [k, v] of await ctx.storage.list({ prefix: "acct:" })) this.accts.set(k.slice(5), v);
      for (const [k, v] of await ctx.storage.list({ prefix: "tok:" })) this.toks.set(k.slice(4), v);
      for (const [k, v] of await ctx.storage.list({ prefix: "ev:" })) this.events.set(k.slice(3), v);
      for (const [k, v] of await ctx.storage.list({ prefix: "fr:" })) this.fr.set(k.slice(3), v);
      const bl = await ctx.storage.get("bots"); if (bl) { this.botSeq = bl.seq || 0; for (const b of bl.list || []) { b.G = (await ctx.storage.get("botg:" + b.id)) || null; this.bots.set(b.id, b); } }
    }); this.ctx = ctx; }

  purge() {
    const now = Date.now();
    for (const [k, c] of this.clients) if (!c.bot && now - c.seen > TTL_MS) this.clients.delete(k);
    for (const [k, m] of this.msgs) if (now - m.at > 30 * 60 * 1000) this.msgs.delete(k);
    for (const [k, l] of this.rwy) if (now > l.until) this.rwy.delete(k);
    for (const [k, r] of this.tres) if (now > r.until || !this.clients.has(r.key)) this.tres.delete(k);
    for (const [k, r] of this.stands) if (now > r.until || !this.clients.has(r.key)) this.stands.delete(k);
    for (const [k, v] of this.gfx) if (now - v.at > 24 * 3600_000) this.gfx.delete(k);
    for (const [k, v] of this.clips) if (now - v.at > VOICE_TTL_MS) this.clips.delete(k);
    for (const [k, v] of this.listeners) if (now - v.at > VOICE_LISTEN_MS) this.listeners.delete(k);
    for (const [k, v] of this.voiceStreams) if (now - v.at > 90_000) this.voiceStreams.delete(k);
    for (const [k, q] of this.rwyQ) { const f = q.filter(x => this.clients.has(x)); if (f.length) this.rwyQ.set(k, f); else this.rwyQ.delete(k); }
    for (const [k, t] of this.ta) if (now - t > 120_000) this.ta.delete(k);
    for (const [k, r] of this.ra) if (now - r.last > 60_000) this.ra.delete(k);
    for (const [k, v] of this.sepV) if (now - v.last > 600_000) this.sepV.delete(k);
    for (const [k, l] of this.locks) if (now > l.until + 60_000) { this.locks.delete(k); this.ctx.storage.delete("lock:" + k); }
    for (const [k, cr] of this.crashes) if (now - cr.at > CRASH_SHOW_MS) { this.crashes.delete(k); this.ctx.storage.delete("crash:" + k); }
    for (const [k, t] of this.towers) if (!t.ev && now - t.at > (t.holder ? POS_TTL_MS : TOWER_TTL_MS)) { this.towers.delete(k); this.ctx.storage.delete("tower:" + k); }
  }



  // ---- waypoint tracking on the pilot's own route (SimBrief / route upload): next fix, direct-to, off-route
  wpTrack(c, st, p, now, say, ph, cur, an) {
    const pts = c.route && c.route.points;
    if (!pts || pts.length < 2) { st.wp = null; return; }
    const la = p.latitude, lo = p.longitude;
    const nm = (a, b) => haversineMi(la, lo, a, b) * 0.868976;
    const w = st.wp && st.wp.at === c.route.at ? st.wp : (st.wp = { at: c.route.at, i: 0, off: 0, said: 0 });
    const id = i => String(pts[i][3] || "").trim();
    const named = i => /^[A-Z0-9]{2,7}$/.test(id(i)) && !/^[A-Z]{4}$/.test(id(i)) && !pts[i][4];   // skip airport idents / blanks / SID and STAR fixes (flag S / A)
    // advance: first fix not yet reached (within 4 nm or already passed along the leg)
    while (w.i < pts.length - 1 && nm(pts[w.i][0], pts[w.i][1]) < 4) w.i++;
    if (cur !== "air") { w.i = 0; w.off = 0; w.init = false; return; }
    // joined (or resumed) mid-route: start at the end of the leg nearest the aircraft, not at the first fix
    if (!w.init) {
      w.init = true;
      let best = 1, bd = Infinity;
      for (let j = 0; j + 1 < pts.length; j++) { const d = distSeg(la, lo, { lat: pts[j][0], lon: pts[j][1] }, { lat: pts[j + 1][0], lon: pts[j + 1][1] }); if (d < bd) { bd = d; best = j + 1; } }
      if (best > w.i) w.i = best;
    }
    // skip fixes already passed: aircraft is beyond the fix along the next leg
    while (w.i < pts.length - 1) {
      const k = Math.cos(la * Math.PI / 180), ax = (la - pts[w.i][0]), ay = (lo - pts[w.i][1]) * k, bx = pts[w.i + 1][0] - pts[w.i][0], by = (pts[w.i + 1][1] - pts[w.i][1]) * k;
      if (ax * bx + ay * by > 0 && distSeg(la, lo, { lat: pts[w.i][0], lon: pts[w.i][1] }, { lat: pts[w.i + 1][0], lon: pts[w.i + 1][1] }) < 20 * 1852) w.i++; else break;
    }
    let n = w.i; while (n < pts.length - 1 && !named(n)) n++;
    const fix = named(n) ? id(n) : "";
    // first call after departure: direct to the first named fix
    if (!st.calls.direct && fix && st.calls.dep) { st.calls.direct = true; say(ph.direct(fix), false, null, "dir"); }
  }

  // ---- ground routing (taxiway names from OpenFreeMap vector tiles, Overpass as fallback; cached per airport 24 h, failures retried after 2 min)
  graphFor(apt, lat, lon) {
    const now = Date.now(), v = this.gfx.get(apt);
    if (v && v.g && gDist(lat, lon, v.g.center.lat, v.g.center.lon) < 3500) return Promise.resolve(v.g);
    if (v && v.p) return v.p;
    if (v && !v.g && now - v.at < 120_000) return Promise.resolve(null);
    const p = fetchGraph(lat, lon).then(g => { this.gfx.set(apt, { at: Date.now(), g, err: g ? "" : "tiles: " + (taxiDiag.tiles || "-") + " | overpass: " + (taxiDiag.overpass || "-") }); return g; }, e => { this.gfx.set(apt, { at: Date.now(), g: null, err: String(e && e.message || e) }); return null; });
    this.gfx.set(apt, { at: now, g: v ? v.g : null, p });
    return p;
  }
  // kind: "out" (to the hold short point of rwy) | "gate". Returns {text} or null (no data / no path): caller falls back to generic text.
  async groundRoute(key, c, kind, apt, rwy, wait) {
    const p = c.pos;
    let g = null;
    try { g = await Promise.race([this.graphFor(apt, p.latitude, p.longitude), new Promise(r => setTimeout(() => r(undefined), wait))]); } catch (e) {}
    if (g === undefined) return undefined;   // still downloading
    if (!g) return null;
    const now = Date.now(), lang = c.lang === "pt" ? "pt" : "en", ph = PHRASE[lang];
    const hdg = Number(p.heading_true), gs0 = Number(p.ground_speed), ex = exitAhead(g, p.latitude, p.longitude, hdg, gs0), from = ex ? ex.node : startFor(g, p.latitude, p.longitude, hdg, gs0, 500);
    if (!from) return null;
    let toId = null, gate = "";
    if (kind === "out") { const h = rwy && holdNode(g, rwy); if (!h) return null; toId = h.id; }   // refined below by pickHold (side without crossing the runway)
    // other ground traffic: occupied nodes and reserved edges cost extra so routes avoid meeting head on
    const occ = new Set();
    for (const [k2, o] of this.clients) {
      if (k2 === key || !o.pos || now - o.seen > 15_000 || o.pos.phase === "air" || secOf(o) !== secOf(c)) continue;
      if (gDist(o.pos.latitude, o.pos.longitude, p.latitude, p.longitude) > 6000) continue;
      const n = nearest(g, o.pos.latitude, o.pos.longitude, 60); if (n) occ.add(n.id);
    }
    const extra = (e, fromId) => {
      let x = 0;
      const r = this.tres.get(apt + ":" + e.i);
      if (r && r.key !== key && now < r.until) x += r.from === fromId ? 350 : 800;
      if (occ.has(e.a) || occ.has(e.b)) x += 500;
      return x;
    };
    const extra2 = ex ? noBackRunway(g, ex.rname, hdg, extra) : noUturn(g, from.id, p.latitude, p.longitude, hdg, gs0, extra);
    let path = null;
    if (kind === "gate") {
      const taken = new Set([...this.stands].filter(([k, r]) => r.key !== key && now < r.until).map(([k]) => k));
      const cand = g.stands.filter(s => !taken.has(apt + ":" + (s.ref || s.lat + "," + s.lon))).map(s => ({ s, d: gDist(p.latitude, p.longitude, s.lat, s.lon) })).sort((a, b) => a.d - b.d).slice(0, 4);
      for (const { s } of cand) { path = taxiRoute(g, from.id, s.node, extra2); if (path) { gate = s.ref; this.stands.set(apt + ":" + (s.ref || s.lat + "," + s.lon), { key, until: now + 15 * 60_000 }); break; } }
    } else { const ph2 = kind === "out" && pickHold(g, rwy, from.id, extra2); path = ph2 ? ph2.path : taxiRoute(g, from.id, toId, extra2); }
    if (!path) return null;
    // legs -> words; a crossing of a busy runway ends the instruction ("hold short")
    const lg = taxiLegs(path, g), parts = []; let held = "", heldFrom = null, cutAt = -1, rwyIdx = 0;
    let lead = true;   // the aircraft may start on a runway (rollout): that part is "vacate", not a crossing
    for (const l of lg) {
      if (l.kind === "rwy") {
        if (lead) continue;
        const idents = String(l.name).split(/[\/;]/).map(s => s.trim().toUpperCase()).filter(Boolean), id0 = idents[0] || "";
        const busy = idents.some(r => { const h = this.rwy.get(rwyKey(apt, r)); return h && h.key !== key && now < h.until && this.clients.has(h.key); });
        if (busy) { held = id0; heldFrom = l.from; break; }
        for (const r of idents) this.rwy.set(rwyKey(apt, r), { key, type: "cross", until: now + 60_000 });
        parts.push(ph.gCross(spokenRwy(id0)));
      } else { lead = false; if (l.name) parts.push(spokenName(l.name)); }
    }
    // reserve the route, note who is in the way
    for (const [k, r] of this.tres) if (r.key === key) this.tres.delete(k);
    const who = new Set();
    for (const s of path) {
      const k = apt + ":" + s.e.i, r = this.tres.get(k);
      if (r && r.key !== key && now < r.until) { const o = this.clients.get(r.key); if (o) who.add(normCallsign(o.plan?.callsign ?? o.pos?.callsign)); }
      this.tres.set(k, { key, until: now + 8 * 60_000, from: s.from });
    }
    // route line for the maps: nodes from the aircraft to the hold-short point / stand (cut where a busy runway stops the instruction)
    {
      const pts = [[from.lat, from.lon]]; const heldNode = held ? heldFrom : null;
      for (const s of path) {
        const nd = g.nodes.get(s.to); if (!nd) continue;
        if (heldNode !== null && s.from === heldNode) break;
        pts.push([nd.lat, nd.lon]);
        if (heldNode !== null && s.to === heldNode) break;
      }
      const last = pts[pts.length - 1];
      c.taxi = { kind, apt, points: pts.map(q => [Math.round(q[0] * 1e6) / 1e6, Math.round(q[1] * 1e6) / 1e6]), end: { lat: last[0], lon: last[1], label: held ? "HOLD " + held : kind === "out" ? "HOLD " + (rwy || "") : gate ? "GATE " + gate : "GATE" }, held: !!held, at: now, until: now + 20 * 60_000 };
    }
    const via = parts.join(", ");
    let text = held ? ph.gHold(via, spokenRwy(held)) : kind === "out" ? ph.gTaxiOut(rwy, via) : ph.gTaxiGate(gate, via);
    if (who.size) text += ", " + ph.gGive([...who][0]);
    return { text, held: !!held };
  }

  // Profile: nickname + flight time (airborne) + ATC time (holding a role), per app key. Saved at most once a minute.
  evView(e, me, now) {
    const sl = (x, i, k) => ({ slot: k + i, ...(k === "p" ? { callsign: x.callsign, dep: x.dep, arr: x.arr, model: x.model || "", dep_rwy: x.dep_rwy || "", arr_rwy: x.arr_rwy || "", cruise: x.cruise || "", route: x.route || "", has_plan: !!(x.model || x.route || (x.wps && x.wps.length) || x.dep_rwy || x.arr_rwy || x.cruise) } : { apt: x.apt, pos: x.pos }), taken: !!x.who, name: x.name || "", mine: !!me && x.who === me, ...(x.who && e.rec && e.rec[x.who] ? { rec: { flight_s: Math.round(e.rec[x.who].flight_s), atc_s: Math.round(e.rec[x.who].atc_s), flights: e.rec[x.who].flights, landings: e.rec[x.who].landings } } : {}) });
    return { id: e.id, title: e.title, desc: e.desc, start: e.start, end: e.end, apt: e.apt, route: e.route, replay: !!(e.tw && e.tw.length), state: now < e.start ? "upcoming" : now <= e.end ? "live" : "ended", notify: !!(me && e.notify && e.notify[me]), pilots: e.pilots.map((x, i) => sl(x, i, "p")), ctl: e.ctl.map((x, i) => sl(x, i, "c")) };
  }
  // the pilot slot this account holds in an event that is live or starts within the hour (its flight plan replaces the pilot's own)
  evSlotOf(key, now) {
    const pk = this.pkey(key); if (!pk.startsWith("a:")) return null; const me = pk.slice(2);
    for (const e of this.events.values()) if (now >= e.start - 3600000 && now <= e.end) { const sl = e.pilots.find(x => x.who === me && x.dep && x.arr); if (sl) return sl; }
    return null;
  }
  evPlan(plan, sl) {
    plan.callsign = sl.callsign; plan.departure_airport = sl.dep; plan.arrival_airport = sl.arr;
    if (sl.dep_rwy) plan.departure_runway = sl.dep_rwy; if (sl.arr_rwy) plan.arrival_runway = sl.arr_rwy;
    if (sl.cruise) plan.cruise_altitude = sl.cruise; if (sl.route) plan.flightplan_route = sl.route;
  }
  async evRoute(key, c, sl) {
    if (!(sl.wps && sl.wps.length)) return;
    const a = await this.airportFor(sl.dep).catch(() => null), b = await this.airportFor(sl.arr).catch(() => null);
    if (!a || !b) return;
    const pts = [[a.lat, a.lon, null, sl.dep], ...sl.wps.map(w => [w.lat, w.lon, null, ""]), [b.lat, b.lon, null, sl.arr]];
    c.route = { points: pts, route: sl.route || "", at: Date.now(), ev: true };
    await this.ctx.storage.put("route:" + key, c.route);
  }
  // At the start of an event its airport opens by itself (gold), owned by whoever signed up first.
  async evAirports(now) {
    if (now - (this.evAptT || 0) < 5000) return; this.evAptT = now;
    for (const [k, t] of this.towers) if (t.ev) { const e = this.events.get(t.ev); if (!e || now > e.end) { this.towers.delete(k); this.ctx.storage.delete("tower:" + k); } }
    for (const e of this.events.values()) {
      if (now < e.start || now > e.end || !e.apt) continue;
      const first = [...e.pilots, ...e.ctl].filter(x => x.who).sort((a, b) => a.at - b.at)[0];
      const t = this.towers.get(e.apt);
      if (t) { if (t.ev === e.id) { t.at = now; if (first && t.evOwner !== first.who) { t.evOwner = first.who; this.ctx.storage.put("tower:" + e.apt, t); } } continue; }
      if (e.aptMade) continue;
      const ap = await this.airportFor(e.apt).catch(() => null); if (!ap) continue;
      if (this.towers.get(e.apt)) continue;
      const sec = (first && first.sec) || "expert";
      const nt = { name: e.apt, apt: e.apt, pos: "APT", latitude: ap.lat, longitude: ap.lon, altitude_ft: 0, at: now, member: sec === "net", sec, ev: e.id, evOwner: first ? first.who : "" };
      this.towers.set(e.apt, nt); await this.ctx.storage.put("tower:" + e.apt, nt);
      e.aptMade = true; await this.ctx.storage.put("ev:" + e.id, e);
    }
  }
  pkey(key) { const t = this.toks.get(key); return t ? "a:" + t.acct : key; }
  profPeek(key) { return this.prof.get(this.pkey(key)); }
  profGet(key) { key = this.pkey(key); let p = this.prof.get(key); if (!p) { p = { nick: "", flight_s: 0, atc_s: 0, flights: 0, saved: 0 }; this.prof.set(key, p); } if (!p.flights) p.flights = 0; for (const f of ["landings", "violations", "vpts", "timeouts", "gw", "ops", "app_s", "cviol", "pen", "vio", "dem", "lv_twr", "lv_app"]) if (!p[f]) p[f] = 0; if (!p.lvmig) { p.lvmig = 1; let og = 0; while (og < 2 && Object.keys(OLD_GRADE_REQ[og + 1]).every(k => (p[k] || 0) >= OLD_GRADE_REQ[og + 1][k])) og++; if (og >= 1) p.lv_twr = Math.max(p.lv_twr, TRAIN_LV); if (og >= 2) p.lv_app = Math.max(p.lv_app, TRAIN_LV); } const day = new Date().toISOString().slice(0, 10); if (p.pday !== day) { p.pday = day; p.pen = 0; p.vio = 0; p.warn = 0; } return p; }

  // ---- Friends: between accounts (by account name). fr:<id> = { f: friends, in: requests received, out: requests sent, blk: blocked, hide: appear offline to friends } ----
  frGet(id) { let r = this.fr.get(id); if (!r) { r = { f: [], in: [], out: [], blk: [], hide: false }; this.fr.set(id, r); } return r; }
  frSave(id) { this.ctx.storage.put("fr:" + id, this.fr.get(id)); }
  frName(id) { const a = this.accts.get(id); return a ? a.display : id; }
  /** account ids that are friends of this key's account (empty for anonymous keys) */
  friendSet(key) { const pk = this.pkey(key); if (!pk.startsWith("a:")) return null; const r = this.fr.get(pk.slice(2)); return r && r.f.length ? new Set(r.f) : null; }
  frOnline(id) {
    for (const [k, c] of this.clients) if (c.pos && this.pkey(k) === "a:" + id) return c;
    return null;
  }
  async friendsApi(request, key, m, p) {
    const pk = this.pkey(key); if (!pk.startsWith("a:")) return json({ error: "account_required" }, 401);
    const me = pk.slice(2), r = this.frGet(me), now = Date.now();
    const sub = p.slice("/api/friends".length).replace(/^\//, "");
    const d = (m === "POST" || m === "PUT") ? await request.json().catch(() => ({})) : {};
    const idOf = n => String(n ?? "").trim().toLowerCase();
    const drop = (arr, x) => { const i = arr.indexOf(x); if (i >= 0) arr.splice(i, 1); return i >= 0; };
    const view = () => ({
      me: this.frName(me), hide: !!r.hide, max: FR_MAX,
      friends: r.f.map(id => { const o = this.fr.get(id), c = o && o.hide ? null : this.frOnline(id), pl = c ? c.plan || {} : {};
        return { name: this.frName(id), nick: (this.prof.get("a:" + id) || {}).nick || "", online: !!c, ...(c ? { callsign: normCallsign(pl.callsign ?? c.pos.callsign), model: c.pos.airplane_model || "", dep: pl.departure_airport || "", arr: pl.arrival_airport || "", phase: c.pos.phase || "", alt: Math.round(Number(c.pos.altitude_ft) || 0) } : {}) }; })
        .sort((a, b) => (b.online - a.online) || a.name.localeCompare(b.name)),
      incoming: r.in.map(id => this.frName(id)), outgoing: r.out.map(id => this.frName(id)), blocked: r.blk.map(id => this.frName(id)) });
    if (m === "GET" && !sub) return json(view());
    if (m === "PUT" && sub === "settings") { if (typeof d.hide === "boolean") { r.hide = d.hide; this.frSave(me); } return json(view()); }
    if (m !== "POST") return json({ error: "not_found" }, 404);
    const tid = idOf(d.name);
    if (!/^[a-z0-9_.-]{3,20}$/.test(tid)) return json({ error: "bad_name" }, 400);
    if (tid === me) return json({ error: "self" }, 400);
    const other = () => this.frGet(tid);
    if (sub === "request") {
      if (!this.accts.has(tid)) return json({ error: "not_found" }, 404);
      if (r.f.includes(tid)) return json({ error: "already_friends" }, 409);
      if (r.blk.includes(tid)) return json({ error: "you_blocked" }, 409);
      const L = (this.frRate.get(me) || []).filter(x => now - x < 3_600_000); if (L.length >= 20) return json({ error: "too_many_requests" }, 429); L.push(now); this.frRate.set(me, L);
      const o = other();
      if (o.blk.includes(me)) return json({ success: true, view: view() });   // blocked by them: looks like a normal request, nothing is delivered
      if (r.in.includes(tid)) {   // they already asked me: becomes a friendship
        if (r.f.length >= FR_MAX || o.f.length >= FR_MAX) return json({ error: "friend_limit" }, 409);
        drop(r.in, tid); drop(o.out, me); r.f.push(tid); o.f.push(me); this.frSave(me); this.frSave(tid); return json({ success: true, accepted: true, view: view() });
      }
      if (r.out.includes(tid)) return json({ success: true, view: view() });
      if (r.out.length >= FR_PENDING_MAX) return json({ error: "too_many_pending" }, 409);
      if (o.in.length >= FR_PENDING_MAX) return json({ error: "they_have_too_many_requests" }, 409);
      r.out.push(tid); o.in.push(me); this.frSave(me); this.frSave(tid); return json({ success: true, view: view() });
    }
    if (sub === "accept") {
      if (!r.in.includes(tid)) return json({ error: "no_request" }, 404);
      const o = other(); if (r.f.length >= FR_MAX || o.f.length >= FR_MAX) return json({ error: "friend_limit" }, 409);
      drop(r.in, tid); drop(o.out, me); if (!r.f.includes(tid)) r.f.push(tid); if (!o.f.includes(me)) o.f.push(me); this.frSave(me); this.frSave(tid); return json({ success: true, view: view() });
    }
    if (sub === "decline") { const o = other(); drop(r.in, tid); drop(o.out, me); this.frSave(me); this.frSave(tid); return json({ success: true, view: view() }); }
    if (sub === "cancel") { const o = other(); drop(r.out, tid); drop(o.in, me); this.frSave(me); this.frSave(tid); return json({ success: true, view: view() }); }
    if (sub === "remove") { const o = other(); drop(r.f, tid); drop(o.f, me); this.frSave(me); this.frSave(tid); return json({ success: true, view: view() }); }
    if (sub === "block") {
      if (!r.blk.includes(tid)) { if (r.blk.length >= FR_BLOCK_MAX) return json({ error: "block_limit" }, 409); r.blk.push(tid); }
      const o = other(); for (const a of [r.f, r.in, r.out]) drop(a, tid); for (const a of [o.f, o.in, o.out]) drop(a, me); this.frSave(me); this.frSave(tid); return json({ success: true, view: view() });
    }
    if (sub === "unblock") { drop(r.blk, tid); this.frSave(me); return json({ success: true, view: view() }); }
    return json({ error: "not_found" }, 404);
  }

  // ---- Logbook: one entry per completed flight of a signed-in account (log:<account>:<start ms, 13 digits>), newest LOG_MAX kept ----
  lbPrefix(key) { const pk = this.pkey(key); return pk.startsWith("a:") ? "log:" + pk.slice(2) + ":" : ""; }
  /** Called for every position (before c.pos is replaced). Starts a flight on liftoff, saves it at touchdown, merges touch-and-gos. */
  lbTrack(key, c, pos, now) {
    const pre = this.lbPrefix(key); if (!pre) return;
    const air = pos.phase === "air", was = !!(c.pos && c.pos.phase === "air");
    let a = this.lbAct.get(key);
    if (a && !a.done && now - a.seen > 300_000) { this.lbAct.delete(key); a = null; }   // disconnected in the air: that flight is dropped
    if (a) a.seen = now;
    const la = Number(pos.latitude), lo = Number(pos.longitude), ok = Number.isFinite(la) && Number.isFinite(lo);
    if (a && a.done && !air && Number.isFinite(Number(pos.landing_fpm)) && a.e.fpm == null && now - a.done < LOG_MERGE_MS) {   // landing rate often arrives a moment after the phase change
      a.e.fpm = Math.round(Number(pos.landing_fpm)); this.lbSave(pre, a.e);
    }
    if (air) {
      if (a && a.done && now - a.done < LOG_MERGE_MS) { a.done = 0; a.e.tg = (a.e.tg || 0) + 1; a.e.fpm = null; a.e.arr_a = ""; a.e.crash = false; a.last = null; }   // touch-and-go: same flight continues
      else if (!a || a.done) {
        const pf = this.profGet(key), esl = this.evSlotOf(key, now), pl = c.plan || {};
        a = { done: 0, seen: now, last: null, viol0: pf.violations || 0, e: { id: now, cs: normCallsign(pl.callsign || pos.callsign || ""), model: pos.airplane_model || "", dep: up(pl.departure_airport || ""), arr: up(pl.arrival_airport || ""),
          dep_a: up((c.pos && c.pos.rwy_apt) || ""), arr_a: "", dep_rwy: (c.pos && c.pos.on_rwy) || "", arr_rwy: "", off: now, on: now, air_s: 0, nm: 0, max_alt: 0, max_gs: 0, fpm: null, tg: 0, viol: 0, crash: false, ev: esl ? esl.id || "" : "", p0: ok ? [+la.toFixed(4), +lo.toFixed(4)] : null, p1: null } };
        this.lbAct.set(key, a);
      }
      const e = a.e;
      if (a.last && c.seen) {
        const gap = Math.min(now - c.seen, 10_000) / 1000; e.air_s += gap;
        if (ok && a.last.la != null) { const d = haversineMi(a.last.la, a.last.lo, la, lo) * 0.868976; if (d < 40) e.nm += d; }
      }
      a.last = { la: ok ? la : null, lo: ok ? lo : null };
      e.max_alt = Math.max(e.max_alt, Math.round(Number(pos.altitude_ft) || 0)); e.max_gs = Math.max(e.max_gs, Math.round(Number(pos.ground_speed) || 0));
      if (!e.dep_a && was === false && c.pos && c.pos.rwy_apt) e.dep_a = up(c.pos.rwy_apt);
      if (!e.dep_rwy && c.pos && c.pos.on_rwy) e.dep_rwy = String(c.pos.on_rwy);
    } else if (a && !a.done && was) {   // touchdown (or crash): finish the entry
      const e = a.e, fpm = Number(pos.landing_fpm);
      e.on = now; e.nm = +e.nm.toFixed(1); e.air_s = Math.round(e.air_s);
      if (ok) e.p1 = [+la.toFixed(4), +lo.toFixed(4)];
      e.arr_a = up(pos.rwy_apt || ""); e.arr_rwy = String(pos.on_rwy || pos.rwy_on || "");
      e.fpm = Number.isFinite(fpm) ? Math.round(fpm) : null; e.crash = Number.isFinite(fpm) && fpm <= HARD_LANDING_FPM;
      e.viol = Math.max(0, (this.profGet(key).violations || 0) - a.viol0);
      if (e.air_s >= FLIGHT_MIN_AIR_S || e.crash) { a.done = now; this.lbSave(pre, e); } else this.lbAct.delete(key);
    }
  }
  lbSave(pre, e) {
    const o = { ...e, nm: +Number(e.nm).toFixed(1), air_s: Math.round(e.air_s), on: e.on };
    this.ctx.storage.put(pre + String(e.id).padStart(13, "0"), o);
    if (!this.lbTrim) this.lbTrim = new Map();
    const t = this.lbTrim.get(pre) || 0; if (Date.now() - t < 60_000) return;
    this.lbTrim.set(pre, Date.now());
    this.ctx.storage.list({ prefix: pre }).then(m => { const ks = [...m.keys()].sort().reverse(); if (ks.length > LOG_MAX) this.ctx.storage.delete(ks.slice(LOG_MAX)); }).catch(() => {});
  }
  async logbookApi(request, key, m, p, url) {
    const pre = this.lbPrefix(key);
    if (!pre) return json({ account: false, entries: [], total: 0, stats: null });
    const id = p.slice("/api/logbook".length).replace(/^\//, "");
    if (id) {
      const k = pre + id.padStart(13, "0");
      if (m === "DELETE") { await this.ctx.storage.delete(k); return json({ success: true }); }
      const e = await this.ctx.storage.get(k);
      return e ? json({ entry: e }) : json({ error: "not_found" }, 404);
    }
    if (m === "DELETE") { if (url.searchParams.get("all") !== "1") return json({ error: "all=1 required" }, 400); const ks = [...(await this.ctx.storage.list({ prefix: pre })).keys()]; for (let i = 0; i < ks.length; i += 100) await this.ctx.storage.delete(ks.slice(i, i + 100)); return json({ success: true, deleted: ks.length }); }
    if (m !== "GET") return json({ error: "method" }, 405);
    const all = [...(await this.ctx.storage.list({ prefix: pre })).values()].sort((x, y) => y.id - x.id);
    const lim = Math.max(1, Math.min(100, parseInt(url.searchParams.get("limit") || "50", 10) || 50)), before = parseInt(url.searchParams.get("before") || "0", 10) || 0;
    const rest = before ? all.filter(e => e.id < before) : all, entries = rest.slice(0, lim);
    const ok = all.filter(e => !e.crash), fp = ok.filter(e => e.fpm != null).map(e => e.fpm), apts = new Set(), ac = {};
    for (const e of all) { for (const a of [e.dep_a || e.dep, e.arr_a || e.arr]) if (a) apts.add(a); if (e.model) ac[e.model] = (ac[e.model] || 0) + 1; }
    const top = Object.entries(ac).sort((a, b) => b[1] - a[1])[0];
    const pf = this.profGet(key);
    return json({ account: true, entries, more: rest.length > lim, total: all.length, max: LOG_MAX,
      stats: { flights: all.length, air_s: all.reduce((s, e) => s + (e.air_s || 0), 0), nm: Math.round(all.reduce((s, e) => s + (e.nm || 0), 0)), crashes: all.length - ok.length, airports: apts.size,
        best_fpm: fp.length ? fp.reduce((b, x) => Math.abs(x) < Math.abs(b) ? x : b) : null, avg_fpm: fp.length ? Math.round(fp.reduce((s, x) => s + x, 0) / fp.length) : null, top_model: top ? top[0] : "" },
      profile: { flight_s: Math.round(pf.flight_s || 0), flights: pf.flights || 0, landings: pf.landings || 0 } });
  }
  /** Event replay: a point every 10 s for signed-up pilots while their event runs; one storage key per pilot (evt:<event>:<account>). */
  async evTrack(key, pos, callsign, now) {
    const pk = this.pkey(key); if (!pk.startsWith("a:")) return;
    const who = pk.slice(2), la = Number(pos.latitude), lo = Number(pos.longitude);
    if (!Number.isFinite(la) || !Number.isFinite(lo)) return;
    for (const e of this.events.values()) {
      if (now < e.start || now > e.end + 900000 || !e.pilots.some(x => x.who === who)) continue;
      const k = e.id + ":" + who;
      let t = this.etrk.get(k);
      if (!t) { t = (await this.ctx.storage.get("evt:" + k)) || { pts: [], cs: "" }; t.saved = 0; t.last = 0; this.etrk.set(k, t); }
      if (now - t.last < 10000) continue;
      t.last = now; if (callsign) t.cs = callsign;
      t.pts.push([Math.round((now - e.start) / 1000), +la.toFixed(4), +lo.toFixed(4), Math.round(Number(pos.altitude_ft) || 0), Math.round(Number(pos.heading_true) || 0), Math.round(Number(pos.ground_speed) || 0)]);
      if (t.pts.length > 2200) t.pts.shift();
      if (!(e.tw || []).includes(who)) { (e.tw = e.tw || []).push(who); this.ctx.storage.put("ev:" + e.id, e); }
      if (now - t.saved > 60000) { t.saved = now; this.ctx.storage.put("evt:" + k, { pts: t.pts, cs: t.cs }); }
    }
  }
  /** Event recap: while an event runs (plus 15 min), flight time / flights / landings / ATC time of the signed-up account are added to the event. */
  evCredit(key, field, amt, now) {
    const pk = this.pkey(key); if (!pk.startsWith("a:") || !(amt > 0)) return;
    const who = pk.slice(2);
    for (const e of this.events.values()) {
      if (now < e.start || now > e.end + 900000) continue;
      if (!e.pilots.some(x => x.who === who) && !e.ctl.some(x => x.who === who)) continue;
      const r = (e.rec = e.rec || {})[who] = (e.rec || {})[who] || { flight_s: 0, atc_s: 0, flights: 0, landings: 0 };
      r[field] = (r[field] || 0) + amt;
      if (now - (e.recSaved || 0) > 60000) { e.recSaved = now; this.ctx.storage.put("ev:" + e.id, e); }
    }
  }
  profAdd(key, field, secs, now) {
    if (!key || !(secs > 0)) return;
    const p = this.profGet(key); p[field] += secs;
    if (field === "flight_s" || field === "atc_s") this.evCredit(key, field, secs, now);
    if (now - p.saved > 60_000) { p.saved = now; this.ctx.storage.put("prof:" + this.pkey(key), p); }
  }
  // ---- Accounts: name + password (PBKDF2), no email. Token "afa_..." replaces the app key; profile/hours live on the account.
  async hashPw(pw, salt) {
    const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveBits"]);
    const b = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, k, 256);
    return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
  }
  hex(n) { return [...crypto.getRandomValues(new Uint8Array(n))].map(x => x.toString(16).padStart(2, "0")).join(""); }
  linkKey(acct, oldKey) {
    if (!oldKey || oldKey.startsWith("afa_") || acct.linked.includes(oldKey)) return;
    acct.linked.push(oldKey); if (acct.linked.length > 20) acct.linked.shift();
    const o = this.prof.get(oldKey); if (!o) return;
    const pk = "a:" + acct.id; let pr = this.prof.get(pk); if (!pr) { pr = { nick: "", flight_s: 0, atc_s: 0, flights: 0, saved: 0 }; this.prof.set(pk, pr); }
    pr.flight_s += o.flight_s || 0; pr.atc_s += o.atc_s || 0; pr.flights += o.flights || 0; for (const f of ["landings", "violations", "vpts", "timeouts", "gw", "ops", "app_s", "cviol"]) pr[f] = (pr[f] || 0) + (o[f] || 0); if (!pr.nick) pr.nick = o.nick || "";
    pr.saved = Date.now(); this.ctx.storage.put("prof:" + pk, pr);
  }
  repAdd(key, delta, now, why) {
    if (!key || !delta) return;
    const p = this.profGet(key); p.rep = Math.max(0, Math.min(REP_MAX, Math.round((Number.isFinite(p.rep) ? p.rep : REP_START) + delta))); p.saved = now || Date.now();
    this.ctx.storage.put("prof:" + this.pkey(key), p);
  }
  repOf(key) { const p = this.profPeek(key); return Number.isFinite(p && p.rep) ? p.rep : REP_START; }
  starsFor(key) { const p = this.profPeek(key); return starsOf(p); }
  stripesFor(key) { return stripesOf(this.profPeek(key)); }
  // "Ground work actions": taxi clearances / taxi routes by a human controller, once per aircraft per 10 min
  gwCredit(key, icao, now) {
    const k = key + "|" + icao; if (now - (this.gwLast.get(k) || 0) < 600_000) return;
    this.gwLast.set(k, now); if (this.gwLast.size > 500) this.gwLast.delete(this.gwLast.keys().next().value);
    this.repAdd(key, REP.gw, now); const pf = this.profGet(key); pf.gw += 1; pf.saved = now; this.ctx.storage.put("prof:" + this.pkey(key), pf);
  }
  // Successful takeoff/landing at an airport that a human TWR or APP covers: credited to those controllers
  opsCredit(apt, now) {
    for (const t of this.towers.values()) {
      if (t.apt !== apt || !t.holder || (t.pos !== "TWR" && t.pos !== "APP") || now - t.at > POS_TTL_MS) continue;
      const hk = this.holderKey.get(t.holder); if (!hk) continue;
      this.repAdd(hk, REP.ops, now); const pf = this.profGet(hk); pf.ops += 1; pf.saved = now; this.ctx.storage.put("prof:" + this.pkey(hk), pf);
    }
  }
  // Training result: validated, then credited with daily and lifetime caps (training can cover at most half of each requirement)
  trainResult(key, d, now) {
    const role = d.role === "app" ? "app" : d.role === "twr" ? "twr" : "";
    const dur = Math.round(Number(d.dur)), handled = Math.round(Number(d.handled)), ops = Math.round(Number(d.ops)), score = Math.round(Number(d.score)), strikes = Math.round(Number(d.strikes));
    if (!role || ![dur, handled, ops, score, strikes].every(Number.isFinite) || handled < 0 || ops < 0 || strikes < 0) return json({ error: "bad_report" }, 400);
    if (dur > TRAIN.MAX_S || handled > dur / TRAIN.PER_HANDLED_S + 1 || ops > handled) return json({ error: "implausible" }, 400);
    const pf = this.profGet(key); const tr = pf.tr || (pf.tr = { day: "", atc_day: 0, ops_day: 0, atc_s: 0, app_s: 0, ops: 0, sessions: 0, handled: 0, best_twr: 0, best_app: 0, sids: [], last: 0 });
    const day = new Date(now).toISOString().slice(0, 10); if (tr.day !== day) { tr.day = day; tr.atc_day = 0; tr.ops_day = 0; }
    const left = () => ({ day_atc_left_s: Math.max(0, TRAIN.DAY_ATC_S - tr.atc_day), atc_left_s: Math.max(0, TRAIN.CAP.atc_s - tr.atc_s), app_left_s: Math.max(0, TRAIN.CAP.app_s - tr.app_s), ops_left: Math.max(0, Math.min(TRAIN.DAY_OPS - tr.ops_day, TRAIN.CAP.ops - tr.ops)) });
    const sid = String(d.sid || "").slice(0, 40);
    if (sid && tr.sids.includes(sid)) return json({ success: true, credited: {}, reason: "duplicate", ...left() });
    if (now - tr.last < 60_000) return json({ error: "too_fast" }, 429);
    tr.last = now; if (sid) { tr.sids.push(sid); if (tr.sids.length > 20) tr.sids.shift(); }
    tr.sessions++; tr.handled += handled; if (score > (tr["best_" + role] || 0)) tr["best_" + role] = score;
    // training level of this session (1 + handled / 6, computed here, not trusted from the page); counts unless it ended by 6 strikes or a collision
    const lvl = 1 + Math.floor(handled / 6), why = String(d.reason || "");
    let lvUp = false; if (dur >= TRAIN.MIN_S && strikes < 6 && why !== "collision" && why !== "strikes" && score > 0 && lvl > (pf["lv_" + role] || 0)) { pf["lv_" + role] = Math.min(lvl, TRAIN_LV); lvUp = true; }
    const got = { atc_s: 0, app_s: 0, ops: 0 }; let reason = "";
    if (dur < TRAIN.MIN_S) reason = "too_short"; else if (handled < TRAIN.MIN_HANDLED) reason = "too_few_aircraft";
    else {
      const want = Math.min(dur, 3600) * TRAIN.FACTOR;
      got.atc_s = Math.floor(Math.max(0, Math.min(want, TRAIN.DAY_ATC_S - tr.atc_day, TRAIN.CAP.atc_s - tr.atc_s)));
      if (role === "app") got.app_s = Math.floor(Math.max(0, Math.min(got.atc_s, TRAIN.CAP.app_s - tr.app_s)));
      if (handled >= TRAIN.MIN_OPS_HANDLED && strikes < 6 && score > 0) got.ops = Math.max(0, Math.min(ops, TRAIN.DAY_OPS - tr.ops_day, TRAIN.CAP.ops - tr.ops));
      pf.atc_s += got.atc_s; pf.app_s += got.app_s; pf.ops += got.ops; tr.atc_day += got.atc_s; tr.atc_s += got.atc_s; tr.app_s += got.app_s; tr.ops_day += got.ops; tr.ops += got.ops;
      if (!got.atc_s && !got.ops && !got.app_s) reason = "cap_reached";
    }
    pf.saved = now; this.ctx.storage.put("prof:" + this.pkey(key), pf);
    return json({ success: true, credited: got, reason, level: lvl, level_best: pf["lv_" + role] || 0, level_need: TRAIN_LV, ...left(), ...this.gradeInfo(pf) });
  }
  // Grades + progress for /api/profile and the role gate
  gradeInfo(p) {
    const g = atcGrade(p), nx = g < 3 ? GRADE_REQ[g + 1] : null;
    return { atc_grade: g, atc_grade_name: GRADE_NAMES[g], pilot_grade: pilotGrade(p), next_grade: g < 3 ? GRADE_NAMES[g + 1] : "", next_req: nx ? Object.keys(nx).map(k => ({ k, have: Math.floor((p && p[k]) || 0), need: nx[k] })) : [] };
  }
  // Label shown on radar/map for public pilots and controllers: profile nickname, else the account name.
  nickOf(key) { const p = this.profPeek(key); if (p && p.nick) return p.nick; const t = this.toks.get(key); const a = t && this.accts.get(t.acct); return a ? a.display : ""; }
  mkTok(acct) { const t = "afa_" + this.hex(16); const rec = { acct: acct.id, at: Date.now() }; this.toks.set(t, rec); this.ctx.storage.put("tok:" + t, rec); return t; }
  async accountApi(request, key, m, p) {
    const d = (m === "POST" || m === "PUT") ? await request.json().catch(() => ({})) : {};
    const norm = n => String(n ?? "").trim();
    if (p === "/api/account" && m === "GET") {
      const t = this.toks.get(key); if (!t) return json({ error: "not_logged_in" }, 404);
      const a = this.accts.get(t.acct); return json({ name: a ? a.display : t.acct });
    }
    if (p === "/api/account/logout" && m === "POST") { if (this.toks.delete(key)) this.ctx.storage.delete("tok:" + key); return json({ success: true }); }
    if (p === "/api/account/register" && m === "POST") {
      const name = norm(d.name), pw = String(d.password ?? "");
      if (!/^[A-Za-z0-9_.-]{3,20}$/.test(name)) return json({ error: "bad_name" }, 400);
      if (pw.length < 6 || pw.length > 100) return json({ error: "bad_password" }, 400);
      const id = name.toLowerCase(); if (this.accts.has(id)) return json({ error: "name_taken" }, 409);
      const ipk = request.headers.get("X-IP") || "", nowR = Date.now();   // max 3 new accounts per hour per IP
      if (ipk) { const L = (this.regLog.get(ipk) || []).filter(x => nowR - x < 3_600_000); if (L.length >= 3) return json({ error: "too_many_accounts" }, 429); L.push(nowR); this.regLog.set(ipk, L); }
      const salt = this.hex(16), acct = { id, display: name, salt, hash: await this.hashPw(pw, new TextEncoder().encode(salt)), created: Date.now(), linked: [] };
      if (this.accts.has(id)) return json({ error: "name_taken" }, 409);
      this.accts.set(id, acct);
      const tok = this.mkTok(acct); this.linkKey(acct, key); this.ctx.storage.put("acct:" + id, acct);
      return json({ success: true, token: tok, name });
    }
    if (p === "/api/account/login" && m === "POST") {
      const id = norm(d.name).toLowerCase(), pw = String(d.password ?? "");
      const f = this.loginFail.get(id) || { n: 0, at: 0 }; if (Date.now() - f.at > 600_000) f.n = 0;
      if (f.n >= 5) return json({ error: "too_many_attempts" }, 429);
      const acct = this.accts.get(id);
      if (!acct || (await this.hashPw(pw, new TextEncoder().encode(acct.salt))) !== acct.hash) { f.n++; f.at = Date.now(); this.loginFail.set(id, f); return json({ error: "bad_login" }, 401); }
      this.loginFail.delete(id);
      const tok = this.mkTok(acct); this.linkKey(acct, key); this.ctx.storage.put("acct:" + id, acct);
      return json({ success: true, token: tok, name: acct.display });
    }
    if (p === "/api/account/password" && m === "POST") {
      const t = this.toks.get(key); const acct = t && this.accts.get(t.acct); if (!acct) return json({ error: "not_logged_in" }, 401);
      const np = String(d.new ?? ""); if (np.length < 6 || np.length > 100) return json({ error: "bad_password" }, 400);
      if ((await this.hashPw(String(d.old ?? ""), new TextEncoder().encode(acct.salt))) !== acct.hash) return json({ error: "bad_login" }, 401);
      acct.salt = this.hex(16); acct.hash = await this.hashPw(np, new TextEncoder().encode(acct.salt)); this.ctx.storage.put("acct:" + acct.id, acct);
      for (const [tk, r] of this.toks) if (r.acct === acct.id && tk !== key) { this.toks.delete(tk); this.ctx.storage.delete("tok:" + tk); }
      return json({ success: true });
    }
    return json({ error: "not_found" }, 404);
  }
  // does this controller hold a live role on this frequency?
  holderOnFreq(holder, f) {
    if (!holder || !f) return false;
    const now = Date.now();
    return [...this.towers.values()].some(t => t.holder === holder && t.freq === f && POS_NAMES.includes(t.pos) && now - t.at <= POS_TTL_MS);
  }
  // who is tuned to a frequency right now (same group: members and public never mix)
  freqRoster(f, member) {
    const now = Date.now(), ctl = new Set(); let pilots = 0;
    for (const o of this.clients.values()) if (o.pos && o.pos.freq === f && secOf(o) === member && now - o.seen <= 30_000) pilots++;
    for (const t of this.towers.values()) if (t.freq === f && t.holder && POS_NAMES.includes(t.pos) && secOf(t) === member && now - t.at <= POS_TTL_MS) ctl.add(t.holder);
    return { pilots, ctls: ctl.size };
  }
  // taxiway path -> "A, B, cross runway 27, C"
  pathWords(path, g, ph) {
    const parts = []; let lead = true;
    for (const l of taxiLegs(path, g)) {
      if (l.kind === "rwy") { if (lead) continue; const id0 = String(l.name).split(/[\/;]/).map(x => x.trim().toUpperCase()).filter(Boolean)[0] || ""; parts.push(ph.gCross(spokenRwy(id0))); }
      else { lead = false; if (l.name) parts.push(spokenName(l.name)); }
    }
    return parts.join(", ");
  }
  activeAtcHolder(holder) {
    if (!holder) return false;
    const now = Date.now();
    return [...this.towers.values()].some(t => t.holder === holder && POS_NAMES.includes(t.pos) && now - t.at <= POS_TTL_MS);
  }
  // Is the point inside the role's airspace? A TWR/APP role with a stored CTR/TMA outline uses it (plus 1.5 nm around the airport so runway work is never blocked); otherwise the fixed circle.
  aspCheck(r, la, lo) {
    const a = this.towers.get(r.apt) || r, nm = haversineMi(Number(a.latitude), Number(a.longitude), la, lo) / 1.15078;
    if (r.poly && r.poly.rings) return { ok: nm <= 1.5 || polyHas(r.poly, la, lo), nm, limit: r.poly.nm, poly: true };
    const lim = aspNm(r); return { ok: nm <= lim, nm, limit: lim };
  }
  // Airspace: a role only handles aircraft inside its circle around the airport (GND 5 nm, TWR 15 nm, APP 50 nm, CTR 100/200/300 nm as chosen when claimed).
  airspaceBlock(holder, target) {
    if (!holder || !target || !target.pos) return null;
    const now = Date.now(), roles = [...this.towers.values()].filter(t => t.holder === holder && POS_NAMES.includes(t.pos) && now - t.at <= POS_TTL_MS);
    if (!roles.length) return null;
    const la = Number(target.pos.latitude), lo = Number(target.pos.longitude);
    if (!isFinite(la) || !isFinite(lo)) return null;
    let best = null;
    for (const r of roles) {
      const a = this.towers.get(r.apt) || r;
      if (!Number(a.latitude) && !Number(a.longitude)) return null;   // no airport position known: do not block
      const k = this.aspCheck(r, la, lo);
      if (k.ok) return null;
      if (!best || k.nm - k.limit < best.nm - best.limit) best = { nm: Math.round(k.nm), limit: k.limit, role: r.pos, airport: r.apt, ...(k.poly ? { poly: true } : {}) };
    }
    return { error: "outside_airspace", callsign: normCallsign(target.plan.callsign ?? target.pos.callsign), ...best };
  }
  // The live role record a holder works (null = none)
  roleOf(holder, pos) {
    if (!holder) return null;
    const now = Date.now(), all = [...this.towers.values()].filter(t => t.holder === holder && POS_NAMES.includes(t.pos) && now - t.at <= POS_TTL_MS);
    return (pos && all.find(t => t.pos === pos)) || all[0] || null;   // a holder with several roles: the asked one first
  }
  // The live role currently handling an aircraft (set when a handoff is accepted); null if none or the role went away
  handlerOf(c) {
    const r = c && c.handler && this.towers.get(c.handler);
    return r && r.holder && Date.now() - r.at <= POS_TTL_MS ? r : null;
  }
  handFields(c) {
    const h = this.handlerOf(c), ho = c.handoff && Date.now() - c.handoff.at <= HANDOFF_TTL_MS ? c.handoff : null;
    const r = {};
    if (h) { r.handler = h.pos; r.handler_apt = h.apt; r.handler_ctl = h.ctl || h.nick || ""; }
    if (ho) { r.handoff_from = ho.from; r.handoff_to = ho.to; r.handoff_apt = ho.apt; }
    return r;
  }
  // Airport lead guard (owner of the airport or a group member), shared by approval / approve / deny
  acctOf(request) { const pk = this.pkey(String(request.headers.get("X-API-Key") || "")); return pk.startsWith("a:") ? pk.slice(2) : ""; }
  ownsApt(a, who, request) { return !!a && ((!!who && a.owner === who) || (!!a.evOwner && this.acctOf(request) === a.evOwner)); }
  leadGuard(request, d) {
    const apt = String(d.airport || "").trim().toUpperCase(), who = String(d.holder || "").slice(0, 40), now = Date.now();
    const a = this.towers.get(apt), member = request.headers.get("X-Member") === "1";
    if (!a || a.pos !== "APT") return { err: json({ error: "no airport open with that code" }, 404) };
    if (!member) {
      if (!this.ownsApt(a, who, request)) return { err: json({ error: "not_owner", airport: apt }, 403) };
      const lk = this.lockedApt(who, now);
      if (lk && lk !== apt) return { err: json({ error: "locked_to_airport", airport: lk }, 409) };
    }
    return { a, apt, who, now };
  }

  addMsg(target, text, kind, extra) {
    const pos = target.pos || {};
    const id = Date.now().toString(36) + (++this.msgSeq).toString(36);
    const m = { id, icao: pos.icao_address, callsign: normCallsign(target.plan.callsign ?? pos.callsign), text: String(text).slice(0, 300), kind, at: Date.now(), status: "sent", ...extra };
    this.msgs.set(id, m);
    if (this.msgs.size > 300) this.msgs.delete(this.msgs.keys().next().value);
    if (target.bot && kind !== "request") this.botHearMsg(target, m);   // a bot "listens": text from a controller (or the auto-ATC) steers it
    return m;
  }

  // First free squawk in 2000-2777 (random start), or null.
  pickSquawk() {
    const used = new Set();
    for (const c of this.clients.values()) {
      if (c.assigned) used.add(c.assigned.squawk);
      if (c.pos && c.pos.squawk) used.add(String(c.pos.squawk));
    }
    const start = Math.floor(Math.random() * 512);
    for (let i = 0; i < 512; i++) {
      const cand = (0o2000 + ((start + i) % 512)).toString(8).padStart(4, "0");
      if (!used.has(cand)) return cand;
    }
    return null;
  }

  // Timeout (crash or landing without clearance): kept per account/profile, so a second device cannot skip it. Always 5 min (first and repeats).
  strike(key) {
    const p = this.profGet(key), day = new Date().toISOString().slice(0, 10);
    if (p.sday !== day) { p.sday = day; p.sn = 0; }
    const dur = p.sn > 0 ? TIMEOUT_REPEAT_MS : TIMEOUT_MS;
    p.sn++; p.timeouts = (p.timeouts || 0) + 1; p.saved = Date.now(); this.ctx.storage.put("prof:" + this.pkey(key), p);
    return dur;
  }
  lockMs(key, reason, now, ms, extra) {
    const lk = { until: now + ms, reason, at: now, ...(extra || {}) }, pk = this.pkey(key), p = this.profGet(key);
    if (!extra || !extra.noCount) p.timeouts = (p.timeouts || 0) + 1; p.saved = now; this.ctx.storage.put("prof:" + pk, p);
    this.locks.set(pk, lk); this.ctx.storage.put("lock:" + pk, lk); return lk;
  }
  // ATC caused a mid-air collision: permanent demotion by one level (the stat of that tier is lost, so it has to be earned again)
  demote(key, now) {
    this.repAdd(key, -REP.atcMidair, now);
  }
  lockFor(key, reason, now, extra) {
    this.repAdd(key, -(reason === "midair" ? REP.midair : REP.crash), now);   // no timeouts any more: the plane is just removed for a moment
    const lk = { until: now + CRASH_LOCK_MS, reason, at: now, ...(extra || {}) }, pk = this.pkey(key);
    this.locks.set(pk, lk); this.ctx.storage.put("lock:" + pk, lk); return lk;
  }
  crashBlock(key) {
    const now = Date.now(), lk = this.locks.get(this.pkey(key)), bp = this.profPeek(key);
    if (bp && bp.banned) return json({ error: "banned", banned: true, reason: bp.banned.reason || "" }, 403);
    if (lk && now < lk.until) {
      const cr0 = this.crashes.get(key);
      return json({ error: lk.reason === "crash" || lk.reason === "midair" ? "crashed" : "timeout", crashed: true, reason: lk.reason, until: lk.until, remaining_s: Math.ceil((lk.until - now) / 1000), note: lk.note || "", latitude: cr0 ? cr0.latitude : lk.latitude, longitude: cr0 ? cr0.longitude : lk.longitude, landing_fpm: cr0 ? cr0.landing_fpm : lk.landing_fpm }, 423);
    }
    const cr = this.crashes.get(key);
    if (!cr || now >= cr.until) return null;
    return json({ error: "crashed", crashed: true, until: cr.until, remaining_s: Math.ceil((cr.until - now) / 1000), latitude: cr.latitude, longitude: cr.longitude, landing_fpm: cr.landing_fpm }, 423);
  }

  // type given: only a staffed position that can answer it counts (COVER chain); no type: any position of the airport.
  humanCovers(c, apt, type) {
    const ok = t => secOf(t) === secOf(c) && t.pos !== "APT";   // any staffed role at an airport keeps the auto-ATC out of its frequencies
    // In flight (tracking, climb, descent) a role only covers aircraft inside its own airspace (CTR: its radius); farther out the auto-ATC answers.
    const air = c.pos.phase === "air" && (!type || type === "climb" || type === "descent");
    const inAsp = t => {
      if (!air) return true;
      return this.aspCheck(t, c.pos.latitude, c.pos.longitude).ok;
    };
    return [...this.towers.values()].some(t => ok(t) && ((apt && (t.apt || t.name) === apt && inAsp(t)) || haversineMi(t.latitude, t.longitude, c.pos.latitude, c.pos.longitude) <= TOWER_COVER_MI));
  }
  towerOf(apt) { for (const t of this.towers.values()) if ((t.apt || t.name) === apt) return t; return null; }
  // The airport this person (browser id `who` or IP tag) already has open as owner / role holder, or null.
  airportOf(who, ipt) {
    for (const t of this.towers.values()) {
      if (t.member) continue;
      if ((who && (t.owner === who || t.holder === who)) || (ipt && t.oip === ipt)) return t.apt || t.name;
    }
    return null;
  }
  // The airport a holder currently works a live role at (null = free). One airport at a time.
  lockedApt(who, now) {
    if (!who) return null;
    for (const t of this.towers.values()) if ((t.pos || "TWR") !== "APT" && t.holder === who && now - t.at <= POS_TTL_MS) return t.apt || t.name;
    return null;
  }
  // ATIS and weather belong to the airport: resolve an airport code (or any position name) to the tower record that holds them.
  towerKey(name) {
    const pn = parseTowerName(name), apt = pn ? pn.apt : name;
    let best = null, bestScore = -1;
    for (const [k, t] of this.towers) {
      if ((t.apt || t.name) !== apt) continue;
      const score = (t.atis ? 2 : 0) + ((t.pos || "TWR") === "APT" ? 1 : 0);
      if (score > bestScore) { best = k; bestScore = score; }
    }
    return best;
  }

  // Another recent client standing on that runway (either end ident) at that airport.
  // rolling out on a runway: the exit ahead for the controller's "vacate" command ({ exit: { twy, side } }); needs the taxi graph already loaded
  exitHint(pos) {
    if (pos.phase !== "runway") return {};
    const apt = up(pos.rwy_apt), gv = this.gfx.get(apt), hdg = Number(pos.heading_true), gs = Number(pos.ground_speed) || 0;
    if (!gv || !gv.g) { if (/^[A-Z]{4}$/.test(apt) && !gv) this.graphFor(apt, pos.latitude, pos.longitude).catch(() => {}); return {}; }
    const e = gs >= 3 ? exitInfo(gv.g, pos.latitude, pos.longitude, hdg, gs) : null, xs = exitsAhead(gv.g, pos.latitude, pos.longitude, hdg, gs, 6);
    return { ...(e ? { exit: { twy: e.twy, side: e.side } } : {}), ...(xs.length ? { exits: xs } : {}) };
  }
  // After landing (auto-ATC): "vacate left/right via <taxiway>" from the exit ahead; a new one when the aircraft passes it;
  // "please" / "I need you to clear the runway now" when it stays on the runway; the taxi route only once it is clear of the runway.
  vacateStep(key, c, st, p, cur, gs, now, ph) {
    const apt = st.rollout, v = st.vac || (st.vac = { n: 0, at: 0, ex: null });
    if (!(cur === "runway" || p.on_rwy === true)) {   // clear of the runway: the route to the gate
      if (gs >= 35 || now - st.landedAt <= 6000) return;
      st.rollout = null; st.vac = null;
      this.groundRoute(key, c, "gate", apt, "", 25_000).then(r => { this.addMsg(c, r ? r.text : ph.gTaxiGate("", ""), "auto", {}); }, () => {});
      return;
    }
    if (gs > 60 || now - st.landedAt < 3000 || now - v.at < 6000) return;
    const gv = this.gfx.get(apt), g = gv && gv.g;
    if (!g) { if (now - st.landedAt < 30_000) this.graphFor(apt, p.latitude, p.longitude).catch(() => {}); return; }
    const hdg = Number(p.heading_true), ex = exitInfo(g, p.latitude, p.longitude, hdg, Math.max(gs, 3));
    const h = hdg * Math.PI / 180, behind = v.ex && ((v.ex.lon - p.longitude) * Math.cos(p.latitude * Math.PI / 180) * Math.sin(h) + (v.ex.lat - p.latitude) * Math.cos(h)) < 0;
    let text = null;
    if (v.n === 0 || (behind && ex && ex.node.id !== v.ex.id)) {   // first instruction, or the exit was passed: the next one ahead
      v.n = Math.max(1, v.n >= 3 ? 1 : v.n);
      if (ex) { v.ex = { id: ex.node.id, lat: ex.node.lat, lon: ex.node.lon }; text = ph.vacate(ex.side, ex.twy ? spokenName(ex.twy) : "", 1); }
      else if (v.n === 1 && !v.said) text = ph.vacate("", "", 1);
    } else if (gs < 20 && now - v.at > 25_000 && v.n < 4) {   // stays on the runway: repeat, more insistent each time
      const n = Math.min(v.n + 1, 3), e2 = ex || null;
      if (e2) v.ex = { id: e2.node.id, lat: e2.node.lat, lon: e2.node.lon };
      v.n = n; text = ph.vacate(e2 ? e2.side : "", e2 && e2.twy ? spokenName(e2.twy) : "", n);
    }
    if (text) { v.at = now; v.said = true; this.addMsg(c, text, "auto", { urgent: v.n >= 3 }); }
  }
  // squawk of this aircraft: the one already assigned, else a free one (null = none free)
  async ensureSquawk(c) {
    if (!c.assigned) {
      const sq = this.pickSquawk(); if (sq === null) return null;
      c.assigned = { squawk: sq, at: Date.now() };
      await this.ctx.storage.put("sq:" + c.pos.icao_address, c.assigned);
    }
    return c.assigned.squawk;
  }
  // IFR clearance text as the auto-ATC gives it (squawk, SID, initial climb, QNH); null without a free squawk
  async clnText(c, rwy) {
    const plan = c.plan || {}, ph = PHRASE[c.lang === "pt" ? "pt" : "en"], dep = up(plan.departure_airport);
    const sq = await this.ensureSquawk(c); if (sq === null) return null;
    const wx = /^[A-Z]{4}$/.test(dep) ? await this.weather(dep).catch(() => null) : null;
    const cr = parseAlt(plan.cruise_altitude), init = cr && cr < TRANS_ALT ? altSay(cr) : (cr ? TRANS_ALT + " feet" : "");
    return ph.clearance(up(plan.arrival_airport), rwy, sq, init, wx && wx.qnh ? wx.qnh : "", procOf(plan).sid);
  }
  occupant(key, apt, rwy, now) {
    for (const [k, o] of this.clients) {
      const q = o.pos;
      if (k === key || !q || now - o.seen > 15_000 || q.phase !== "runway" || up(q.rwy_apt) !== apt) continue;
      if (String(q.rwy_on || "").split("/").map(cleanRunway).includes(rwy)) return o;
    }
    return null;
  }

  // Auto-ATC follow-up for one position upload: proactive calls, runway locks, go-around, unauthorised actions.
  // Returns the messages to hand to the pilot in this reply. Needs `phase` from our client; stock Abflug is skipped.
  // frequency for an auto handoff: a staffed human position of that airport first, else OurAirports data from the app
  pf(str, apt, roles) {
    for (const r of roles) for (const t of this.towers.values()) if (t.freq && (t.apt || t.name) === apt && (t.pos || "TWR") === r) return t.freq;
    return fqPick(str, roles);
  }

  track(key, c, now) {
    const p = c.pos, cur = p.phase, out = [];
    if (cur !== "ground" && cur !== "runway" && cur !== "air") return out;
    const st = c.st || (c.st = { gr: {}, ph: null, at: 0, lat: 0, lon: 0, grace: now + GRACE_MS, calls: {}, viol: {}, landedAt: 0, landRwy: "" });
    const prev = st.ph, plan = c.plan || {};
    const dep = up(plan.departure_airport), arr = up(plan.arrival_airport);
    const lang = c.lang === "pt" ? "pt" : "en";
    const ph = PHRASE[lang];
    if (st.at && (now - st.at > 15_000 || haversineMi(st.lat, st.lon, p.latitude, p.longitude) > 0.5)) st.grace = now + GRACE_MS;   // pause or jump
    st.at = now; st.lat = p.latitude; st.lon = p.longitude; st.ph = cur;
    // radio silence for routine calls during the takeoff roll and below 3 nm on a cleared final (safety calls still go out)
    const an3 = Number(p.arr_nm), quiet = (cur === "runway" && (Number(p.ground_speed) || 0) > 35 && st.gr.takeoff > now) || (cur === "air" && p.arr_nm !== null && p.arr_nm !== undefined && an3 <= 3 && st.gr.land > now);
    const say = (text, urgent, contact, instr) => { if (quiet && !urgent) return; const m = this.addMsg(c, text, "auto", { urgent: !!urgent, ...(instr ? { instr } : {}) }); m.status = "delivered"; if (instr) st.pend = { id: m.id, at: now, asked: false, text: m.text }; out.push({ id: m.id, text: m.text, kind: "auto", urgent: !!urgent, at: m.at, ...(contact ? { contact } : {}) }); };
    const apt = up(p.rwy_apt) || (cur === "air" ? arr : dep);
    if (p.auto_atc === false && !this.humanCovers(c, apt || dep)) return out;   // Auto ATC off: no automatic messages or clearances (a human controller still works as usual)
    if (this.humanCovers(c, apt || dep)) {   // a human controller owns this airport: he gives the clearances, we only tag what happens without one
      this.humanTrack(key, c, st, prev, cur, now, apt);
      if (c.viol && now - c.viol.at > VIOL_SHOW_MS) c.viol = null;
      return out;
    }

    const gs = Number(p.ground_speed) || 0;
    if (cur === "ground" && /^[A-Z]{4}$/.test(dep) && !this.gfx.has(dep)) this.graphFor(dep, p.latitude, p.longitude);   // warm the taxiway cache before the first taxi request
    const onRwys = String(p.rwy_on || "").split("/").map(cleanRunway).filter(Boolean);

    // runway locks held by this aircraft: kept while it is on the runway, dropped when it leaves or departs
    for (const [k, l] of this.rwy) {
      if (l.key !== key) continue;
      if (cur === "runway") l.until = Math.max(l.until, now + 30_000);
      else if ((cur === "air" && l.type === "takeoff") || (cur === "ground" && prev === "runway")) this.rwy.delete(k);
    }

    if (cur === "air") {
      if (prev && prev !== "air" && !st.calls.dep) { st.calls.dep = true; if (st.gr.takeoff > now) this.repAdd(key, REP.takeoff, now); if (st.gr.takeoff > now || prev === "runway") { const f = this.pf(p.fq_dep, dep, ["DEP", "APP"]); say(ph.departure(f), false, "Departure" + (f ? " " + f : "")); } }
      st.gr.taxi = 0; st.gr.takeoff = 0;
      // short final to a runway that is occupied: go around
      const lr = cleanRunway(plan.arrival_runway) || st.landRwy;
      if (st.gr.land > now && !st.calls.ga && lr && arr && Number(p.arr_nm) <= 3 && this.occupant(key, arr, lr, now)) {
        st.calls.ga = true; st.gr.land = 0; say(ph.goAround(lr), true);
      }
      if (Number(p.arr_nm) > 6) st.calls.ga = false;
      const an = Number(p.arr_nm), alt = Number(p.altitude_ft) || 0, cruise = parseAlt(plan.cruise_altitude);
      const togo = c.route && st.wp ? routeToGo(c, p, st.wp.i) : null;   // distance along the route (STAR included), better than the straight line for top of descent
      if (st.retry && now > st.retry.at) { st.calls[st.retry.k] = false; st.retry = null; }
      // proactive climb to the planned cruise level once established after departure, then "no speed restrictions" through 10000
      if (st.calls.dep && cruise > 6000 && !st.calls.cl && alt > 2500 && alt < cruise - 1000) { st.calls.cl = true; st.alt = { ft: cruise, at: now }; const sidN = procOf(plan).sid; say(sidN && ph.climbVia ? ph.climbVia(sidN, cruise) : ph.climb(cruise), false, null, "climb"); }
      if (st.calls.cl && !st.calls.nospd && alt > 10000) { st.calls.nospd = true; say(ph.noSpd, false); }
      // top of descent (3 nm per 1000 ft to 5000 plus 10 nm): descend to the transition altitude with QNH and the expected approach
      if (arr && cruise > 6000 && !st.calls.tod && alt > TRANS_ALT + 500 && Number.isFinite(an) && p.arr_nm !== null && p.arr_nm !== undefined && an > 14 && ((Number.isFinite(togo) ? togo : an) <= (alt - TRANS_ALT) / 1000 * 3 + 10)) {
        st.calls.tod = true; st.alt = { ft: TRANS_ALT, at: now };
        const w = this.wxNow(arr), starN = procOf(plan).star, tq = w && w.qnh ? w.qnh : "", trw = cleanRunway(plan.arrival_runway); say(starN && ph.todVia ? ph.todVia(starN, TRANS_ALT + " feet", tq, trw) : ph.tod(TRANS_ALT + " feet", tq, trw), false, null, "tod");
      }
      // traffic information (one call per tick, 2 min per pair, nothing during the TA/RA window)
      if (now > st.grace) {
        for (const [k2, o] of this.clients) {
          if (k2 === key || !o.pos || now - o.seen > 15_000 || o.pos.phase !== "air" || secOf(o) !== secOf(c)) continue;
          const pk = key + "|" + k2;
          if (now - (this.tinfo.get(pk) || 0) < 120_000) continue;
          const ti = trafficInfo(p, o.pos);
          if (!ti) continue;
          this.tinfo.set(pk, now); if (this.tinfo.size > 500) for (const [k, v] of this.tinfo) if (now - v > 600_000) this.tinfo.delete(k);
          const mdl = String(o.pos.airplane_model || "").replace(/[^\w .\/-]/g, "").trim().slice(0, 20);
          say(ph.traffic(mdl, ti), false);
          break;
        }
      }
      // follow-ups: "Unable" retries later; no readback after 20 s (only for pilots who do answer) -> "Confirm: ..."; deviating from the assigned altitude
      const pd = st.pend;
      if (pd) {
        const pm = this.msgs.get(pd.id);
        if (!pm || pm.status === "wilco" || pm.status === "roger" || pm.status === "unable") st.pend = null;
        else if (!pd.asked && c.replied && now - pd.at > 20_000) { pd.asked = true; say(ph.confirm(pd.text), false); }
      }
      { const a = st.alt, vs = Number(p.vertical_speed_ft_min) || 0;
        if (a && now > st.grace && p.terminal !== true && !(st.gr.land > now) && ((vs > 300 && alt > a.ft + 500) || (vs < -300 && alt < a.ft - 500))) {
          if (!st.altBad) st.altBad = now;
          else if (now - st.altBad > 15_000 && now - (st.altSaid || 0) > 120_000) { st.altSaid = now; say(ph.confAlt(altSay(a.ft)), false); }
        } else st.altBad = 0; }
      // arrival handoffs: approach, then tower (once each per approach; reset when far away again)
      this.wpTrack(c, st, p, now, say, ph, cur, an);
      if (arr && Number.isFinite(an) && p.arr_nm !== null && p.arr_nm !== undefined) {
        if (an > 45) { st.calls.app = false; st.calls.twr = false; st.calls.spd = false; }
        else if (an <= 12 && !st.calls.twr && (!st.ils || st.vec === 2 || an <= 6)) {   // with vectors the tower comes after the ILS clearance
          st.calls.twr = true; st.calls.app = true; const f = this.pf(p.fq_arr, arr, ["TWR"]); say(ph.tower(f), false, "Tower" + (f ? " " + f : ""));
        } else if (an <= 35 && an > 12 && !st.calls.app) {
          st.calls.app = true; st.alt = null; const f = this.pf(p.fq_arr, arr, ["APP", "DEP"]); say(ph.approach(f), false, "Approach" + (f ? " " + f : ""));
          const er = cleanRunway(plan.arrival_runway); if (er) say(ph.expectRwy(er), false);
          const aw = this.wxNow(arr); if (aw && aw.qnh) say(ph.qnh(aw.qnh), false);
          if (alt < 12000 && !st.calls.spd) { st.calls.spd = true; say(ph.spd(220), false, null, "spd"); }
        }
        // approach vectoring (needs the airport + OSM runway ends: silent when unavailable)
        const vr = cleanRunway(plan.arrival_runway);
        if (an <= 70 && vr && !(st.ils && st.ils.rwy === vr) && !st.ilsP && now > (st.ilsTry || 0)) {
          st.ilsP = this.ilsFor(arr, vr).then(v => { st.ils = v; if (!v) st.ilsTry = Date.now() + 120_000; }, () => { st.ilsTry = Date.now() + 120_000; }).finally(() => { st.ilsP = null; });
        }
        if (st.calls.app && !st.calls.twr && st.ils) this.vecTrack(key, c, st, p, now, say, ph, alt);
        if (an > 45) { st.vec = 0; st.vecN = 0; }
      }
    } else {
      if (prev === "air") {   // touchdown
        st.landedAt = now; st.calls = {}; st.alt = null; st.pend = null; st.retry = null; st.vec = 0; st.vecN = 0; st.ils = null;
        const lr = onRwys[0] || cleanRunway(plan.arrival_runway) || st.landRwy;
        const cleared = st.gr.land > now;
        const busy = lr && apt && this.occupant(key, apt, lr, now);
        if (!st.grace || now > st.grace) {
          if (!cleared || busy) this.violate(key, c, st, "landing", apt, lr, now, () => say(ph.vLand(lr), true));
          else this.repAdd(key, REP.landing, now);
        }
        st.gr.land = 0; st.gr.taxi = now + 30 * 60_000;
        const lapt = up(p.rwy_apt) || arr;   // after touchdown apt may fall back to the departure airport (no runway match): the arrival is the right one
        if (lapt && lapt === arr && /^[A-Z]{4}$/.test(lapt)) { st.rollout = lapt; st.vac = { n: 0, at: 0, ex: null }; }   // vacate instruction first, the taxi route to the gate follows once the runway is clear
        c.emerg = null;   // an emergency ends on the ground (its landing is never a violation)
        if (cleared && !busy && lapt && lapt === arr) { const f = this.pf(p.fq_arr, arr, ["GND"]); say(ph.welcome(apt, f), false, "Ground" + (f ? " " + f : "")); }
      } else if (now > st.grace) {
        if (cur === "ground" && gs >= 10 && !(st.gr.taxi > now) && !(st.gr.takeoff > now))
          this.violate(key, c, st, "taxi", apt, "", now, () => say(ph.vTaxi, true));
        if (cur === "runway" && !(st.gr.takeoff > now) && now - st.landedAt > 120_000 && (st.gr.taxi > now ? (gs > 35 || (st.vac && st.vac.n >= 3)) : (p.on_rwy || gs >= 15)))   // taxi clearance includes crossing / entering runways (as with a human controller); only > 35 kt counts as a takeoff attempt, or staying on the runway after the vacate calls
          this.violate(key, c, st, "runway", apt, onRwys[0] || "", now, () => say(ph.vRunway(spokenRwy(onRwys[0] || "")), true));
      }
    }
    if (st.rollout && cur !== "air" && prev !== "air") this.vacateStep(key, c, st, p, cur, gs, now, ph);
    if (c.viol && now - c.viol.at > VIOL_SHOW_MS) c.viol = null;
    return out;
  }

  // Clearances as the strip shows them (set by a human controller, or by the auto-ATC's answers)
  clrOf(c, now) {
    const st = c.st, g = (st && st.gr) || {};
    return { cross: g.cross > now, taxi: g.taxi > now, takeoff: g.takeoff > now, land: g.land > now, alt: st && st.alt ? st.alt.ft : null };
  }
  // Human-controlled airport: no calls to the pilot, only a tag for the controller (taxi / runway = takeoff / landing / altitude without clearance).
  humanTrack(key, c, st, prev, cur, now, apt) {
    const p = c.pos, g = st.gr, plan = c.plan || {}, gs = Number(p.ground_speed) || 0, quiet = () => {};
    const onRwys = String(p.rwy_on || "").split("/").map(cleanRunway).filter(Boolean);
    if (cur === "air") {
      if (prev && prev !== "air") { st.airAt = now; if (g.takeoff > now) { this.opsCredit(apt, now); this.repAdd(key, REP.takeoff, now); } g.taxi = 0; g.takeoff = 0; }
      if (!st.airAt) st.airAt = now;
      const vs = Number(p.vertical_speed_ft_min) || 0, alt = Number(p.altitude_ft) || 0, a = st.alt;
      if (now > st.grace && p.terminal !== true && !(g.land > now)) {
        // with an assigned altitude: going through it; without one: a sustained climb/descent after the first 3 minutes of flight
        const bad = a ? ((vs > 300 && alt > a.ft + 500) || (vs < -300 && alt < a.ft - 500)) : (now - st.airAt > 180_000 && Math.abs(vs) > 500);
        if (bad) { if (!st.altBad) st.altBad = now; if (now - st.altBad > 15_000) this.violate(key, c, st, "alt", apt, "", now, quiet); } else st.altBad = 0;
      }
    } else {
      st.airAt = 0; st.altBad = 0;
      if (prev === "air") {   // touchdown
        st.landedAt = now;
        const lr = onRwys[0] || cleanRunway(plan.arrival_runway) || "";
        if (now > st.grace && !(g.land > now)) this.violate(key, c, st, "landing", apt, lr, now, quiet);
        else if (g.land > now && !(Number(p.landing_fpm) <= HARD_LANDING_FPM)) { this.opsCredit(apt, now); this.repAdd(key, REP.landing, now); }
        g.land = 0; g.taxi = now + 30 * 60_000; st.alt = null;   // like the auto-ATC: taxi to the gate is free after landing
        c.emerg = null;
      } else if (now > st.grace) {
        if (cur === "ground" && gs >= 10 && !(g.taxi > now) && !(g.takeoff > now)) this.violate(key, c, st, "taxi", apt, "", now, quiet);
        if (cur === "runway" && !(g.takeoff > now) && now - (st.landedAt || 0) > 120_000 && (g.taxi > now ? gs > 35 : (p.on_rwy || gs >= 15))) this.violate(key, c, st, "runway", apt, onRwys[0] || "", now, quiet);   // a human taxi clearance includes entering/crossing runways; only > 35 kt counts as a takeoff attempt
      }
    }
  }

  violate(key, c, st, type, apt, rwy, now, notify) {
    if (c.emerg && now < c.emerg.until) return;
    const v = st.viol[type], firstOne = !v || now - (v.logged || 0) > 300_000;   // a new episode (not the same one still going on)
    if (!v || now - v.said > VIOL_RENEW_MS) { st.viol[type] = { said: now }; notify(); }
    if (!v || now - v.logged > 60_000) {
      st.viol[type] = { said: st.viol[type].said, logged: now };
      { const g = st.gr || {}, r = t => Math.max(0, Math.round(((t || 0) - now) / 1000)); this.violations.push({ at: now, callsign: normCallsign(c.plan.callsign ?? c.pos.callsign), icao: c.pos.icao_address, type, airport: apt, runway: rwy, human: !!this.humanCovers(c, apt || up(c.plan.departure_airport)), phase: c.pos.phase, prev: st.ph, gs: Math.round(Number(c.pos.ground_speed) || 0), on_rwy: c.pos.on_rwy ?? null, rwy_on: c.pos.rwy_on ?? null, clr_s: { taxi: r(g.taxi), takeoff: r(g.takeoff), land: r(g.land) }, since_landing_s: st.landedAt ? Math.round((now - st.landedAt) / 1000) : null }); }
      if (this.violations.length > MAX_VIOL) this.violations.shift();
      if (firstOne) this.repAdd(key, -(REP_VIOL[type] || 5), now);   // score drop only (tags and calls stay)
    }
    c.viol = { type, at: now }; c.lastViol = { type, at: now };
    if (rwy && (type === "runway" || type === "landing")) {   // the runway counts as occupied for everybody else
      const k = rwyKey(apt, rwy), l = this.rwy.get(k);
      if (!l || l.key === key) this.rwy.set(k, { key, type: "viol", until: now + 30_000 });
    }
  }

  trafficList(key, lat, lon, rad, max, vm) {
    let out = []; const fs = this.friendSet(key);
    for (const [ck, c] of this.clients) {
      const pos = c.pos;
      if (!pos || secOf(c) !== vm) continue;   // members and public never see each other
      const d = haversineMi(lat, lon, pos.latitude, pos.longitude);
      if (d <= rad) {
        const callsign = normCallsign(c.plan.callsign ?? pos.callsign);
        out.push({ ...pos, ...c.plan, callsign, ...towerFields(callsign), ...(fs && !c.bot && this.pkey(ck).startsWith("a:") && fs.has(this.pkey(ck).slice(2)) ? { friend: true } : {}), member: !!c.member, stars: this.starsFor(ck), stripes: this.stripesFor(ck), ...(c.bot ? (c.nick ? { nick: c.nick } : {}) : this.nickOf(ck) ? { nick: this.nickOf(ck) } : {}), has_route: !!c.route, has_taxi: !!(c.taxi && Date.now() < c.taxi.until), ...this.handFields(c), freq: c.pos.freq || "", assigned_squawk: c.assigned ? c.assigned.squawk : null, emergency: !!(c.emerg && Date.now() < c.emerg.until), no_clnc: !!(c.viol && Date.now() - c.viol.at < VIOL_SHOW_MS), can_timeout: !!(c.lastViol && Date.now() - c.lastViol.at < TIMEOUT_VIOL_MS), clnc: c.viol && Date.now() - c.viol.at < VIOL_SHOW_MS ? c.viol.type : "", clr: this.clrOf(c, Date.now()), ...(ck === key ? { self: true } : {}), ...procOf(c.plan), ...this.exitHint(pos), distance_miles: Math.round(d * 10) / 10 });
      }
    }
    // one symbol per airport; its staffed roles are listed in `positions`
    const byApt = new Map();
    for (const t of this.towers.values()) {
      const a = t.apt || t.name;
      let g = byApt.get(a); if (!g) byApt.set(a, g = { anchor: null, roles: [] });
      if ((t.pos || "TWR") === "APT") g.anchor = t; else g.roles.push(t);
    }
    for (const [a, g] of byApt) {
      const base = g.anchor || g.roles[0];
      if (secOf(base) !== vm) continue;
      const d = haversineMi(lat, lon, base.latitude, base.longitude);
      if (d > rad) continue;
      const e = towerAircraft({ ...base, name: a, pos: "APT", holder: undefined, freq: "" }, d);
      e.positions = g.roles.map(r => ({ pos: r.pos || "TWR", freq: r.freq || "", ...(r.pos === "CTR" ? { radius: aspNm(r) } : {}), ...(r.poly ? { poly: true } : {}), ...(r.freq ? this.freqRoster(r.freq, vm) : {}), claimed: !!r.holder, hid: r.holder ? hid(r.holder) : "", ctl: r.holder ? (r.ctl || "") : "", nick: r.holder ? (r.nick || "") : "" }));
      e.owner_hid = g.anchor && g.anchor.owner ? hid(g.anchor.owner) : "";
      e.gold = !!(g.anchor && g.anchor.ev); e.ev_owner = g.anchor && g.anchor.evOwner ? g.anchor.evOwner : "";
      { const ok = g.anchor && g.anchor.owner ? this.holderKey.get(g.anchor.owner) : null; e.owner_stars = ok ? this.starsFor(ok) : null; e.owner_stripes = ok ? this.stripesFor(ok) : null; }
      e.bans = g.anchor && g.anchor.bans ? Object.values(g.anchor.bans).map(b => ({ hid: b.hid, pos: b.pos })) : [];
      e.claimed = g.roles.some(r => r.holder);
      e.approval = !!(g.anchor && g.anchor.approval);
      e.pending = g.anchor && g.anchor.pend ? Object.values(g.anchor.pend).filter(p => Date.now() - p.at <= PEND_TTL_MS).map(p => ({ hid: p.hid, pos: p.pos, name: p.name || "" })) : [];
      out.push(e);
    }
    out.sort((a, b) => a.distance_miles - b.distance_miles);
    const truncated = out.length > max;
    return { out: out.slice(0, max), truncated };
  }

  crashList(vm) {
    return [...this.crashes.values()].filter(x => secOf(x) === vm).map(x => ({ callsign: x.callsign, icao_address: x.icao, latitude: x.latitude, longitude: x.longitude, landing_fpm: x.landing_fpm, reason: x.reason || "hard_landing", at: x.at, until: x.until }));
  }

  trafficAlerts(key, c) {
    const now = Date.now(), out = [], hit = new Set();
    for (const [k2, o] of this.clients) {
      if (k2 === key || !o.pos || now - o.seen > 15_000 || secOf(o) !== secOf(c)) continue;
      const al = computeTA(c.pos, o.pos);
      if (!al) continue;
      const pk = key + "|" + k2, pair = key < k2 ? pk : k2 + "|" + key, who = { callsign: normCallsign(o.plan.callsign ?? o.pos.callsign), icao_address: o.pos.icao_address };
      const { dz_cpa, ...f } = al;
      if (al.level === "ra") {   // both aircraft get opposite senses: decided once per pair, kept while the RA lasts
        let r = this.ra.get(pair);
        if (!r || now - r.last > 20_000) { r = { last: now, lowClimbs: key < k2 ? dz_cpa <= 0 : dz_cpa >= 0, sent: {} }; this.ra.set(pair, r); }
        r.last = now; hit.add(pair);
        if (now - (r.sent[key] || 0) < RA_REPEAT_MS) continue;
        r.sent[key] = now;
        out.push({ ...f, sense: (key < k2) === r.lowClimbs ? "climb" : "descend", ...who });
        continue;
      }
      const r = this.ra.get(pair);
      if (r && now - r.last < 20_000) continue;   // RA just ended: "clear of conflict" instead of a new TA
      if (now - (this.ta.get(pk) || 0) < TA_COOLDOWN_MS) continue;
      this.ta.set(pk, now);
      out.push({ ...f, ...who });
    }
    return out.sort((x, y) => (x.level === "ra" ? 0 : 1) - (y.level === "ra" ? 0 : 1) || x.tau_s - y.tau_s).slice(0, 2);
  }
  // RA no longer needed for this aircraft: [{callsign, icao_address}] (once per RA)
  raClear(key, c) {
    const now = Date.now(), out = [];
    for (const [pair, r] of this.ra) {
      if (!r.sent[key] || now - r.last < 3_000) continue;   // still (recently) in conflict
      const [a, b] = pair.split("|"), k2 = a === key ? b : a;
      if (a !== key && b !== key) continue;
      const hitNow = this.clients.get(k2) && c.pos && computeTA(c.pos, this.clients.get(k2).pos);
      if (hitNow && hitNow.level === "ra") continue;
      delete r.sent[key];
      const o = this.clients.get(k2);
      out.push({ callsign: o ? normCallsign(o.plan.callsign ?? (o.pos && o.pos.callsign)) : "", icao_address: o && o.pos ? o.pos.icao_address : "" });
    }
    return out;
  }

  // Mid-air collision: two airborne aircraft of the same section touch (< 0.03 nm = 180 ft, < 100 ft vertical, swept between uploads).
  // Formation flying (relative speed < 20 kt) is exempt. Both crash: removed from traffic, X on the radar, timeout (strike rules) for both.
  midair(key, c, now) {
    const air = q => q && q.phase !== "ground" && q.phase !== "runway";
    if (!air(c.pos)) return false;
    const A = { la: Number(c.pos.latitude), lo: Number(c.pos.longitude), h: Number(c.pos.heading_true), g: Number(c.pos.ground_speed), z: Number(c.pos.altitude_ft), v: Number(c.pos.vertical_speed_ft_min) || 0 };
    if (![A.la, A.lo, A.h, A.g, A.z].every(Number.isFinite) || A.g < 40) return false;
    for (const [k2, o] of this.clients) {
      if (k2 === key || !air(o.pos) || now - o.seen > 5_000 || secOf(o) !== secOf(c)) continue;
      const B = { la: Number(o.pos.latitude), lo: Number(o.pos.longitude), h: Number(o.pos.heading_true), g: Number(o.pos.ground_speed), z: Number(o.pos.altitude_ft), v: Number(o.pos.vertical_speed_ft_min) || 0 };
      if (![B.la, B.lo, B.h, B.g, B.z].every(Number.isFinite) || B.g < 40) continue;
      const rad = Math.PI / 180, x = (B.lo - A.lo) * 60 * Math.cos((A.la + B.la) / 2 * rad), y = (B.la - A.la) * 60;
      if (Math.abs(x) > 1 || Math.abs(y) > 1 || Math.abs(B.z - A.z) > 500) continue;
      const rvx = (B.g * Math.sin(B.h * rad) - A.g * Math.sin(A.h * rad)) / 3600, rvy = (B.g * Math.cos(B.h * rad) - A.g * Math.cos(A.h * rad)) / 3600, v2 = rvx * rvx + rvy * rvy;
      if (Math.sqrt(v2) * 3600 < 20) continue;
      const t = Math.max(-3, Math.min(1.5, -(x * rvx + y * rvy) / v2));
      if (Math.hypot(x + rvx * t, y + rvy * t) > 0.03 || Math.abs(B.z - A.z + (B.v - A.v) / 60 * t) > 100) continue;
      for (const hd of new Set([...this.handlersOf(c, now), ...this.handlersOf(o, now)])) { const ck = this.holderKey.get(hd); if (ck) this.demote(ck, now); }
      for (const [k, q] of [[key, c], [k2, o]]) {
        const lat = Number(q.pos.latitude), lon = Number(q.pos.longitude);
        const lk = this.lockFor(k, "midair", now, { latitude: lat, longitude: lon });
        const cr = { key: k, icao: q.pos.icao_address, callsign: normCallsign(q.plan.callsign ?? q.pos.callsign), latitude: lat, longitude: lon, member: !!q.member, sec: secOf(q), landing_fpm: 0, reason: "midair", at: now, until: lk.until };
        this.crashes.set(k, cr); this.ctx.storage.put("crash:" + k, cr);
        this.clients.delete(k);
      }
      return true;
    }
    return false;
  }

  // Controllers handling an aircraft: its accepted handler, else the live roles whose airspace holds it (airborne: TWR/APP, ground: DEL/GND/TWR), else CTR. -> Set of holder ids
  handlersOf(c, now) {
    const h = this.handlerOf(c);
    if (h) return new Set([h.holder]);
    const air = c.pos.phase !== "ground" && c.pos.phase !== "runway", ok = air ? ["TWR", "APP", "CTR"] : ["GND", "TWR"];
    const roles = [...this.towers.values()].filter(t => t.holder && ok.includes(t.pos) && now - t.at <= POS_TTL_MS && secOf(t) === secOf(c));
    const la = Number(c.pos.latitude), lo = Number(c.pos.longitude);
    const within = r => this.aspCheck(r, la, lo).ok;
    const cover = roles.filter(r => r.pos !== "CTR" && within(r));
    return new Set((cover.length ? cover : roles.filter(r => r.pos === "CTR" && within(r))).map(r => r.holder));
  }
  // Loss of separation (the red blinking circle on the radar: < 3 nm and < 1000 ft; < 1 nm / 500 ft near an airport): 1 ATC violation on the account of
  // every controller handling either aircraft (once per controller per pair episode; a new episode after 5 min apart).
  separation(key, c, now) {
    const ok = q => q && q.phase !== "ground" && q.phase !== "runway" && Number(q.ground_speed) >= 60 && Number.isFinite(Number(q.altitude_ft)) && Number.isFinite(Number(q.heading_true));
    if (!ok(c.pos)) return;
    const A = c.pos, rad = Math.PI / 180;
    for (const [k2, o] of this.clients) {
      if (k2 === key || o.bot || c.bot || !ok(o.pos) || now - o.seen > 15_000 || secOf(o) !== secOf(c)) continue;   // no separation violations against bots
      const B = o.pos, x = (B.longitude - A.longitude) * 60 * Math.cos((A.latitude + B.latitude) / 2 * rad), y = (B.latitude - A.latitude) * 60;
      const rvx = B.ground_speed * Math.sin(B.heading_true * rad) - A.ground_speed * Math.sin(A.heading_true * rad), rvy = B.ground_speed * Math.cos(B.heading_true * rad) - A.ground_speed * Math.cos(A.heading_true * rad);
      if (Math.hypot(rvx, rvy) < 20) continue;
      const t = A.terminal === true || B.terminal === true;
      if (Math.hypot(x, y) >= (t ? 1 : 3) || Math.abs(A.altitude_ft - B.altitude_ft) >= (t ? 500 : 1000)) continue;
      const pair = key < k2 ? key + "|" + k2 : k2 + "|" + key, e = this.sepV.get(pair);
      if (e && now - e.last <= 300_000) { e.last = now; continue; }
      this.sepV.set(pair, { last: now });
      const hs = new Set([...this.handlersOf(c, now), ...this.handlersOf(o, now)]);
      for (const hd of hs) {
        const ck = this.holderKey.get(hd); if (!ck) continue;
        this.repAdd(ck, -REP.atcSep, now); const pf = this.profGet(ck); pf.cviol += 1; pf.saved = now; this.ctx.storage.put("prof:" + this.pkey(ck), pf);
      }
    }
  }

  // ---- WebSocket (Hibernation API). Message in: {id, method, path, body} -> same handlers as HTTP, reply {id, status, body}.
  // {sub:{lat,lon,radius_miles}} subscribes the socket to pushed traffic ({push:"traffic", ...} = body of GET /api/traffic).
  acceptSocket(request) {
    const key = (request.headers.get("X-API-Key") || "").trim();
    const holder = String(new URL(request.url).searchParams.get("holder") || "").slice(0, 80);
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({ key, holder, sub: null, member: request.headers.get("X-Member") === "1", sec: reqSec(request), atc: request.headers.get("X-Atc") || "n", atcRaw: request.headers.get("X-Atc-Raw") || "", atcName: request.headers.get("X-Atc-Name") || "", ip: request.headers.get("X-IP") || "" });
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    this.startPush();
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  startPush() {
    if (this.pushTimer) return;
    this.pushTimer = setInterval(() => this.pushAll().catch(() => {}), PUSH_MS);
  }
  async pushAll() {
    const socks = this.ctx.getWebSockets();
    if (!socks.length) { clearInterval(this.pushTimer); this.pushTimer = null; return; }
    this.purge();
    const cache = new Map();
    for (const ws of socks) {
      const a = ws.deserializeAttachment() || {};
      if (!a.sub) continue;
      const sk = secOf(a) + "|" + a.key + "|" + a.sub.lat + "|" + a.sub.lon + "|" + a.sub.rad + "|" + a.sub.max;
      let body = cache.get(sk);
      if (!body) { body = JSON.stringify({ push: "traffic", ...this.trafficBody(a.key, a.sub.lat, a.sub.lon, a.sub.rad, a.sub.max, secOf(a)) }); cache.set(sk, body); }
      try { ws.send(body); } catch (e) {}
    }
  }
  trafficBody(key, lat, lon, rad, max, vm) {
    const { out, truncated } = this.trafficList(key, lat, lon, rad, Math.max(1, Math.min(MAX_TRAFFIC, Number(max) || MAX_TRAFFIC)), vm);
    const grp = new Map(); for (const c of this.clients.values()) if (c.pos) grp.set(c.pos.icao_address, secOf(c));
    const same = icao => grp.has(icao) ? grp.get(icao) === vm : vm !== "net";
    const atc_messages = [...this.msgs.values()].filter(x => !x.bc && (x.kind === "freq" ? secOf(x) === vm : same(x.icao))).map(x => ({ id: x.id, icao_address: x.icao, text: x.text, kind: x.kind, urgent: !!x.urgent, status: x.status, at: x.at, freq: x.freq || "", ...(x.kind === "freq" ? { n: x.n || 0 } : {}) }));
    const voice_clips = [...this.clips.values()].filter(v => v.dir === "up" && same(v.icao)).map(v => ({ id: v.id, icao_address: v.icao, callsign: v.callsign, ms: v.ms, at: v.at, freq: v.freq || "" }));
    return { aircraft: out, traffic: out, truncated, active_clients: [...this.clients.values()].filter(c => secOf(c) === vm).length, atc_messages, crashes: this.crashList(vm), voice_clips };
  }

  // ---- ATIS (per open tower): letter, runways, frequencies, remarks + METAR from aviationweather.gov (cached 5 min)
  async weather(name) {
    if (!/^[A-Z]{4}$/.test(name)) return null;
    const now = Date.now(), c = this.wx.get(name);
    if (c && now - c.at < 300_000) return c.w;
    let w = c ? c.w : null, ok = false;
    try {
      const r = await fetch("https://aviationweather.gov/api/data/metar?ids=" + name + "&format=raw", { signal: AbortSignal.timeout(4000) });
      if (r.ok) { w = parseMetar(await r.text()) || null; ok = true; }
    } catch (e) {}
    this.wx.set(name, { at: ok ? now : now - 240_000, w });   // failed fetch: keep the old data, retry in 1 min
    return w;
  }
  // ---- AI bots: advanced lazily, only when somebody calls the Hub (no timers, no alarms); they show up as flagged pseudo-clients
  botHearMsg(c, m) {
    const b = this.bots.get(c.botId);
    if (!b) return;
    const r = botHear(b, m.text, parseAlt);
    if (r.alt && c.st) c.st.alt = { ft: r.alt, at: Date.now() };
  }
  // a bot sends a request as a pilot would: the normal request endpoint decides between a human controller (strip) and the auto-ATC
  botRequest(k, c, w) {
    return this.fetch(new Request("https://hub.internal/api/atc/request", { method: "POST", headers: { "X-API-Key": k, "Content-Type": "application/json", "X-Sec": secOf(c), "X-Member": c.member ? "1" : "0", "X-Atc": "n", "X-IP": "bot" }, body: JSON.stringify({ ...w, lang: "en" }) })).catch(() => {});
  }
  // the controller a bot would be tuned to: ground, tower or approach/centre of the airport it is dealing with (a staffed human position first)
  botFreq(c, b) {
    const s = b.s, o = s.leg === 0 ? b.def.dep : b.def.arr, d = s.leg === 0 ? b.def.arr : b.def.dep, ph = c.pos.phase, nm = Number(c.pos.arr_nm);
    let apt = o, roles = ["TWR", "ALL"];
    if (ph === "ground") roles = s.mode === "hold" ? ["TWR", "GND", "ALL"] : ["GND", "TWR", "ALL"];
    else if (ph === "air") { apt = nm <= 50 ? d : o; roles = nm <= 12 ? ["TWR", "ALL"] : ["APP", "TWR", "CTR", "ALL"]; }
    return normFreq(this.pf("", apt, roles)) || "118.000";
  }
  saveBots() { this.botSaved = Date.now(); return this.ctx.storage.put("bots", { seq: this.botSeq, list: [...this.bots.values()].map(b => ({ ...b, G: undefined, h: undefined })) }); }   // the (static, bigger) ground plans live under botg:<id>
  dropBot(id) { this.bots.delete(id); this.clients.delete("bot:" + id); this.ctx.storage.delete("botg:" + id); }
  advanceBots(now) {
    if (!this.bots.size || now - this.botT < 1000) return;
    const env = { lock: this.botRwy, skipLocks: this.botT > 0 && now - this.botT > 120_000, on: (b, ev, t) => {   // clearance bookkeeping a tracked pilot gets from humanTrack
      const cc = this.clients.get("bot:" + b.id); if (!cc || !cc.st) return;
      if (ev === "liftoff") { cc.st.gr.takeoff = 0; cc.st.gr.taxi = 0; }
      else if (ev === "touchdown") { cc.st.gr.land = 0; cc.st.gr.taxi = t + 30 * 60_000; cc.st.alt = null; }
    } };   // after a long gap the runway locks are meaningless
    this.botT = now;
    for (const [k0, l] of this.botRwy) if (l.until < now - 600_000) this.botRwy.delete(k0);
    for (const [id, b] of [...this.bots]) {
      const k = "bot:" + id;
      const cc = this.clients.get(k) || (b.s.mode === "wait" ? null : { bot: true, plan: botPlan(b), pos: botPos(b, now), sec: b.def.sec || "expert", member: b.def.sec === "net", st: { gr: {} } });
      if (cc && cc.pos && cc.st) {   // which controllers of the airports involved cover this flight right now
        const s = b.s, o = s.leg === 0 ? b.def.dep : b.def.arr, d = s.leg === 0 ? b.def.arr : b.def.dep;
        b.h = { gnd: true, twr: true,   // bots always ask and wait, like pilots (a human strip or the auto-ATC answers)
           air: this.humanCovers(cc, o, "climb") || this.humanCovers(cc, d, "descent"), dst: this.humanCovers(cc, d, "descent"), land: true, gr: cc.st.gr, alt: cc.st.alt ? cc.st.alt.ft : null };
      } else b.h = null;
      if (botAdvance(b, now, env) === "done") { this.dropBot(id); this.botSaved = 0; continue; }
      if (b.s.mode === "wait") { this.clients.delete(k); continue; }
      let c = this.clients.get(k);
      if (!c) this.clients.set(k, c = { bot: true, botId: id, lang: "en", plan: {}, route: null, assigned: null, sec: b.def.sec || "expert", member: b.def.sec === "net", st: { gr: {}, ph: null, at: 0, lat: 0, lon: 0, grace: now + GRACE_MS, calls: {}, viol: {}, landedAt: 0, landRwy: "" } });
      c.plan = botPlan(b); c.nick = b.def.nick || ""; c.pos = botPos(b, now); c.seen = now; c.pos.freq = this.botFreq(c, b);
      if (c.routeLeg !== b.s.leg) {   // the flown route as a purple line when the bot is tapped on the map (same record as a pilot's SimBrief route)
        const o = b.s.leg === 0 ? b.A : b.B, d = b.s.leg === 0 ? b.B : b.A, w = (b.def.wps || []).map(x => [x.lat, x.lon, null, ""]);
        if (b.s.leg === 1) w.reverse();
        c.routeLeg = b.s.leg; c.route = { points: [[o.lat, o.lon, null, b.s.leg === 0 ? b.def.dep : b.def.arr], ...w, [d.lat, d.lon, null, b.s.leg === 0 ? b.def.arr : b.def.dep]], route: "", at: now };
      }
      if (b.s.want && b.s.want.length) {
        const w = b.s.want.splice(0), sent = new Set();
        if (!env.skipLocks) for (const q of w.reverse()) if (!sent.has(q.type)) { sent.add(q.type); this.botRequest(k, c, q); }
      }
    }
    if (now - this.botSaved > 30_000) this.saveBots();
  }
  // airport reference point + elevation (aviationweather.gov, cached 24 h; a failure is retried after 2 min)
  async airportFor(icao) {
    const now = Date.now(), c = this.apts.get(icao);
    if (c && (c.a || now - c.at < 120_000)) return c.a;
    let a = null;
    try {
      const r = await fetch("https://aviationweather.gov/api/data/airport?ids=" + icao + "&format=json", { signal: AbortSignal.timeout(4000) });
      if (r.ok) { const j = await r.json(), o = Array.isArray(j) ? j[0] : j; if (o && Number.isFinite(Number(o.lat)) && Number.isFinite(Number(o.lon))) a = { lat: Number(o.lat), lon: Number(o.lon), elev: Math.round((Number(o.elev) || 0) * 3.281) }; }
    } catch (e) {}
    this.apts.set(icao, { at: now, a });
    return a;
  }
  // ILS frame of the arrival runway from the OSM runway ends around the airport (null when there is no data)
  async ilsFor(icao, rwy) {
    const a = await this.airportFor(icao);
    if (!a) return null;
    const g = await this.graphFor(icao, a.lat, a.lon);
    const e = g && runwayEnds(g, rwy);
    if (!e) return null;
    const rad = Math.PI / 180, y = Math.sin((e.far.lon - e.thr.lon) * rad) * Math.cos(e.far.lat * rad), x = Math.cos(e.thr.lat * rad) * Math.sin(e.far.lat * rad) - Math.sin(e.thr.lat * rad) * Math.cos(e.far.lat * rad) * Math.cos((e.far.lon - e.thr.lon) * rad);
    const hdg = (Math.atan2(y, x) / rad + 360) % 360, m = (parseInt(rwy, 10) * 10) % 360;
    return { thr: { lat: e.thr.lat, lon: e.thr.lon }, hdg, mv: n180(hdg - m), elev: a.elev, rwy };
  }
  // Approach vectors: intercept heading, descent to the intercept altitude, ILS clearance, sequence behind the aircraft ahead
  vecTrack(key, c, st, p, now, say, ph, alt) {
    const I = st.ils;
    if (!I || st.vec === 2) return;
    const la = Number(p.latitude), lo = Number(p.longitude), hd = Number(p.heading_true);
    if (![la, lo, hd].every(Number.isFinite)) return;
    const { along, cross } = ilsPos(I, la, lo), rel = n180(hd - I.hdg), lat = Math.abs(cross), D = Math.PI / 180;
    if (!(along > 0)) return;
    const mag = h => String(((Math.round(h - I.mv) % 360) + 360) % 360 || 360).padStart(3, "0");
    const clear = () => { st.vec = 2; st.alt = null; say(ph.clearIls(spokenRwy(I.rwy) || I.rwy), false, null, "ils"); };
    if (st.vec === 1) {
      if (lat <= 4 && Math.abs(rel) <= 60) clear();
      else if (now - st.vecAt > 240_000 && (st.vecN || 0) < 3) st.vec = 0;   // never got onto the course: vectors again
      return;
    }
    if (along > 30) return;
    if (lat <= 2 && Math.abs(rel) <= 30) { clear(); return; }   // already lined up (long straight-in)
    const s = cross < 0 ? 1 : -1;   // left of the course: turn right (heading above the course)
    let ang = 0, ai = 0;
    for (const a of [30, 45]) { ai = along - lat / Math.tan(a * D); if (a === 30 && ai > 14) return; if (ai >= (a === 30 ? 6 : 4)) { ang = a; break; } }
    if (!ang) return;   // too close to the course to build an intercept: leave the pilot alone
    const h = I.hdg + s * ang, right = n180(h - hd) > 0;
    const ia = Math.max(I.elev + 1500, Math.floor((I.elev + ai * 318) / 500) * 500), down = alt > ia + 400;
    st.vec = 1; st.vecAt = now; st.vecN = (st.vecN || 0) + 1;
    if (down) st.alt = { ft: ia, at: now };
    say(ph.vec(right ? "R" : "L", mag(h), down ? altSay(ia) : ""), false, null, "vec");
    // sequence: the nearest aircraft ahead on the same runway
    const arr = up((c.plan || {}).arrival_airport);
    let ahead = 0, lead = null;
    const dgo = x => x.route && x.st && x.st.wp ? routeToGo(x, x.pos, x.st.wp.i) : null;   // distance along the route (STAR included) when both aircraft have one
    const myG = dgo(c);
    for (const [k2, o] of this.clients) {
      if (k2 === key || !o.pos || !o.st || !o.st.ils || o.pos.phase !== "air" || now - o.seen > 15_000 || secOf(o) !== secOf(c) || up((o.plan || {}).arrival_airport) !== arr || o.st.ils.rwy !== I.rwy) continue;
      const q = ilsPos(o.st.ils, Number(o.pos.latitude), Number(o.pos.longitude));
      const oG = myG !== null ? dgo(o) : null, mine = oG !== null ? myG : along, theirs = oG !== null ? oG : q.along;
      if (q.along > 0 && theirs < mine) { ahead++; if (!lead || theirs > lead.along) lead = { along: theirs, mine, o }; }
    }
    if (lead) {
      const gap = Math.round(lead.mine - lead.along), who = String(lead.o.pos.airplane_model || "").replace(/[^\w .\/-]/g, "").trim().slice(0, 20) || normCallsign(lead.o.plan.callsign ?? lead.o.pos.callsign);
      say(ph.seq(ahead + 1, who, gap), false);
      if (gap < 5) say(ph.spd(180), false, null, "spd");
    }
  }
  // cached METAR for sync callers (refresh runs in the background)
  wxNow(name) {
    if (!/^[A-Z]{4}$/.test(name)) return null;
    const c = this.wx.get(name);
    if (!c || Date.now() - c.at > 300_000) this.weather(name).catch(() => {});
    return c ? c.w : null;
  }
  async atisFor(name) {
    const key = this.towerKey(name), t = key && this.towers.get(key);
    if (!t) return null;
    const apt = t.apt || t.name;
    const a = t.atis || (t.atis = { letter: "A", runways: "", frequencies: "", remarks: "", at: Date.now(), sig: "" });
    const w = await this.weather(apt);
    if (w) {
      const sg = wxSig(w);
      if (sg !== a.sig) { if (a.sig) { a.letter = nextLetter(a.letter); a.at = Date.now(); } a.sig = sg; await this.ctx.storage.put("tower:" + key, t); }
    }
    return { name: apt, letter: a.letter, runways: a.runways, frequencies: a.frequencies, remarks: a.remarks, updated: a.at, weather: w, wx_ok: !!w };
  }

  voiceListening() {
    const now = Date.now();
    for (const v of this.listeners.values()) if (v.on && now - v.at <= VOICE_LISTEN_MS) return true;
    return false;
  }
  addClip(dir, target, d) {
    const audio = String(d.audio || "");
    const id = "v" + Date.now().toString(36) + (++this.msgSeq).toString(36);
    const ms = Math.max(0, Math.min(20_000, Number(d.ms) || 0));
    const pos = target.pos || {};
    this.clips.set(id, { id, dir, icao: pos.icao_address, callsign: normCallsign(target.plan.callsign ?? pos.callsign), audio, mime: String(d.mime || "audio/mp4").slice(0, 40), ms, freq: dir === "up" ? (pos.freq || "") : "", at: Date.now(), delivered: false });
    // everyone tuned to the same frequency hears it (pilots too); untuned = no relay
    const f = dir === "up" ? (pos.freq || "") : normFreq(d.freq), nowT = Date.now();
    if (f) for (const o of this.clients.values()) {
      const q = o.pos;
      if (!q || secOf(o) !== secOf(target) || q.icao_address === pos.icao_address || q.voice === false || q.freq !== f || nowT - o.seen > 15_000) continue;
      const id2 = id + "r" + (++this.msgSeq).toString(36);
      this.clips.set(id2, { id: id2, dir: "down", icao: q.icao_address, callsign: normCallsign(target.plan.callsign ?? pos.callsign), audio, mime: String(d.mime || "audio/mp4").slice(0, 40), ms, freq: "", at: nowT, delivered: false });
    }
    while (this.clips.size > VOICE_MAX_CLIPS) this.clips.delete(this.clips.keys().next().value);
    return id;
  }

  voicePeers(sender, meta) {
    const peers = [];
    for (const other of this.ctx.getWebSockets()) {
      if (other === sender) continue;
      const oa = other.deserializeAttachment() || {};
      if (!oa.key || secOf(oa) !== secOf(meta)) continue;
      const pilot = this.clients.get(oa.key);
      if (meta.direction === "up") {
        if (this.activeAtcHolder(oa.holder) && (!oa.member || oa.atc === "1" || oa.atc === "n" || this.creds.has(oa.atcRaw || ""))) peers.push(other);
        else if (pilot && pilot.pos && pilot.pos.freq === meta.freq && pilot.pos.voice !== false) peers.push(other);
      } else if (meta.bcast) {   // controller speaks on a frequency: every pilot tuned to it (inside his airspace), and the other controllers on it
        if (pilot && pilot.pos && pilot.pos.freq === meta.freq && pilot.pos.voice !== false) { if (!this.airspaceBlock(meta.holder, pilot)) peers.push(other); }
        else if (oa.holder && oa.holder !== meta.holder && this.holderOnFreq(oa.holder, meta.freq)) peers.push(other);
      } else if (pilot && pilot.pos && pilot.pos.icao_address === meta.icao && pilot.pos.voice !== false && tunedTo(pilot.pos.freq, meta.freq)) peers.push(other);
      else if (meta.freq && pilot && pilot.pos && pilot.pos.icao_address !== meta.icao && pilot.pos.freq === meta.freq && pilot.pos.voice !== false && !this.airspaceBlock(meta.holder, pilot)) peers.push(other);   // other pilots on the same frequency hear it too (party line)
    }
    return peers;
  }
  async handleVoiceStream(ws, a, d) {
    const action = d.voice_stream;
    if (action === "start") {
      const pilot = this.clients.get(a.key);
      const direction = d.direction === "down" ? "down" : "up";
      const holder = String(d.holder || "");
      if (direction === "up" && (!pilot || !pilot.pos || !pilot.pos.freq)) return;
      const bcast = direction === "down" && !d.icao_address;   // no aircraft named = speak on the frequency
      if (direction === "down" && (!this.activeAtcHolder(holder) || (bcast && !this.holderOnFreq(holder, normFreq(d.freq))))) return;
      const meta = direction === "up"
        ? { direction, member: !!a.member, freq: pilot.pos.freq, icao: pilot.pos.icao_address, callsign: normCallsign(pilot.plan.callsign ?? pilot.pos.callsign), sender: a.key }
        : { direction, member: !!a.member, freq: normFreq(d.freq), icao: String(d.icao_address || "").toUpperCase(), bcast, holder, callsign: this.ctlName({ headers: new Headers({ "X-Member": a.member ? "1" : "0", "X-Atc": a.atc || "n", "X-Atc-Raw": a.atcRaw || "", "X-Atc-Name": a.atcName || "" }) }), sender: a.key };
      const peers = [...new Map(this.voicePeers(ws, meta).map(x => [(x.deserializeAttachment() || {}).key, x])).values()];
      const id = String(d.id || ("s" + Date.now().toString(36) + (++this.msgSeq).toString(36))).slice(0, 80);
      const stream = { id, meta, peers: peers.map(x => (x.deserializeAttachment() || {}).key).filter(Boolean), chunks: [], bytes: 0, at: Date.now(), ended: false };
      this.voiceStreams.set(id, stream);
      const event = JSON.stringify({ push: "voice_stream", event: "start", id, meta: { direction, freq: meta.freq, icao: meta.icao, callsign: meta.callsign, sampleRate: Number(d.sampleRate) || 16000 } });
      for (const peer of peers) { try { peer.send(event); } catch (e) {} }
      return;
    }
    const id = String(d.id || "");
    const stream = this.voiceStreams.get(id);
    if (!stream || (action !== "replay" && stream.meta.sender !== a.key)) return;
    if (action === "chunk") {
      const chunk = String(d.data || "");
      if (!chunk || chunk.length > 12000 || stream.bytes + chunk.length > 2_600_000 || stream.ended) return;
      stream.chunks.push(chunk); stream.bytes += chunk.length; stream.at = Date.now();
      const event = JSON.stringify({ push: "voice_stream", event: "chunk", id, data: chunk, seq: stream.chunks.length - 1 });
      { const done = new Set(); for (const peer of this.ctx.getWebSockets().reverse()) { const pa = peer.deserializeAttachment() || {}; if (stream.peers.includes(pa.key) && !done.has(pa.key)) { done.add(pa.key); try { peer.send(event); } catch (e) {} } } }
      return;
    }
    if (action === "end") {
      stream.ended = true; stream.at = Date.now();
      const event = JSON.stringify({ push: "voice_stream", event: "end", id, chunks: stream.chunks.length, at: stream.at });
      { const done = new Set(); for (const peer of this.ctx.getWebSockets().reverse()) { const pa = peer.deserializeAttachment() || {}; if (stream.peers.includes(pa.key) && !done.has(pa.key)) { done.add(pa.key); try { peer.send(event); } catch (e) {} } } }
      this.latestVoiceByPeer.set(a.key, id);
      for (const peerKey of stream.peers) this.latestVoiceByPeer.set(peerKey, id);
      return;
    }
    if (action === "replay") {
      if (!stream.ended || (a.key !== stream.meta.sender && !stream.peers.includes(a.key))) return;
      try { ws.send(JSON.stringify({ push: "voice_stream", event: "replay_start", id, meta: stream.meta })); } catch (e) {}
      for (let i = 0; i < stream.chunks.length; i++) { try { ws.send(JSON.stringify({ push: "voice_stream", event: "chunk", id, data: stream.chunks[i], seq: i })); } catch (e) {} }
      try { ws.send(JSON.stringify({ push: "voice_stream", event: "replay_end", id, chunks: stream.chunks.length })); } catch (e) {}
    }
  }
  async webSocketMessage(ws, raw) {
    this.startPush();
    const a = ws.deserializeAttachment() || {};
    let d; try { d = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw)); } catch (e) { return; }
    if (!d || typeof d !== "object") return;
    // Low-latency PTT transport: clients send short independently playable PCM16 chunks.
    // Events are relayed only to the sender's authorized radio peers; completed streams
    // remain briefly available for synchronized replay by those same peers.
    if (typeof d.voice_stream === "string") {
      await this.handleVoiceStream(ws, a, d);
      return;
    }
    if (d.sub !== undefined) {
      const s = d.sub, lat = Number(s && s.lat) || 0, lon = Number(s && s.lon) || 0, rad = Number(s && s.radius_miles) || 250;
      const max = Math.max(1, Math.min(MAX_TRAFFIC, Number(s && s.max) || MAX_TRAFFIC));
      a.sub = s ? { lat, lon, rad, max } : null; ws.serializeAttachment(a);
      if (a.sub) { try { ws.send(JSON.stringify({ push: "traffic", ...this.trafficBody(a.key, lat, lon, rad, max, secOf(a)) })); } catch (e) {} }
      return;
    }
    const method = String(d.method || "GET").toUpperCase(), path = String(d.path || "");
    if (!path.startsWith("/api/") || path.startsWith("/api/debug") || !["GET", "PUT", "POST", "DELETE"].includes(method)) {
      try { ws.send(JSON.stringify({ id: d.id, status: 400, body: { error: "bad request" } })); } catch (e) {}
      return;
    }
    const init = { method, headers: { "X-API-Key": a.key, "Content-Type": "application/json", "X-Via": "ws", "X-Member": a.member ? "1" : "0", "X-Sec": secOf(a), "X-Atc": a.atc || "n", "X-Atc-Raw": a.atcRaw || "", "X-Atc-Name": a.atcName || "", "X-IP": a.ip || "" } };
    if (method !== "GET" && method !== "DELETE" && d.body !== undefined) init.body = JSON.stringify(d.body);
    let status = 500, body = { error: "server error" };
    try {
      const r = await this.fetch(new Request("https://hub" + path, init));
      status = r.status; const t = await r.text(); try { body = JSON.parse(t); } catch (e) { body = t; }
    } catch (e) {}
    try { ws.send(JSON.stringify({ id: d.id, status, body })); } catch (e) {}
  }
  // "1" valid, "0" invalid/missing, "n" rule off. Env codes are decided at the edge; managed codes (this.creds) here, so revoking is immediate.
  atcState(request) {
    const f = request.headers.get("X-Atc") || "n";
    if (f === "1") return "1";
    const raw = request.headers.get("X-Atc-Raw") || "";
    if (request.headers.get("X-Member") === "1" && raw && this.creds.has(raw)) return "1";
    return f === "n" && (this.credOn || this.creds.size) ? "0" : f;
  }
  ctlName(request) {   // name of the credential holder (managed code label or ATC_CODES label), "" if none/invalid
    if (request.headers.get("X-Member") !== "1" || this.atcState(request) !== "1") return "";
    const c = this.creds.get(request.headers.get("X-Atc-Raw") || "");
    return c ? c.name : (request.headers.get("X-Atc-Name") || "");
  }
  // Name shown before a controller's text: credential label, else the role's name/nick, else the profile nickname.
  ctlLabel(request, holder, key) { const r = this.roleOf(String(holder || "")); return this.ctlName(request) || (r && (r.ctl || r.nick)) || this.nickOf(key) || ""; }
  noCred(request) { return request.headers.get("X-Member") === "1" && this.atcState(request) === "0"; }
  webSocketClose(ws) { try { ws.close(); } catch (e) {} }
  webSocketError() {}

  async fetch(request) {
    const url = new URL(request.url);
    const key = (request.headers.get("X-API-Key") || "").trim();
    const m = request.method, p = url.pathname;
    if (key.startsWith("afa_")) {   // 90 days sliding expiry
      const tr = this.toks.get(key), now0 = Date.now();
      if (tr && now0 - tr.at > TOK_TTL_MS) { this.toks.delete(key); this.ctx.storage.delete("tok:" + key); }
      else if (tr && now0 - tr.at > 86_400_000) { tr.at = now0; this.ctx.storage.put("tok:" + key, tr); }
    }
    if (key.startsWith("afa_") && !this.toks.has(key) && p !== "/api/health" && p !== "/api/stats") return json({ error: "invalid_token" }, 401);
    if (p === "/ws" && request.headers.get("Upgrade") === "websocket") return this.acceptSocket(request);
    this.purge();
    this.advanceBots(Date.now());
    this.evAirports(Date.now()).catch(() => {});

    if (m === "GET" && p === "/api/debug") {
      const now = Date.now();
      const mask = k => k.slice(0, 2) + "***" + k.slice(-1);
      return json({ ground: [...this.gfx].map(([apt, v]) => ({ apt, age_s: Math.round((now - v.at) / 1000), src: v.g ? v.g.src || "" : "", nodes: v.g ? v.g.nodes.size : 0, edges: v.g ? v.g.edges.length : 0, stands: v.g ? v.g.stands.length : 0, runways: v.g ? v.g.runways.map(r => r.refs.join("/")) : [], error: v.g ? "" : v.err || "" })), taxi_diag: taxiDiag, towers: [...this.towers.values()], players: [...this.clients].map(([k, c]) => ({ key: mask(k), age_s: Math.round((now - c.seen) / 1000), position: c.pos || null, plan: c.plan || {} })) });
    }
    if (p !== "/api/stats" && p !== "/api/debug") { const k = (request.headers.get("X-Via") === "ws" ? "WS " : "") + m + " " + p; this.counts[k] = (this.counts[k] || 0) + 1; }
    if (m === "GET" && p === "/api/stats") {
      if (url.searchParams.get("reset") === "1") { this.counts = {}; this.since = Date.now(); }   // /api/stats?reset=1 starts the counters over
      const secs = Math.max(1, (Date.now() - this.since) / 1000);
      const per_minute = {};
      for (const [k, v] of Object.entries(this.counts)) per_minute[k] = Math.round((v / secs) * 600) / 10;
      return json({ seconds_since_start: Math.round(secs), counts: this.counts, per_minute, total_per_hour: Math.round(Object.values(this.counts).reduce((a, b) => a + b, 0) / secs * 3600) });
    }

    // controller-drawn taxi route: click a destination, the Worker finds the taxiway path; preview first, then send (line only, no message)
    if ((m === "PUT" || m === "POST" || m === "DELETE") && p === "/api/atc/taxiroute") {
      if (this.noCred(request)) return json({ error: "atc_credential" }, 403);
      const d = m === "DELETE" ? Object.fromEntries(url.searchParams) : await request.json().catch(() => ({}));
      const role = this.roleOf(String(d.holder || ""));
      if (!role) return json({ error: "division_required" }, 409);
      const icao = String(d.icao_address || "").toUpperCase();
      const target = [...this.clients.values()].find(c => c.pos && c.pos.icao_address === icao);
      if (!target || secOf(target) !== reqSec(request)) return json({ error: "aircraft not found" }, 404);
      if (!tunedTo(target.pos.freq, normFreq(d.freq))) return json({ error: "not_tuned", freq: target.pos.freq, callsign: normCallsign(target.plan.callsign ?? target.pos.callsign) }, 409);
      { const ob = this.airspaceBlock(String(d.holder || ""), target); if (ob) return json(ob, 409); }
      if (m === "DELETE") { target.taxi = null; return json({ success: true }); }
      if (target.pos.phase === "air") return json({ error: "airborne" }, 409);
      const lat = Number(d.lat), lon = Number(d.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return json({ error: "bad_point" }, 400);
      const pp = target.pos;
      let g; try { g = await Promise.race([this.graphFor(role.apt, pp.latitude, pp.longitude), new Promise(r => setTimeout(() => r(undefined), 4000))]); } catch (e) { g = null; }
      if (g === undefined) return json({ error: "graph_loading" }, 503);
      if (!g) return json({ error: "no_taxi_data" }, 404);
      const hdg = Number(pp.heading_true), gs0 = Number(pp.ground_speed), ex = exitAhead(g, pp.latitude, pp.longitude, hdg, gs0), from = ex ? ex.node : startFor(g, pp.latitude, pp.longitude, hdg, gs0, 500), to = nearest(g, lat, lon, 250, true);
      if (!from) return json({ error: "not_on_taxiway" }, 404);
      if (!to) return json({ error: "no_destination" }, 404);
      const path = from.id === to.id ? [] : taxiRoute(g, from.id, to.id, ex ? noBackRunway(g, ex.rname, hdg, null) : noUturn(g, from.id, pp.latitude, pp.longitude, hdg, gs0, null));
      if (!path) return json({ error: "no_path" }, 404);
      const pts = [[from.lat, from.lon]];
      for (const s of path) { const nd = g.nodes.get(s.to); if (nd) pts.push([nd.lat, nd.lon]); }
      let label = "STOP";
      const st = g.stands.filter(s => s.node === to.id || gDist(s.lat, s.lon, to.lat, to.lon) < 80).sort((a, b) => gDist(a.lat, a.lon, lat, lon) - gDist(b.lat, b.lon, lat, lon))[0];
      if (st) label = st.ref ? "GATE " + st.ref : "GATE";
      else for (const r of g.runways) { const id0 = (r.refs || []).find(x => { return holdNodes(g, x).some(h => h.id === to.id); }); if (id0) { label = "HOLD " + id0; break; } }
      const phd = PHRASE[target.lang === "pt" ? "pt" : "en"], viaD = this.pathWords(path, g, phd), endId = label.startsWith("HOLD ") ? label.slice(5) : "";
      const ttext = !viaD && label === "STOP" ? "" : label.startsWith("HOLD ") ? phd.gHold(viaD, spokenRwy(endId)) : label.startsWith("GATE") ? phd.gTaxiGate(label.slice(5), viaD) : phd.gVia(viaD);
      const taxi = { text: ttext, kind: "ctl", apt: role.apt, points: pts.map(q => [Math.round(q[0] * 1e6) / 1e6, Math.round(q[1] * 1e6) / 1e6]), end: { lat: to.lat, lon: to.lon, label }, held: false, by: role.name || role.apt, at: Date.now(), until: Date.now() + 20 * 60_000 };
      if (!d.preview) { target.taxi = taxi; this.gwCredit(key, icao, Date.now()); if (d.msg === true && ttext) this.addMsg(target, ttext, "msg", {}); }
      return json({ success: true, preview: !!d.preview, ...taxi });
    }
    // A controller times a pilot out: network = any member pilot; public = only after the pilot acted without clearance (last 5 min).
    if ((m === "PUT" || m === "POST") && p === "/api/atc/timeout") {
      const isNet = request.headers.get("X-Member") === "1";
      if (this.noCred(request)) return json({ error: "atc_credential" }, 403);
      const d = await request.json().catch(() => ({}));
      const holder = String(d.holder || "");
      if (!this.activeAtcHolder(holder)) return json({ error: "division_required" }, 409);
      const icao = String(d.icao_address || "").toUpperCase();
      const pe = [...this.clients.entries()].find(([, c]) => c.pos && c.pos.icao_address === icao);
      if (!pe || !!pe[1].member !== isNet) return json({ error: "aircraft not found" }, 404);
      const [tk, target] = pe, cs = normCallsign(target.plan.callsign ?? target.pos.callsign), pk = this.pkey(tk), now = Date.now();
      if (!isNet && !(target.lastViol && now - target.lastViol.at < TIMEOUT_VIOL_MS)) return json({ error: "no_violation" }, 409);
      { const ob = this.airspaceBlock(holder, target); if (ob) return json(ob, 409); }
      const mins = Math.round(Number(d.minutes) || 5);
      if (!(mins >= 1 && mins <= 120)) return json({ error: "bad_minutes" }, 400);
      const why = String(d.reason || "").trim().slice(0, 80) || "ATC timeout";
      const rl = [...this.towers.values()].filter(t => t.holder === holder && POS_NAMES.includes(t.pos) && now - t.at <= POS_TTL_MS)[0];
      const who = ((rl && (rl.ctl || rl.nick)) || "ATC") + (rl ? " (" + (rl.apt || "") + " " + rl.pos + ")" : "");
      const note = ("By " + who + ": " + why).slice(0, 160);
      const lk = { until: now + mins * 60_000, reason: "atc", at: now, note, by: who, latitude: target.pos.latitude, longitude: target.pos.longitude };
      this.locks.set(pk, lk); await this.ctx.storage.put("lock:" + pk, lk);
      this.clients.delete(tk);
      return json({ success: true, callsign: cs, minutes: mins });
    }
    if ((m === "PUT" || m === "POST") && p === "/api/atc/squawk") {
      if (this.noCred(request)) return json({ error: "atc_credential" }, 403);
      const d = await request.json().catch(() => ({}));
      if (!this.activeAtcHolder(String(d.holder || ""))) return json({ error: "division_required" }, 409);
      const icao = String(d.icao_address || "").toUpperCase();
      const target = [...this.clients.values()].find(c => c.pos && c.pos.icao_address === icao);
      if (!target) return json({ error: "aircraft not found" }, 404);
      if (!tunedTo(target.pos.freq, normFreq(d.freq))) return json({ error: "not_tuned", freq: target.pos.freq, callsign: normCallsign(target.plan.callsign ?? target.pos.callsign) }, 409);
      { const ob = this.airspaceBlock(String(d.holder || ""), target); if (ob) return json(ob, 409); }
      let sq = d.squawk === undefined || d.squawk === null || d.squawk === "" ? null : String(d.squawk);
      if (sq === null) {
        sq = this.pickSquawk();
        if (sq === null) return json({ error: "no free squawk" }, 409);
      } else if (!/^[0-7]{4}$/.test(sq) || ["7500", "7600", "7700"].includes(sq)) {
        return json({ error: "invalid squawk (4 octal digits, not 7500/7600/7700)" }, 400);
      }
      const rec = { squawk: sq, at: Date.now() };
      target.assigned = rec;
      this.addMsg(target, "Squawk " + sq, "squawk", { squawk: sq });
      await this.ctx.storage.put("sq:" + icao, rec);
      return json({ success: true, squawk: sq });
    }
    if (m === "DELETE" && p === "/api/atc/squawk") {
      if (this.noCred(request)) return json({ error: "atc_credential" }, 403);
      if (!this.activeAtcHolder(String(url.searchParams.get("holder") || ""))) return json({ error: "division_required" }, 409);
      const icao = String(url.searchParams.get("icao_address") || "").toUpperCase();
      const tg = [...this.clients.values()].find(c => c.pos && c.pos.icao_address === icao);
      if (tg && !tunedTo(tg.pos.freq, normFreq(url.searchParams.get("freq")))) return json({ error: "not_tuned", freq: tg.pos.freq, callsign: normCallsign(tg.plan.callsign ?? tg.pos.callsign) }, 409);
      { const ob = this.airspaceBlock(String(url.searchParams.get("holder") || ""), tg); if (ob) return json(ob, 409); }
      for (const c of this.clients.values()) if (c.pos && c.pos.icao_address === icao) c.assigned = null;
      await this.ctx.storage.delete("sq:" + icao);
      return json({ success: true });
    }

    if ((m === "PUT" || m === "POST") && p === "/api/atc/clearance") {
      if (this.noCred(request)) return json({ error: "atc_credential" }, 403);
      const d = await request.json().catch(() => ({}));
      if (!this.activeAtcHolder(String(d.holder || ""))) return json({ error: "division_required" }, 409);
      const icao = String(d.icao_address || "").toUpperCase();
      const target = [...this.clients.values()].find(c => c.pos && c.pos.icao_address === icao);
      if (!target) return json({ error: "aircraft not found" }, 404);
      if (!tunedTo(target.pos.freq, normFreq(d.freq))) return json({ error: "not_tuned", freq: target.pos.freq, callsign: normCallsign(target.plan.callsign ?? target.pos.callsign) }, 409);
      { const ob = this.airspaceBlock(String(d.holder || ""), target); if (ob) return json(ob, 409); }
      const type = String(d.type || ""), now = Date.now(), on = d.on !== false;
      if (!["taxi", "takeoff", "land", "alt", "pushback", "cross", "clearance"].includes(type)) return json({ error: "type must be taxi, takeoff, land, alt, pushback, cross or clearance" }, 400);
      const st = target.st || (target.st = { gr: {}, ph: null, at: 0, lat: 0, lon: 0, grace: now + GRACE_MS, calls: {}, viol: {}, landedAt: 0, landRwy: "" });
      if (type === "alt") {
        if (!on) st.alt = null;
        else { const ft = parseAlt(d.altitude); if (!ft) return json({ error: "bad_altitude" }, 400); st.alt = { ft, at: now }; }
      } else if (type === "pushback") { if (on) st.pushed = now; }
      else if (type === "clearance") { if (on && await this.ensureSquawk(target) === null) return json({ error: "no free squawk" }, 409); }
      else st.gr[type] = on ? now + CLR_MS[type] : 0;
      // runway chosen by the controller (else the pilot's preferred one from the flight plan)
      const tpl = target.plan || {}, crw = cleanRunway(d.runway);
      let busyCs = "";
      if (on && type === "cross") {   // the crossing holds the runway for a minute; tell the controller when someone else is on it
        const tk0 = [...this.clients].find(([, x]) => x === target)?.[0], capt = up(target.pos.rwy_apt) || up(st.landedAt ? tpl.arrival_airport : tpl.departure_airport);
        if (crw && capt) {
          const oc = this.occupant(tk0, capt, crw, now);
          if (oc) busyCs = normCallsign(oc.plan.callsign ?? oc.pos.callsign);
          else this.rwy.set(rwyKey(capt, crw), { key: tk0, type: "cross", until: now + 60_000 });
        }
      }
      if (on && type === "land" && crw) st.landRwy = crw;
      if (on && type === "taxi") this.gwCredit(key, icao, now);
      if (on && target.viol) { const vt = target.viol.type; if ((type === "taxi" && vt === "taxi") || (type === "takeoff" && vt === "runway") || (type === "land" && vt === "landing") || (type === "alt" && vt === "alt")) target.viol = null; }
      if (on && d.msg === true) {   // controller's "Auto msg" switch: tell the pilot in text too
        const ph = PHRASE[target.lang === "pt" ? "pt" : "en"], tp = target.plan || {};
        let text;
        if (type === "taxi") {
          text = ph.taxiClr;
          const tk = [...this.clients].find(([, x]) => x === target)?.[0], tst = target.st;
          if (target.pos.phase === "air") { /* airborne: nothing to route */ }
          else if (target.taxi && target.taxi.text && now < target.taxi.until) text = target.taxi.text;   // the controller already drew a route: say that one
          else if (tk) {   // otherwise the automatic route: to the departure runway, or to a stand after landing
            const arrived = !!tst.landedAt, a2 = String(tp[arrived ? "arrival_airport" : "departure_airport"] || "").trim().toUpperCase(), rw2 = cleanRunway(tp.departure_runway);
            if (/^[A-Z]{4}$/.test(a2) && (arrived || rw2)) {
              const kind = arrived ? "gate" : "out", r = await this.groundRoute(tk, target, kind, a2, rw2, 3500);
              if (r) text = r.text;
              else if (r === undefined) this.groundRoute(tk, target, kind, a2, rw2, 25_000).then(r2 => { if (r2) this.addMsg(target, r2.text, "auto", {}); }, () => {});
            }
          }
        }
        else if (type === "takeoff") text = ph.takeoff(crw || cleanRunway(tp.departure_runway));
        else if (type === "land") text = ph.land(crw || cleanRunway(tp.arrival_runway));
        else if (type === "cross") text = ph.crossR(spokenRwy(crw));
        else if (type === "pushback") {
          const rw3 = crw || cleanRunway(tp.departure_runway), fi = d.face === "" || d.face == null ? -1 : Number(d.face), fl = target.lang === "pt" ? "pt" : "en";
          text = ph.pushback(rw3, Number.isInteger(fi) && fi >= 0 && fi < 8 ? (fl === "pt" ? FACE_PT : FACE)[fi] : faceSay(rw3, fl));
        }
        else if (type === "clearance") text = await this.clnText(target, crw || cleanRunway(tp.departure_runway)) || ph.cleared;
        else { const ft = target.st.alt.ft, cur = Number(target.pos.altitude_ft) || 0, pr = procOf(tp);
          if (d.via === "sid" && pr.sid && ft > cur) text = ph.climbVia(pr.sid, ft);
          else if (d.via === "star" && pr.star && ft < cur) { const w2 = this.wxNow(up(tp.arrival_airport)); text = ph.todVia(pr.star, altSay(ft), w2 && w2.qnh ? w2.qnh : "", cleanRunway(tp.arrival_runway)); }
          else text = Math.abs(ft - cur) < 200 ? (target.lang === "pt" ? "Mantenha " : "Maintain ") + altSay(ft) : ph[ft > cur ? "climb" : "descent"](ft); }
        this.addMsg(target, text, "msg", {});
      }
      return json({ success: true, clr: this.clrOf(target, now), ...(busyCs ? { busy: busyCs } : {}) });
    }

    // controller text to a whole frequency: every pilot tuned to it gets the message; the controller keeps one log line
    if ((m === "PUT" || m === "POST") && p === "/api/atc/freqmsg") {
      if (this.noCred(request)) return json({ error: "atc_credential" }, 403);
      const d = await request.json().catch(() => ({}));
      const holder = String(d.holder || "");
      if (!this.activeAtcHolder(holder)) return json({ error: "division_required" }, 409);
      const text = String(d.text || "").trim().slice(0, 300);
      if (!text) return json({ error: "empty message" }, 400);
      const f = normFreq(d.freq);
      if (!f) return json({ error: "frequency_required" }, 409);
      if (!this.holderOnFreq(holder, f)) return json({ error: "not_your_frequency", freq: f }, 409);
      const member = reqSec(request), now = Date.now();
      let n = 0;
      const who = this.ctlLabel(request, holder, key), out = who ? who + ": " + text : text;
      for (const c of this.clients.values()) {
        if (!c.pos || c.pos.freq !== f || secOf(c) !== member || now - c.seen > 30_000) continue;
        if (this.airspaceBlock(holder, c)) continue;   // pilots outside the controller's airspace are not reached
        this.addMsg(c, out, "msg", { urgent: d.urgent === true, freq: f, bc: true }); n++;
      }
      const id = "f" + now.toString(36) + (++this.msgSeq).toString(36);
      this.msgs.set(id, { id, icao: "", callsign: "", text, kind: "freq", at: now, status: "sent", freq: f, n, member, sec: member });
      if (this.msgs.size > 300) this.msgs.delete(this.msgs.keys().next().value);
      return json({ success: true, id, heard_by: n });
    }

    if ((m === "PUT" || m === "POST") && p === "/api/atc/message") {
      if (this.noCred(request)) return json({ error: "atc_credential" }, 403);
      const d = await request.json().catch(() => ({}));
      if (!this.activeAtcHolder(String(d.holder || ""))) return json({ error: "division_required" }, 409);
      const icao = String(d.icao_address || "").toUpperCase();
      const text = String(d.text || "").trim();
      const target = [...this.clients.values()].find(c => c.pos && c.pos.icao_address === icao);
      if (!target) return json({ error: "aircraft not found" }, 404);
      if (!text) return json({ error: "empty message" }, 400);
      if (!tunedTo(target.pos.freq, normFreq(d.freq))) return json({ error: "not_tuned", freq: target.pos.freq, callsign: normCallsign(target.plan.callsign ?? target.pos.callsign) }, 409);
      { const ob = this.airspaceBlock(String(d.holder || ""), target); if (ob) return json(ob, 409); }
      { const t = text.toLowerCase(), neg = /\b(not|no|unable|negative|cancel|não|nao|negativo|cancel\w*)\b/.test(t), now2 = Date.now();
        const type = neg ? "" : /cleared\s+(for\s+)?take-?off|autoriz\w+\s+(para\s+)?decol/.test(t) ? "takeoff" : /cleared\s+(to|for)\s+land|cleared\s+(ils|visual|rnav)\b.*\bland|autoriz\w+\s+(para\s+)?pous|pouso\s+autoriz/.test(t) ? "land" : /\btaxi\b|\btáxi\b|\btaxie\b/.test(t) ? "taxi" : "";
        if (type) {   // saying the clearance counts as giving it (same as the strip button)
          const st = target.st || (target.st = { gr: {}, ph: null, at: 0, lat: 0, lon: 0, grace: now2 + GRACE_MS, calls: {}, viol: {}, landedAt: 0, landRwy: "" });
          st.gr[type] = now2 + CLR_MS[type];
          if (type === "taxi") this.gwCredit(key, icao, now2);
          if (target.viol) { const vt = target.viol.type; if ((type === "taxi" && vt === "taxi") || (type === "takeoff" && vt === "runway") || (type === "land" && vt === "landing")) target.viol = null; }
        } }
      const who = this.ctlLabel(request, d.holder, key);
      return json({ success: true, id: this.addMsg(target, who ? who + ": " + text : text, "msg", { urgent: d.urgent === true }).id });
    }
    if ((m === "PUT" || m === "POST") && p === "/api/messages/reply") {
      const d = await request.json().catch(() => ({}));
      const msg = this.msgs.get(String(d.id || ""));
      const me = this.clients.get(key);
      if (!msg || !me || !me.pos || me.pos.icao_address !== msg.icao) return json({ error: "message not found" }, 404);
      if (!["wilco", "roger", "unable"].includes(d.reply)) return json({ error: "reply must be wilco, roger or unable" }, 400);
      msg.status = d.reply; msg.replied = Date.now(); me.replied = true;
      if (d.reply === "unable" && msg.instr && me.st) {   // an alternative instruction, and the same call again in 3 minutes
        const lng = me.lang === "pt" ? "pt" : "en", ut = PHRASE[lng].unable[msg.instr];
        if (ut) this.addMsg(me, ut, "auto", {});
        me.st.alt = null; me.st.pend = null;
        if (msg.instr === "tod" || msg.instr === "climb") me.st.retry = { k: msg.instr === "tod" ? "tod" : "cl", at: Date.now() + 180_000 };
      }
      return json({ success: true });
    }

    // ---- Push-to-talk voice clips (in memory, 5 min, base64 audio <= ~110 KB, max 20 s).
    if ((m === "PUT" || m === "POST") && p === "/api/voice/listen") {   // controller page: "I can hear voice" (renew every <= 30 s)
      const d = await request.json().catch(() => ({}));
      if (d.on === true) this.listeners.set(key, { on: true, at: Date.now() }); else this.listeners.delete(key);
      return json({ success: true, listening: this.voiceListening() });
    }
    if ((m === "PUT" || m === "POST") && p === "/api/voice/clip") {   // pilot -> controllers
      const d = await request.json().catch(() => ({}));
      const c = this.clients.get(key);
      if (!c || !c.pos) return json({ error: "start flying first" }, 404);
      if (!c.pos.freq) return json({ error: "frequency_required" }, 409);
      if (c.pos.voice === false) return json({ error: "voice_off" }, 409);
      if (!d.audio || typeof d.audio !== "string" || d.audio.length > VOICE_MAX_B64) return json({ error: "bad audio" }, 400);
      const now = Date.now();
      if (c.lastClip && now - c.lastClip < 1500) return json({ error: "too many clips" }, 429);
      const peers = c.pos.freq && [...this.clients.values()].some(o => o !== c && o.pos && o.pos.freq === c.pos.freq && o.pos.voice !== false);
      if (!this.voiceListening() && !peers) return json({ error: "no_listener" }, 409);
      c.lastClip = now;
      return json({ success: true, id: this.addClip("up", c, d) });
    }
    if (m === "GET" && p === "/api/voice/clip") {   // controller fetches the audio of a clip announced in traffic.voice_clips
      const v = this.clips.get(String(url.searchParams.get("id") || ""));
      if (!v || v.dir !== "up") return json({ error: "clip not found" }, 404);
      return json({ id: v.id, audio: v.audio, mime: v.mime, ms: v.ms, at: v.at, callsign: v.callsign });
    }
    if ((m === "PUT" || m === "POST") && p === "/api/atc/voice") {   // controller -> pilot
      if (this.noCred(request)) return json({ error: "atc_credential" }, 403);
      const d = await request.json().catch(() => ({}));
      if (!this.activeAtcHolder(String(d.holder || ""))) return json({ error: "division_required" }, 409);
      const icao = String(d.icao_address || "").toUpperCase();
      const target = [...this.clients.values()].find(c => c.pos && c.pos.icao_address === icao);
      if (!target) return json({ error: "aircraft not found" }, 404);
      if (target.pos.voice === false) return json({ error: "voice_off", callsign: normCallsign(target.plan.callsign ?? target.pos.callsign) }, 409);
      if (!d.audio || typeof d.audio !== "string" || d.audio.length > VOICE_MAX_B64) return json({ error: "bad audio" }, 400);
      if (!tunedTo(target.pos.freq, normFreq(d.freq))) return json({ error: "not_tuned", freq: target.pos.freq, callsign: normCallsign(target.plan.callsign ?? target.pos.callsign) }, 409);
      { const ob = this.airspaceBlock(String(d.holder || ""), target); if (ob) return json(ob, 409); }
      return json({ success: true, id: this.addClip("down", target, d) });
    }

    // Pilot -> controller free text. Stored like a request (status "request": never delivered back to the pilot).
    if ((m === "PUT" || m === "POST") && p === "/api/atc/chat") {
      const d = await request.json().catch(() => ({}));
      const text = String(d.text || "").trim().slice(0, 200);
      const c = this.clients.get(key);
      if (!c || !c.pos) return json({ error: "start flying first" }, 404);
      // Validate the payload before radio eligibility so malformed messages
      // consistently return 400; valid transmissions still require a tuned frequency.
      if (!text) return json({ error: "empty message" }, 400);
      if (!c.pos.freq) return json({ error: "frequency_required" }, 409);
      const now = Date.now();
      if (c.lastChat && now - c.lastChat < 2000) return json({ error: "too many messages" }, 429);
      c.lastChat = now;
      const msg = this.addMsg(c, text, "chat", { freq: c.pos.freq || "" });
      msg.status = "request";
      // everyone else tuned to the same frequency (same group) reads it too, headed by the sender's callsign
      const cs = normCallsign(c.plan.callsign ?? c.pos.callsign), line = (cs ? cs + ": " : "") + text;
      for (const [k2, o] of this.clients) {
        if (k2 === key || !o.pos || o.pos.freq !== c.pos.freq || secOf(o) !== secOf(c) || now - o.seen > 30_000) continue;
        this.addMsg(o, line, "msg", { freq: c.pos.freq, bc: true });
      }
      return json({ success: true, id: msg.id, mode: this.towers.size > 0 ? "controller" : "none" });
    }

    if ((m === "PUT" || m === "POST") && p === "/api/atc/request") {
      const d = await request.json().catch(() => ({}));
      const type = String(d.type || "");
      if (!REQ_TYPES.includes(type)) return json({ error: "type must be clearance, pushback, taxi, takeoff, land, climb, descent, mayday or mayday_cancel" }, 400);
      const c = this.clients.get(key);
      if (!c || !c.pos) return json({ error: "start flying first" }, 404);
      if (!c.pos.freq && !type.startsWith("mayday")) return json({ error: "frequency_required" }, 409);   // an emergency never waits for the radio
      const now = Date.now();
      if (c.lastReq && now - c.lastReq < 2000 && !c.bot) return json({ error: "too many requests" }, 429);
      c.lastReq = now;
      const plan = c.plan || {};
      const ph = PHRASE[d.lang === "pt" ? "pt" : "en"];
      if (d.lang === "pt" || d.lang === "en") c.lang = d.lang;
      if (type === "mayday_cancel") {
        if (!c.emerg) return json({ success: true, mode: "auto", messages: [] });
        c.emerg = null;
        for (const [k, l] of this.rwy) if (l.key === key && l.type === "emerg") this.rwy.delete(k);
        const m0 = this.addMsg(c, PHRASE[c.lang === "pt" ? "pt" : "en"].maydayEnd, "auto", {}); m0.status = "delivered";
        return json({ success: true, mode: "auto", messages: [{ id: m0.id, text: m0.text, kind: "auto", urgent: false, at: m0.at }] });
      }
      const toArr = type === "land" || type === "descent";
      const rwy = cleanRunway(plan[type === "land" ? "arrival_runway" : "departure_runway"]) || cleanRunway(d.runway);
      const apt = String(plan[toArr ? "arrival_airport" : "departure_airport"] || "").trim().toUpperCase();
      const dest = String(plan.arrival_airport || "").trim().toUpperCase();
      const apt0 = String(plan.departure_airport || "").trim().toUpperCase();
      if (type === "mayday") {
        // Emergency: always accepted. Flag for the radar, warn nearby pilots, hold the runway; a human tower gets it as a request.
        const air = c.pos.phase === "air";
        const eapt = air ? dest : apt0;
        const erwy = cleanRunway(air ? plan.arrival_runway : plan.departure_runway) || cleanRunway(d.runway);
        c.emerg = { at: now, until: now + MAYDAY_MS };
        if (erwy && eapt) this.rwy.set(rwyKey(eapt, erwy), { key, type: "emerg", until: now + 10 * 60_000 });
        const cs = normCallsign(plan.callsign ?? c.pos.callsign);
        for (const [k2, o] of this.clients) {
          if (k2 === key || !o.pos || now - o.seen > 15_000 || secOf(o) !== secOf(c)) continue;
          const mi = haversineMi(o.pos.latitude, o.pos.longitude, c.pos.latitude, c.pos.longitude);
          if (mi <= MAYDAY_NEAR_MI) this.addMsg(o, PHRASE[o.lang === "pt" ? "pt" : "en"].maydayNear(cs, Math.round(mi)), "auto", { urgent: true });
        }
        this.violations.push({ at: now, callsign: cs, icao: c.pos.icao_address, type: "mayday", airport: eapt, runway: erwy });
        if (this.violations.length > MAX_VIOL) this.violations.shift();
        if (this.humanCovers(c, eapt)) {
          const msg = this.addMsg(c, "Declares MAYDAY", "request", { urgent: true });
          msg.status = "request";
          return json({ success: true, mode: "controller", id: msg.id });
        }
        const m1 = this.addMsg(c, ph.mayday, "auto", { urgent: true }); m1.status = "delivered";
        return json({ success: true, mode: "auto", messages: [{ id: m1.id, text: m1.text, kind: "auto", urgent: true, at: m1.at }] });
      }
      let altFt = 0;
      if (type === "climb" || type === "descent") {
        if (c.pos.phase && c.pos.phase !== "air") return json({ error: "not_airborne" }, 409);
        altFt = parseAlt(d.altitude);
        if (!altFt) return json({ error: "bad_altitude", reason: "format" }, 400);
        const cur = Number(c.pos.altitude_ft) || 0;
        if (type === "climb" ? altFt < cur + 200 : altFt > cur - 200) return json({ error: "bad_altitude", reason: type === "climb" ? "above" : "below" }, 400);
      }
      // A human controller wins: a tower named like the airport, or one close to the aircraft.
      if (this.humanCovers(c, apt, type)) {
        const msg = this.addMsg(c, "Requests " + REQ_LABEL[type] + (altFt ? " " + (altFt >= TRANS_ALT ? "FL" + Math.round(altFt / 100) : altFt + " ft") : "") + (rwy && !altFt ? ", runway " + rwy : ""), "request", { freq: c.pos.freq || "" });
        msg.status = "request";
        return json({ success: true, mode: "controller", id: msg.id });
      }
      if (c.pos.auto_atc === false) return json({ success: true, mode: "none", messages: [] });   // Auto ATC off and no human controller: nobody answers
      let text;
      const lang = c.lang === "pt" ? "pt" : "en";
      const wx = /^[A-Z]{4}$/.test(apt) ? await this.weather(apt).catch(() => null) : null;
      const wnd = windSay(wx, lang), qnh = wx && wx.qnh ? wx.qnh : "";
      const lockKey = rwy ? rwyKey(apt, rwy) : null;
      const holder = lockKey && this.rwy.get(lockKey);
      const st = c.st || (c.st = { gr: {}, ph: null, at: 0, lat: 0, lon: 0, grace: now + GRACE_MS, calls: {}, viol: {}, landedAt: 0, landRwy: "" });
      if (altFt) {
        text = ph[type](altFt); st.alt = { ft: altFt, at: now };
      } else if (type === "clearance") {
        // The clearance carries the squawk: keep the one already assigned, else pick a free one.
        let sq = c.assigned ? c.assigned.squawk : this.pickSquawk();
        if (sq === null) return json({ error: "no free squawk" }, 409);
        if (!c.assigned) {
          c.assigned = { squawk: sq, at: Date.now() };
          await this.ctx.storage.put("sq:" + c.pos.icao_address, c.assigned);
        }
        const cr = parseAlt(plan.cruise_altitude), init = cr && cr < TRANS_ALT ? altSay(cr) : (cr ? TRANS_ALT + " feet" : "");
        text = ph.clearance(dest, rwy, sq, init, qnh, procOf(plan).sid);
      } else if (type === "pushback") {
        text = ph.pushback(rwy, faceSay(rwy, lang)); st.pushed = now;
      } else if (type === "taxi") {
        text = ph.taxi(rwy); st.gr.taxi = now + 30 * 60_000;
        if (/^[A-Z]{4}$/.test(apt) && rwy) {
          const r = await this.groundRoute(key, c, "out", apt, rwy, 3500);
          if (r) text = r.text;
          else if (r === undefined) this.groundRoute(key, c, "out", apt, rwy, 25_000).then(r2 => { if (r2) this.addMsg(c, r2.text, "auto", {}); }, () => {});   // download still running: route follows as a second message
        }
      } else if (!lockKey) {
        text = ph[type](rwy, wnd);
        if (type === "takeoff") st.gr.takeoff = now + 10 * 60_000; else { st.gr.land = now + 15 * 60_000; st.landRwy = ""; }
      } else {
        // sequencing: the holder goes first, then the queue in order of request
        const q = (this.rwyQ.get(lockKey) || []).filter(k => this.clients.has(k));
        const busy = holder && holder.key !== key && this.clients.has(holder.key);
        if (busy || (q.length && q[0] !== key)) {
          if (!q.includes(key)) q.push(key);
          this.rwyQ.set(lockKey, q);
          const n = q.indexOf(key) + 1 + (busy ? 1 : 0);
          const why = busy ? (holder.type === "takeoff" ? "dep" : holder.type === "land" ? "land" : holder.type === "emerg" ? "emerg" : "") : "";
          const ho = busy && holder.type === "land" ? this.clients.get(holder.key) : null, hmi = ho && ho.pos ? Math.round(Number(ho.pos.arr_nm)) : NaN;
          // landing traffic still far out: line up and wait (the takeoff clearance follows on the next request)
          if (type === "takeoff" && ho && hmi >= 4 && c.pos.phase !== "air" && !q.length) text = ph.lineUp(rwy, hmi);
          else text = (type === "land" ? ph.busyLand : ph.busyTakeoff)(rwy, n, why);
        } else {
          this.rwyQ.set(lockKey, q.filter(k => k !== key));
          text = ph[type](rwy, wnd);
          this.rwy.set(lockKey, { key, type, until: now + REQ_LOCK_MS[type] });
          if (type === "takeoff") st.gr.takeoff = now + 10 * 60_000; else { st.gr.land = now + 15 * 60_000; st.landRwy = rwy; }
        }
      }
      const msg = this.addMsg(c, text, "auto", {});
      msg.status = "delivered";   // returned right here, not with the next position upload
      return json({ success: true, mode: "auto", messages: [{ id: msg.id, text: msg.text, kind: "auto", urgent: false, at: msg.at }] });
    }

    if ((m === "PUT" || m === "POST") && p === "/api/atc/tower") {
      if (this.noCred(request)) return json({ error: "atc_credential" }, 403);
      const d = await request.json().catch(() => ({}));
      const pn = parseTowerName(d.name);
      const lat = Number(d.latitude), lon = Number(d.longitude);
      if (!pn || !(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180))
        return json({ error: "need name (2-8 letters/digits, optional _GND/_TWR/_APP/_CTR), latitude and longitude" }, 400);
      const name = pn.name, old = this.towers.get(name), now = Date.now();
      const holder = String(d.holder || "").slice(0, 40), who = holder || String(d.owner || "").slice(0, 40);
      const lk = this.lockedApt(who, now);
      if (lk && lk !== pn.apt) return json({ error: "locked_to_airport", airport: lk }, 409);
      const aptRec = this.towers.get(pn.apt);
      if (pn.pos !== "APT" && holder && aptRec && aptRec.pos === "APT" && aptRec.bans && aptRec.bans[holder]) return json({ error: "banned", airport: pn.apt }, 403);
      const freq = normFreq(d.freq);
      if (String(d.freq ?? "").trim() && !freq) return json({ error: "bad_freq" }, 400);
      const radius = pn.pos === "CTR" ? (d.radius == null || d.radius === "" ? 200 : Number(d.radius)) : 0;
      if (pn.pos === "CTR" && !CTR_SIZES.includes(radius)) return json({ error: "bad_radius", sizes: CTR_SIZES }, 400);
      if (!old && this.towers.size >= MAX_TOWERS) return json({ error: "too many towers" }, 409);
      // one airport per person (by browser id or IP); group-code members are unrestricted
      const ipt = request.headers.get("X-IP") || "";
      if (!old && request.headers.get("X-Member") !== "1" && !this.towerOf(pn.apt)) {
        const mine = this.airportOf(who, ipt);
        if (mine && mine !== pn.apt) return json({ error: "one_tower", airport: mine }, 409);
      }
      { const ot = aptRec || old; if (ot && secOf(ot) !== reqSec(request) && reqSec(request) !== "net") return json({ error: ot.member ? "member_tower" : "other_section", section: secOf(ot) }, 403); }
      // ALL (every role at once) is for the airport owner (or a network member) only
      if (pn.pos === "ALL" && holder && !this.ownsApt(aptRec, holder, request) && request.headers.get("X-Member") !== "1") return json({ error: "not_owner" }, 403);
      // one controller per position: a live claim by someone else blocks (heartbeats keep it alive)
      if (old && old.holder && holder && old.holder !== holder && now - old.at <= POS_TTL_MS) return json({ error: "position_taken", position: pn.pos, airport: pn.apt }, 409);
      if (old && old.holder && !holder && now - old.at <= POS_TTL_MS) return json({ error: "position_taken", position: pn.pos, airport: pn.apt }, 409);
      { const bp0 = holder && pn.pos !== "APT" ? this.profPeek(key) : null; if (bp0 && bp0.banned) return json({ error: "banned", reason: bp0.banned.reason || "" }, 403); }
      // airport lead approval: with approval on, only the owner, members and approved people may take a NEW role
      if (holder && pn.pos !== "APT" && aptRec && aptRec.pos === "APT" && aptRec.approval && !(old && old.holder === holder)
          && !this.ownsApt(aptRec, holder, request) && request.headers.get("X-Member") !== "1" && !(aptRec.ok && aptRec.ok[holder])) {
        aptRec.pend = aptRec.pend || {};
        const isNew = !aptRec.pend[holder];
        aptRec.pend[holder] = { hid: hid(holder), pos: pn.pos, at: now, name: this.ctlName(request) || this.nickOf(key) };
        if (isNew) await this.ctx.storage.put("tower:" + pn.apt, aptRec);
        return json({ error: "approval_required", airport: pn.apt, position: pn.pos }, 409);
      }
      if (holder && pn.pos !== "APT" && request.headers.get("X-Member") !== "1" && GATE.on && !TEST.skipGrades && (ROLE_GRADE[pn.pos] || 0) > atcGrade(this.profPeek(key))) {   // controller grade limits the roles (Network members have all)
        const gi = this.gradeInfo(this.profPeek(key));
        return json({ error: "grade_required", role: pn.pos, need: GRADE_NAMES[ROLE_GRADE[pn.pos]], grade: gi.atc_grade_name, next_grade: gi.next_grade, next_req: gi.next_req }, 409);
      }
      if (holder && pn.pos !== "APT") this.holderKey.set(holder, key);
      if (holder && pn.pos !== "APT") {
        if (old && old.holder === holder) { this.profAdd(key, "atc_s", Math.min(now - old.at, 60_000) / 1000, now); if (pn.pos === "APP") this.profAdd(key, "app_s", Math.min(now - old.at, 60_000) / 1000, now); }
        else {   // taking a NEW role: 2 minutes after the last one taken before another can be taken
          const lc = this.lastClaim.get(holder);
          if (pn.pos !== "ALL" && lc && lc.name !== name && now - lc.at < ROLE_COOLDOWN_MS) return json({ error: "role_cooldown", remaining_s: Math.ceil((ROLE_COOLDOWN_MS - (now - lc.at)) / 1000) }, 409);
          if (pn.pos !== "ALL") this.lastClaim.set(holder, { name, at: now });
        }
      }
      const atis = old && old.atis;
      const t = { name, apt: pn.apt, pos: pn.pos, freq, ...(pn.pos === "CTR" ? { radius } : {}), holder: holder || undefined, ctl: holder ? (this.ctlName(request) || undefined) : undefined, nick: holder ? (this.nickOf(key) || undefined) : undefined, oip: (old && old.oip) || ipt || undefined, latitude: lat, longitude: lon, altitude_ft: Number(d.altitude_ft) || 0, at: now, member: request.headers.get("X-Member") === "1", sec: reqSec(request), atis };
      if (pn.pos === "APT") {   // the creator owns the airport (kept across re-PUTs); bans live on the airport record
        const ow = (old && old.owner) || String(d.owner || "").slice(0, 40);
        if (ow) { t.owner = ow; this.holderKey.set(ow, key); }
        if (old && old.bans) t.bans = old.bans;
        if (old && old.approval) t.approval = true;
        if (old && old.ok) t.ok = old.ok;
        if (old && old.pend) t.pend = old.pend;
      }
      if (pn.pos === "TWR" || pn.pos === "APP") { const pc = d.poly === undefined ? (old && old.poly) : cleanPoly(d.poly, lat, lon, pn.pos); if (pc) t.poly = pc; }   // real airspace outline (null/invalid = back to the circle)
      this.towers.set(name, t);
      await this.ctx.storage.put("tower:" + name, t);
      return json({ success: true, callsign: "ATC_" + name, position: pn.pos, airport: pn.apt, poly: !!t.poly });
    }
    if (p.startsWith("/api/account")) return this.accountApi(request, key, m, p);
    if (p === "/api/friends" || p.startsWith("/api/friends/")) return this.friendsApi(request, key, m, p);
    if (p === "/api/logbook" || p.startsWith("/api/logbook/")) return this.logbookApi(request, key, m, p, url);
    if (p === "/api/training/result" && (m === "PUT" || m === "POST")) return this.trainResult(key, await request.json().catch(() => ({})), Date.now());
    if (p === "/api/profile") {
      const pr = this.profGet(key);
      if (m === "PUT" || m === "POST") {
        const d = await request.json().catch(() => ({}));
        pr.nick = String(d.nick ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 20); pr.saved = Date.now();
        this.ctx.storage.put("prof:" + this.pkey(key), pr);
      }
      if (m === "GET" || m === "PUT" || m === "POST") return json({ nick: pr.nick, flight_s: Math.round(pr.flight_s), atc_s: Math.round(pr.atc_s), flights: pr.flights || 0, landings: pr.landings || 0, rep: Number.isFinite(pr.rep) ? pr.rep : REP_START, stars: starsOf(pr), stripes: stripesOf(pr), atc_violations: pr.cviol || 0, gw_actions: pr.gw || 0, own_ops: pr.ops || 0, app_s: Math.round(pr.app_s || 0), all_roles: request.headers.get("X-Member") === "1", training: { sessions: (pr.tr && pr.tr.sessions) || 0, handled: (pr.tr && pr.tr.handled) || 0, best_twr: (pr.tr && pr.tr.best_twr) || 0, best_app: (pr.tr && pr.tr.best_app) || 0, credited: { atc_s: (pr.tr && pr.tr.atc_s) || 0, app_s: (pr.tr && pr.tr.app_s) || 0, ops: (pr.tr && pr.tr.ops) || 0 } }, ...this.gradeInfo(pr) });
    }
    if (m === "DELETE" && p === "/api/atc/tower") {
      if (this.noCred(request)) return json({ error: "atc_credential" }, 403);
      const pn = parseTowerName(url.searchParams.get("name")), name = pn ? pn.name : String(url.searchParams.get("name") || "").trim().toUpperCase();
      { const ot = this.towers.get(name) || this.towers.get(pn && pn.apt); if (ot && secOf(ot) !== reqSec(request) && reqSec(request) !== "net") return json({ error: ot.member ? "member_tower" : "other_section", section: secOf(ot) }, 403); }
      const cur = this.towers.get(name), hq = String(url.searchParams.get("holder") || "");
      const lk = pn ? this.lockedApt(hq, Date.now()) : null;
      if (lk && lk !== pn.apt) return json({ error: "locked_to_airport", airport: lk }, 409);
      if (pn && pn.pos === "APT" && cur && cur.bans && Object.keys(cur.bans).length && !this.ownsApt(cur, hq, request) && request.headers.get("X-Member") !== "1")
        return json({ error: "not_owner", airport: pn.apt }, 403);   // closing would wipe the bans
      if (pn && pn.pos === "APT") {   // closing the airport removes its roles, unless another controller is live on one
        const roles = [...this.towers.values()].filter(t => (t.apt || t.name) === pn.apt && t.name !== name);
        if (roles.some(t => t.holder && t.holder !== hq && Date.now() - t.at <= POS_TTL_MS)) return json({ error: "position_taken", airport: pn.apt }, 409);
        for (const t of roles) { this.towers.delete(t.name); await this.ctx.storage.delete("tower:" + t.name); }
      }
      if (cur && cur.holder && cur.holder !== hq && Date.now() - cur.at <= POS_TTL_MS) return json({ error: "position_taken", position: cur.pos, airport: cur.apt }, 409);
      this.towers.delete(name);
      await this.ctx.storage.delete("tower:" + name);
      return json({ success: true });
    }

    // ---- Airport lead: approval switch, approve / deny pending controllers
    if (m === "POST" && (p === "/api/atc/approval" || p === "/api/atc/approve")) {
      if (this.noCred(request)) return json({ error: "atc_credential" }, 403);
      const d = await request.json().catch(() => ({}));
      const g = this.leadGuard(request, d);
      if (g.err) return g.err;
      const { a, apt, now } = g;
      if (p === "/api/atc/approval") {
        a.approval = d.on === true;
        if (a.approval) {   // people already working a role here stay approved
          a.ok = a.ok || {};
          for (const t of this.towers.values()) if ((t.apt || t.name) === apt && t.holder && now - t.at <= POS_TTL_MS) a.ok[t.holder] = { hid: hid(t.holder), at: now };
        } else { delete a.pend; delete a.ok; }
      } else {
        const id = String(d.hid || ""), k = a.pend && Object.keys(a.pend).find(x => a.pend[x].hid === id);
        if (!k) return json({ error: "not pending" }, 404);
        if (d.allow !== false) { a.ok = a.ok || {}; a.ok[k] = { hid: id, at: now }; }
        delete a.pend[k];
      }
      if (a.pend && !Object.keys(a.pend).length) delete a.pend;
      await this.ctx.storage.put("tower:" + apt, a);
      return json({ success: true, approval: !!a.approval });
    }

    // ---- Handoff of an aircraft between roles of the same airport (target must accept)
    if (m === "POST" && (p === "/api/atc/handoff" || p === "/api/atc/handoff/accept")) {
      if (this.noCred(request)) return json({ error: "atc_credential" }, 403);
      const d = await request.json().catch(() => ({}));
      const icao = String(d.icao_address || "").toUpperCase(), now = Date.now();
      const target = [...this.clients.values()].find(c => c.pos && c.pos.icao_address === icao);
      const me = this.roleOf(String(d.holder || "").slice(0, 40), p === "/api/atc/handoff" ? String(d.from || "").toUpperCase() : target && target.handoff && target.handoff.to);
      if (!me) return json({ error: "division_required" }, 409);
      if (!target) return json({ error: "aircraft not found" }, 404);
      if (p === "/api/atc/handoff") { const ob = this.airspaceBlock(String(d.holder || "").slice(0, 40), target); if (ob) return json(ob, 409); }
      if (p === "/api/atc/handoff") {
        const to = String(d.to || "").toUpperCase();
        if (!POS_NAMES.includes(to) || to === "ALL" || to === me.pos) return json({ error: "bad_target" }, 400);
        const tr = this.towers.get(me.apt + "_" + to);
        if (!tr || !tr.holder || now - tr.at > POS_TTL_MS) return json({ error: "not_staffed", position: to }, 409);
        const h = this.handlerOf(target);
        if (h && h.name !== me.name) return json({ error: "handled_by", position: h.pos, ctl: h.ctl || h.nick || "" }, 409);
        target.handoff = { from: me.pos, to, apt: me.apt, at: now };
        return json({ success: true });
      }
      const ho = target.handoff;
      if (!ho || now - ho.at > HANDOFF_TTL_MS || ho.apt !== me.apt || ho.to !== me.pos) return json({ error: "no_handoff" }, 404);
      target.handoff = null;
      if (d.accept === false) return json({ success: true, accepted: false });
      target.handler = me.name;
      if (me.freq) this.addMsg(target, "Contact " + POS_SPOKEN[me.pos] + " " + me.freq, "msg", {});
      return json({ success: true, accepted: true });
    }

    if (m === "POST" && (p === "/api/atc/kick" || p === "/api/atc/unban")) {
      if (this.noCred(request)) return json({ error: "atc_credential" }, 403);
      const d = await request.json().catch(() => ({}));
      const apt = String(d.airport || "").trim().toUpperCase(), who = String(d.holder || "").slice(0, 40), now = Date.now();
      const a = this.towers.get(apt), member = request.headers.get("X-Member") === "1";
      if (!a || a.pos !== "APT") return json({ error: "no airport open with that code" }, 404);
      if (!member) {
        if (!this.ownsApt(a, who, request)) return json({ error: "not_owner", airport: apt }, 403);
        const lk = this.lockedApt(who, now);
        if (lk && lk !== apt) return json({ error: "locked_to_airport", airport: lk }, 409);
      }
      a.bans = a.bans || {};
      if (p === "/api/atc/kick") {
        const pos = String(d.pos || "").toUpperCase(), role = POS_NAMES.includes(pos) && this.towers.get(apt + "_" + pos);
        if (!role) return json({ error: "no such role" }, 404);
        if (role.holder && role.holder !== a.owner) a.bans[role.holder] = { hid: hid(role.holder), pos, at: now };
        this.towers.delete(role.name); await this.ctx.storage.delete("tower:" + role.name);
      } else {
        const id = String(d.hid || ""), k = Object.keys(a.bans).find(x => a.bans[x].hid === id);
        if (!k) return json({ error: "not banned" }, 404);
        delete a.bans[k];
      }
      if (!Object.keys(a.bans).length) delete a.bans;
      await this.ctx.storage.put("tower:" + apt, a);
      return json({ success: true });
    }

    if (m === "GET" && p === "/api/atis") {
      const nm = String(url.searchParams.get("name") || "").trim().toUpperCase();
      const r = await this.atisFor(nm);
      if (r) return json(r);
      // no airport open: automatic ATIS from the METAR (letter follows the UTC hour)
      const w = await this.weather(nm);
      if (!w) return json({ error: "no tower open at that airport" }, 404);
      const hr = new Date(); hr.setUTCMinutes(0, 0, 0);
      return json({ name: nm, letter: String.fromCharCode(65 + new Date().getUTCHours()), runways: "", frequencies: "", remarks: "Automatic ATIS (no controller)", updated: hr.getTime(), weather: w, wx_ok: true, auto: true });
    }
    if ((m === "PUT" || m === "POST") && p === "/api/atc/atis") {
      if (this.noCred(request)) return json({ error: "atc_credential" }, 403);
      const d = await request.json().catch(() => ({}));
      const name = this.towerKey(String(d.name || "").trim().toUpperCase()), t = name && this.towers.get(name);
      if (!t) return json({ error: "no tower open at that airport" }, 404);
      if (secOf(t) !== reqSec(request) && reqSec(request) !== "net") return json({ error: t.member ? "member_tower" : "other_section", section: secOf(t) }, 403);
      const lk = this.lockedApt(String(d.holder || "").slice(0, 40), Date.now());
      if (lk && lk !== (t.apt || name)) return json({ error: "locked_to_airport", airport: lk }, 409);
      const a = t.atis || (t.atis = { letter: "A", runways: "", frequencies: "", remarks: "", at: Date.now(), sig: "" });
      const cl = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
      let change = d.bump === true;
      if (d.runways !== undefined) { const v = cl(d.runways, 40).toUpperCase(); if (v !== a.runways) { a.runways = v; change = true; } }
      if (d.frequencies !== undefined) { const v = cl(d.frequencies, 120); if (v !== a.frequencies) { a.frequencies = v; change = true; } }
      if (d.remarks !== undefined) { const v = cl(d.remarks, 200); if (v !== a.remarks) { a.remarks = v; change = true; } }
      if (change) { a.letter = nextLetter(a.letter); a.at = Date.now(); }
      await this.ctx.storage.put("tower:" + name, t);
      return json(await this.atisFor(t.apt || name));
    }

    if (p === "/api/manager/players" || p === "/api/manager/player") {
      if (request.headers.get("X-Mgr") !== "1") return json({ error: "not_manager" }, 403);
      const now = Date.now();
      const summary = pk => {
        const pr = this.prof.get(pk) || {}, ac = pk.startsWith("a:") ? this.accts.get(pk.slice(2)) : null;
        let online = null; for (const [k, c] of this.clients) if (c.pos && this.pkey(k) === pk) { online = c; break; }
        const lk = this.locks.get(pk), g = atcGrade(pr);
        return { id: pid(pk), name: ac ? ac.display : "", nick: pr.nick || "", account: !!ac, online: !!online, callsign: online && online.plan ? online.plan.callsign || "" : "", flight_s: Math.round(pr.flight_s || 0), atc_s: Math.round(pr.atc_s || 0), flights: pr.flights || 0, landings: pr.landings || 0, rep: Number.isFinite(pr.rep) ? pr.rep : REP_START, stars: starsOf(pr), atc_grade: g, atc_grade_name: GRADE_NAMES[g], grade_manual: Number.isInteger(pr.gov), pilot_grade: pilotGrade(pr), banned: !!pr.banned, ban_reason: pr.banned ? pr.banned.reason || "" : "", timeout_s: lk && lk.until > now ? Math.ceil((lk.until - now) / 1000) : 0, timeout_reason: lk && lk.until > now ? lk.note || lk.reason : "" };
      };
      const find = id => { id = String(id || ""); if (id.startsWith("a:")) return this.prof.has(id) || this.accts.has(id.slice(2)) ? id : null; for (const k of this.prof.keys()) if (!k.startsWith("a:") && pid(k) === id) return k; return null; };
      if (m === "GET") {
        const q = new URL(request.url).searchParams, term = String(q.get("q") || "").trim().toLowerCase(), lim = Math.min(Math.max(parseInt(q.get("limit")) || 50, 1), 100);
        const keys = new Set(this.prof.keys()); for (const id of this.accts.keys()) keys.add("a:" + id);
        let list = [...keys].map(summary);
        if (term) list = list.filter(x => x.name.toLowerCase().includes(term) || x.nick.toLowerCase().includes(term) || x.callsign.toLowerCase().includes(term) || x.id.toLowerCase().includes(term));
        list.sort((a, b) => (b.online - a.online) || (b.flight_s - a.flight_s));
        return json({ total: list.length, players: list.slice(0, lim) });
      }
      if (m === "POST") {
        let d = {}; try { d = await request.json(); } catch (e) {}
        const pk = find(d.id); if (!pk) return json({ error: "not_found" }, 404);
        const pr = this.profGet(pk), a = d.action, reason = String(d.reason || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 120);
        const drop = () => { for (const k of [...this.clients.keys()]) if (this.pkey(k) === pk) this.clients.delete(k); };
        if (a === "promote" || a === "demote") { const g = atcGrade(pr), n = a === "promote" ? g + 1 : g - 1; if (n < 0 || n > 3) return json({ error: "grade_limit", grade: GRADE_NAMES[g] }, 400); pr.gov = n; }
        else if (a === "grade_auto") delete pr.gov;
        else if (a === "timeout") {
          const mins = Math.round(Number(d.minutes)); if (!(mins >= 1 && mins <= 43200)) return json({ error: "bad_minutes" }, 400);
          const lk = { until: now + mins * 60_000, reason: "manager", at: now, note: reason }; this.locks.set(pk, lk); await this.ctx.storage.put("lock:" + pk, lk); drop();
        }
        else if (a === "untimeout") { this.locks.delete(pk); await this.ctx.storage.delete("lock:" + pk); }
        else if (a === "reset_penalties") {
          for (const f of ["violations", "vpts", "timeouts", "cviol", "sn", "pen", "vio"]) pr[f] = 0;
          pr.rep = REP_START; pr.sday = ""; this.locks.delete(pk); await this.ctx.storage.delete("lock:" + pk);
        }
        else if (a === "set_stats") {
          const st = d.stats || {}, map = { rep: "rep" };
          for (const k of Object.keys(st)) { if (!map[k]) continue; const v = Math.round(Number(st[k])); if (!(v >= 0 && v <= (k === "rep" ? REP_MAX : 99999))) return json({ error: "bad_value", field: k }, 400); pr[map[k]] = v; }
        }
        else if (a === "ban") { pr.banned = { at: now, reason }; drop(); }
        else if (a === "unban") delete pr.banned;
        else return json({ error: "bad_action" }, 400);
        pr.saved = now; await this.ctx.storage.put("prof:" + pk, pr);
        return json({ success: true, player: summary(pk) });
      }
    }

    if (p === "/api/manager/simbrief") {   // import a SimBrief flight plan (latest OFP of a username / pilot id) as bot form fields
      if (request.headers.get("X-Mgr") !== "1") return json({ error: "not_manager" }, 403);
      const u = (url.searchParams.get("user") || "").trim();
      if (!u) return json({ error: "user_required" }, 400);
      let j; try { const r = await fetch("https://www.simbrief.com/api/xml.fetcher.php?json=1&" + (/^\d+$/.test(u) ? "userid=" : "username=") + encodeURIComponent(u)); if (!r.ok) return json({ error: "simbrief_not_found" }, 404); j = await r.json(); } catch (e) { return json({ error: "simbrief_failed" }, 502); }
      const g = j.general || {}, fx = [].concat((j.navlog || {}).fix || []);
      const pts = fx.filter(f => f.type !== "apt" && f.is_sid_star !== "1" && Number.isFinite(Number(f.pos_lat)) && Number.isFinite(Number(f.pos_long)));
      const step = Math.max(1, Math.ceil(pts.length / 12)), wps = pts.filter((_, i) => i % step === 0).slice(0, 12).map(f => ({ lat: Math.round(Number(f.pos_lat) * 1e4) / 1e4, lon: Math.round(Number(f.pos_long) * 1e4) / 1e4, ident: f.ident }));
      const dep = ((j.origin || {}).icao_code || "").toUpperCase(), arr = ((j.destination || {}).icao_code || "").toUpperCase();
      if (!dep || !arr) return json({ error: "simbrief_no_plan" }, 404);
      return json({ callsign: String((g.icao_airline || "") + (g.flight_number || "")).toUpperCase() || undefined, model: ((j.aircraft || {}).icaocode || "").toUpperCase(), dep, arr, dep_rwy: (j.origin || {}).plan_rwy || "", arr_rwy: (j.destination || {}).plan_rwy || "", cruise: String(Number(g.initial_altitude) || ""), route: g.route || "", wps });
    }

    if (p === "/api/manager/bots") {
      if (request.headers.get("X-Mgr") !== "1") return json({ error: "not_manager" }, 403);
      if (m === "GET") return json({ bots: [...this.bots.values()].map(b => ({ id: b.id, callsign: b.def.callsign, nick: b.def.nick || "", model: b.def.model, dep: b.def.dep, arr: b.def.arr, loop: !!b.def.loop, landed: b.s.landed, status: botStatus(b) })) });
      if (m === "DELETE") {
        const sp0 = url.searchParams;
        if (sp0.get("all") === "1") { for (const id of [...this.bots.keys()]) this.dropBot(id); }
        else { const id = Number(sp0.get("id")); if (!this.bots.has(id)) return json({ error: "not_found" }, 404); this.dropBot(id); }
        await this.saveBots(); return json({ success: true });
      }
      if (m === "POST" || m === "PUT") {
        const d = await request.json().catch(() => ({}));
        const dep = up(d.dep), arr = up(d.arr), cs0 = up(d.callsign).replace(/[^A-Z0-9]/g, "").slice(0, 8);
        if (!/^[A-Z]{4}$/.test(dep) || !/^[A-Z]{4}$/.test(arr) || dep === arr) return json({ error: "bad_airports" }, 400);
        if (cs0.length < 2) return json({ error: "bad_callsign" }, 400);
        const count = Math.max(1, Math.min(MAX_BOTS, Math.floor(Number(d.count) || 1)));
        if (this.bots.size + count > MAX_BOTS) return json({ error: "too_many", detail: "max " + MAX_BOTS }, 409);
        const cruise = parseAlt(d.cruise) || 30000;
        const wps = (Array.isArray(d.wps) ? d.wps.map(w => [w.lat, w.lon]) : String(d.wps || "").split(/\n|;/).map(l => l.split(/[,\s]+/).filter(Boolean))).map(a => ({ lat: Number(a[0]), lon: Number(a[1]) })).filter(w => Number.isFinite(w.lat) && Number.isFinite(w.lon) && Math.abs(w.lat) <= 90 && Math.abs(w.lon) <= 180).slice(0, 12);
        const [pa, pb] = await Promise.all([this.airportFor(dep), this.airportFor(arr)]);
        if (!pa || !pb) return json({ error: "airport_not_found", detail: !pa ? dep : arr }, 400);
        const warnings = [], rw = r => String(r || "").toUpperCase().replace(/\s/g, "").slice(0, 4), drw = rw(d.dep_rwy), arw = rw(d.arr_rwy);
        const [ia, ib] = await Promise.all([drw ? this.ilsFor(dep, drw).catch(() => null) : null, arw ? this.ilsFor(arr, arw).catch(() => null) : null]);
        if (drw && !ia) warnings.push("No runway data for " + dep + " " + drw + ": departing from the airport point.");
        if (arw && !ib) warnings.push("No runway data for " + arr + " " + arw + ": landing at the airport point.");
        const A = { lat: pa.lat, lon: pa.lon, elev: pa.elev, ils: ia }, B = { lat: pb.lat, lon: pb.lon, elev: pb.elev, ils: ib };
        // ground plans (stand, taxi routes, runway exit) need both runways and OSM taxiway data at both airports
        let ga = null, gb = null;
        if (ia && ib) { [ga, gb] = await Promise.all([this.graphFor(dep, pa.lat, pa.lon).catch(() => null), this.graphFor(arr, pb.lat, pb.lon).catch(() => null)]); }
        const usedAt = new Map(), use = (apt, ref) => { if (!usedAt.has(apt)) usedAt.set(apt, new Set()); usedAt.get(apt).add(ref); };
        for (const o of this.bots.values()) if (o.G) { use(o.def.dep, o.G.A.ref); use(o.def.arr, o.G.B.ref); }
        let noGround = 0;
        const mm = /^(.*?)(\d+)$/.exec(cs0), now = Date.now(), sp = Math.max(0, Number(d.spacing_min) || 0) * 60;
        const model = String(d.model || "B738").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6) || "B738";
        for (let i = 0; i < count; i++) {
          const callsign = count === 1 ? cs0 : mm ? (mm[1] + String(Number(mm[2]) + i).padStart(mm[2].length, "0")).slice(0, 8) : (cs0 + (i + 1)).slice(0, 8);
          const id = ++this.botSeq, def = { callsign, nick: String(d.nick || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 20), model, dep, arr, cruise, wps, loop: d.loop !== false, turn: Math.max(0, Math.min(7200, Number(d.turn) || 300)), sec: d.sec === "net" ? "net" : "expert", dep_rwy: drw, arr_rwy: arw };
          let G = null;
          if (ga && gb) {
            const x = groundFor(ga, ia, drw, usedAt.get(dep) || new Set()), y = x && groundFor(gb, ib, arw, usedAt.get(arr) || new Set());
            if (x && y) { G = { A: x, B: y }; use(dep, x.ref); use(arr, y.ref); await this.ctx.storage.put("botg:" + id, G); } else noGround++;
          }
          this.bots.set(id, mkBot(id, def, A, B, now, i * sp, G));
        }
        if (ia && ib && !(ga && gb)) warnings.push("No taxiway data for " + (!ga ? dep : arr) + ": bots start in the air and disappear at touchdown.");
        else if (noGround) warnings.push(noGround + " bot(s) found no free stand with a taxi route and use the simple start (airborne, disappear at touchdown).");
        else if (!ia || !ib) warnings.push("Give both runways to get gate-to-gate ground handling.");
        await this.saveBots(); this.botT = 0; this.advanceBots(Date.now());
        return json({ success: true, added: count, warnings });
      }
    }
    // ---- Events ----
    if (p === "/api/events" && m === "GET") {
      const now = Date.now(), pk = this.pkey(key), me = pk.startsWith("a:") ? pk.slice(2) : "";
      const list = [...this.events.values()].filter(e => e.end > now - 12 * 3600000).sort((a, b) => a.start - b.start).map(e => this.evView(e, me, now));
      return json({ events: list, now, account: me ? (this.accts.get(me) || {}).display || me : "" });
    }
    if (p === "/api/events/replay" && m === "GET") {
      const e = this.events.get(String(new URL(request.url).searchParams.get("id") || ""));
      if (!e || !(e.tw || []).length || Date.now() < e.start) return json({ error: "no_replay" }, 404);
      const tracks = [];
      for (const who of e.tw) {
        const k = e.id + ":" + who; let t = this.etrk.get(k) || await this.ctx.storage.get("evt:" + k);
        if (!t || !t.pts.length) continue;
        const sl = e.pilots.find(x => x.who === who) || {};
        tracks.push({ callsign: t.cs || sl.callsign || "", name: sl.name || "", pts: t.pts });
      }
      return json({ id: e.id, title: e.title, start: e.start, end: e.end, apt: e.apt, tracks });
    }
    if ((p === "/api/events/signup" || p === "/api/events/leave") && (m === "POST" || m === "PUT")) {
      const d = await request.json().catch(() => ({})), pk = this.pkey(key);
      if (!pk.startsWith("a:")) return json({ error: "account_required" }, 401);
      const me = pk.slice(2), e = this.events.get(String(d.id || ""));
      if (!e) return json({ error: "no_event" }, 404);
      const sm = /^([pc])(\d{1,3})$/.exec(String(d.slot || "")); if (!sm) return json({ error: "bad_slot" }, 400);
      const arr = sm[1] === "p" ? e.pilots : e.ctl, sl = arr[Number(sm[2])]; if (!sl) return json({ error: "bad_slot" }, 400);
      const now = Date.now();
      if (p.endsWith("/leave")) {
        if (sl.who !== me) return json({ error: "not_yours" }, 403);
        sl.who = ""; sl.name = ""; sl.at = 0;
      } else {
        if (now > e.end) return json({ error: "event_over" }, 409);
        if (sl.who && sl.who !== me) return json({ error: "slot_taken" }, 409);
        if (sl.who === me) return json({ success: true, event: this.evView(e, me, now) });
        if (arr.some(x => x.who === me)) return json({ error: "already_signed", kind: sm[1] === "p" ? "pilot" : "controller" }, 409);
        sl.who = me; sl.name = this.nickOf(key) || (this.accts.get(me) || {}).display || me; sl.at = now; sl.sec = reqSec(request);
      }
      await this.ctx.storage.put("ev:" + e.id, e);
      return json({ success: true, event: this.evView(e, me, now) });
    }
    if (p === "/api/events/notify" && (m === "POST" || m === "PUT")) {
      const d = await request.json().catch(() => ({})), pk = this.pkey(key);
      if (!pk.startsWith("a:")) return json({ error: "account_required" }, 401);
      const me = pk.slice(2), e = this.events.get(String(d.id || ""));
      if (!e) return json({ error: "no_event" }, 404);
      if (!e.pilots.some(x => x.who === me) && !e.ctl.some(x => x.who === me)) return json({ error: "not_signed_up" }, 409);
      e.notify = e.notify || {}; if (d.on === false) delete e.notify[me]; else e.notify[me] = true;
      await this.ctx.storage.put("ev:" + e.id, e);
      return json({ success: true, event: this.evView(e, me, Date.now()) });
    }
    if (p === "/api/manager/events") {
      if (request.headers.get("X-Mgr") !== "1") return json({ error: "not_manager" }, 403);
      const q = new URL(request.url).searchParams;
      if (m === "DELETE") {
        const id = String(q.get("id") || ""); if (!this.events.has(id)) return json({ error: "not_found" }, 404);
        for (const w of (this.events.get(id).tw || [])) { this.etrk.delete(id + ":" + w); await this.ctx.storage.delete("evt:" + id + ":" + w); }
        this.events.delete(id); await this.ctx.storage.delete("ev:" + id); return json({ success: true });
      }
      if (m === "PUT" || m === "POST") {
        const d = await request.json().catch(() => ({})), now = Date.now();
        const old = d.id ? this.events.get(String(d.id)) : null;
        if (d.id && !old) return json({ error: "not_found" }, 404);
        const title = evClean(d.title, 80); if (!title) return json({ error: "title_required" }, 400);
        const start = evTime(d.start); if (!isFinite(start)) return json({ error: "bad_start" }, 400);
        const hrs = Math.min(24, Math.max(0.5, Number(d.duration_h) || 3)), end = start + Math.round(hrs * 3600000);
        const e = old || { id: "e" + now.toString(36) + Math.random().toString(36).slice(2, 5), pilots: [], ctl: [], at: now };
        if (!old && this.events.size >= EV_MAX) return json({ error: "too_many" }, 409);
        Object.assign(e, { title, desc: evClean(d.desc, 600), start, end, apt: evIcao(d.apt), route: evClean(d.route, 300) });
        const addP = Array.isArray(d.pilots) ? d.pilots : [], addC = Array.isArray(d.ctl) ? d.ctl : [];
        for (const x of addP) {
          if (e.pilots.length >= EV_PILOT_MAX) break;
          const cs = evClean(x.callsign, 12).toUpperCase(); if (!cs) continue;
          const ws = (Array.isArray(x.wps) ? x.wps : []).map(w => ({ lat: Math.round(Number(w.lat) * 1e4) / 1e4, lon: Math.round(Number(w.lon) * 1e4) / 1e4 })).filter(w => Math.abs(w.lat) <= 90 && Math.abs(w.lon) <= 180).slice(0, 12);
          e.pilots.push({ callsign: cs, dep: evIcao(x.dep), arr: evIcao(x.arr), model: String(x.model || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4), dep_rwy: cleanRunway(x.dep_rwy) || "", arr_rwy: cleanRunway(x.arr_rwy) || "", cruise: evClean(x.cruise, 8), route: evClean(x.route, 300), wps: ws, who: "", name: "", at: 0 });
        }
        for (const x of addC) {
          if (e.ctl.length >= EV_CTL_MAX) break;
          const apt = evIcao(x.apt), pos = String(x.pos || "").toUpperCase(); if (!apt || !EV_CTL_POS.includes(pos)) continue;
          e.ctl.push({ apt, pos, who: "", name: "", at: 0 });
        }
        this.events.set(e.id, e); await this.ctx.storage.put("ev:" + e.id, e);
        return json({ success: true, id: e.id, event: this.evView(e, "", now) });
      }
      if (m === "GET") return json({ events: [...this.events.values()].sort((a, b) => a.start - b.start).map(e => this.evView(e, "", Date.now())) });
    }
    if (p === "/api/manager/events/free" && (m === "POST" || m === "PUT")) {
      if (request.headers.get("X-Mgr") !== "1") return json({ error: "not_manager" }, 403);
      const d = await request.json().catch(() => ({})), e = this.events.get(String(d.id || ""));
      if (!e) return json({ error: "not_found" }, 404);
      const sm = /^([pc])(\d{1,3})$/.exec(String(d.slot || "")), arr = sm && (sm[1] === "p" ? e.pilots : e.ctl), sl = arr && arr[Number(sm[2])];
      if (!sl) return json({ error: "bad_slot" }, 400);
      if (d.remove === true) arr.splice(Number(sm[2]), 1); else { sl.who = ""; sl.name = ""; sl.at = 0; }
      await this.ctx.storage.put("ev:" + e.id, e);
      return json({ success: true, event: this.evView(e, "", Date.now()) });
    }
    if (p === "/api/manager/creds") {
      if (request.headers.get("X-Mgr") !== "1") return json({ error: "not_manager" }, 403);
      const q = new URL(request.url).searchParams;
      if (m === "GET") return json({ creds: [...this.creds].map(([code, v]) => ({ code, name: v.name, at: v.at })).sort((a, b) => b.at - a.at) });
      if (m === "PUT") {
        let d = {}; try { d = await request.json(); } catch (e) {}
        const name = String(d.name || "").trim().slice(0, 40);
        if (!name) return json({ error: "name_required" }, 400);
        if (this.creds.size >= 200) return json({ error: "too_many" }, 409);
        let code = newCred(); while (this.creds.has(code)) code = newCred();
        const v = { name, at: Date.now() }; this.creds.set(code, v); await this.ctx.storage.put("cred:" + code, v); if (!this.credOn) { this.credOn = true; await this.ctx.storage.put("credon", true); }
        return json({ success: true, code, name, at: v.at });
      }
      if (m === "DELETE") {
        const code = String(q.get("code") || "").trim();
        if (!this.creds.has(code)) return json({ error: "not_found" }, 404);
        this.creds.delete(code); await this.ctx.storage.delete("cred:" + code);
        return json({ success: true });
      }
    }

    if (m === "GET" && p === "/api/health")
      return json({ status: "ok", ev: (() => { const n = Date.now(); let r = ""; for (const e of this.events.values()) { if (n >= e.start && n <= e.end) return "live"; if (n < e.start) r = "upcoming"; } return r; })(), latest_android: LATEST.android, latest_pc: LATEST.pc, active_clients: this.clients.size, pilots: [...this.clients.values()].filter(c => c.pos && !c.bot && secOf(c) === reqSec(request)).length, towers: [...this.towers.values()].filter(t => secOf(t) === reqSec(request)).length, mode: reqSec(request), member: request.headers.get("X-Member") === "1", atc: this.atcState(request) === "1", atc_required: this.atcState(request) !== "n", mgr: request.headers.get("X-Mgr") === "1" });

    if (m === "GET" && p === "/api/traffic") {
      const q = url.searchParams;
      const lat = parseFloat(q.get("lat") ?? q.get("latitude") ?? "0") || 0;
      const lon = parseFloat(q.get("lon") ?? q.get("lng") ?? q.get("longitude") ?? "0") || 0;
      const rad = parseFloat(q.get("radius_miles") ?? q.get("radius") ?? "250") || 250;
      return json(this.trafficBody(key, lat, lon, rad, undefined, reqSec(request)));
    }

    if ((m === "POST" || m === "PUT") && p === "/api/position") {
      const blocked = this.crashBlock(key);
      if (blocked) { this.clients.delete(key); return blocked; }
      let d = await request.json().catch(() => ({}));
      if (d.position && typeof d.position === "object") d = d.position;
      const lat = pick(d, "latitude", "lat"), lon = pick(d, "longitude", "lon", "lng");
      if (lat === undefined || lon === undefined) return json({ error: "latitude/longitude required" }, 400);
      const icao = String(pick(d, "icao_address", "icao") ?? (await keyIcao(key))).toUpperCase();
      const alt = pick(d, "altitude_ft", "altitude");
      const hdg = pick(d, "heading_true", "track", "heading");
      const gs = pick(d, "ground_speed", "velocity_knots", "gs");
      const vs = pick(d, "vertical_speed_ft_min", "vertical_speed");
      const sq = pick(d, "squawk_code", "squawk");
      const pos = {
        icao_address: icao, callsign: pick(d, "callsign") ?? icao,
        latitude: lat, longitude: lon,
        altitude_ft: alt, altitude: alt, heading_true: hdg, track: hdg,
        ground_speed: gs, velocity_knots: gs,
        vertical_speed_ft_min: vs, vertical_speed: vs,
        squawk: sq, squawk_code: sq,
        airborne_flag: pick(d, "airborne_flag"),
        heading_mag: pick(d, "heading_mag"),
        eta_min: pick(d, "eta_min"),
        landing_fpm: pick(d, "landing_fpm"),
        terminal: pick(d, "terminal") === true,
        voice: pick(d, "voice") !== false,
        auto_atc: pick(d, "auto_atc") !== false,   // pilot switched Auto ATC off in Settings
        phase: pick(d, "phase"), rwy_on: pick(d, "rwy_on"), on_rwy: pick(d, "on_rwy"), rwy_apt: pick(d, "rwy_apt"), arr_nm: pick(d, "arr_nm"), fq_dep: pick(d, "fq_dep"), fq_arr: pick(d, "fq_arr"), freq: normFreq(pick(d, "freq")),
        airplane_model: pick(d, "airplane_model"),
        airplane_livery: pick(d, "airplane_livery", "livery"),
        timestamp: pick(d, "timestamp") ?? Math.floor(Date.now() / 1000),
      };
      let c = this.clients.get(key);
      if (!c) {
        const rec = await this.ctx.storage.get("sq:" + icao);
        c = { plan: (await this.ctx.storage.get("plan:" + key)) || {}, route: (await this.ctx.storage.get("route:" + key)) || null,
              assigned: rec && Date.now() - rec.at < ASSIGN_TTL_MS ? rec : null };
      }
      { const esl = this.evSlotOf(key, Date.now()); if (esl) {   // event slot: its plan and aircraft replace the pilot's own (also if he signed up while the app was already flying)
        if (c.plan.callsign !== esl.callsign || c.plan.departure_airport !== esl.dep || c.plan.arrival_airport !== esl.arr) { this.evPlan(c.plan, esl); this.ctx.storage.put("plan:" + key, c.plan); this.evRoute(key, c, esl).catch(() => {}); }
        if (esl.model) { pos.airplane_model = esl.model; } } }
      if (pos.phase === "air" && c.seen) { const gap = Math.min(Date.now() - c.seen, 10_000) / 1000; this.profAdd(key, "flight_s", gap, Date.now()); c.airS = (c.airS || 0) + gap; }
      else if (c.pos && c.pos.phase === "air" && pos.phase && pos.phase !== "air" && !(Number.isFinite(Number(pos.landing_fpm)) && Number(pos.landing_fpm) <= HARD_LANDING_FPM)) {   // touchdown (not a crash)
        const pf = this.profGet(key); pf.landings += 1; this.evCredit(key, "landings", 1, Date.now());
        if ((c.airS || 0) >= FLIGHT_MIN_AIR_S) { pf.flights += 1; this.evCredit(key, "flights", 1, Date.now()); this.repAdd(key, REP.flight, Date.now()); }
        c.airS = 0; pf.saved = Date.now(); this.ctx.storage.put("prof:" + this.pkey(key), pf);
      }
      this.lbTrack(key, c, pos, Date.now());
      await this.evTrack(key, pos, normCallsign(c.plan.callsign), Date.now());
      c.pos = pos; c.seen = Date.now(); c.member = request.headers.get("X-Member") === "1"; c.sec = reqSec(request);
      if (pos.phase === "air" && c.taxi) c.taxi = null;
      const lg = pick(d, "lang"); if (lg === "pt" || lg === "en") c.lang = lg;
      const lf = Number(pos.landing_fpm);
      if (pos.landing_fpm !== undefined && Number.isFinite(lf) && lf <= HARD_LANDING_FPM) {
        // hard landing = crash: the plane vanishes from traffic, an X is marked, the pilot waits CRASH_TIMEOUT_MS
        const now = Date.now();
        const lk = this.lockFor(key, "crash", now, { latitude: lat, longitude: lon, landing_fpm: Math.round(lf) });
        const cr = { key, icao, callsign: normCallsign(c.plan.callsign ?? pos.callsign), latitude: lat, longitude: lon, member: !!c.member, sec: secOf(c), landing_fpm: Math.round(lf), at: now, until: lk.until };
        this.crashes.set(key, cr);
        await this.ctx.storage.put("crash:" + key, cr);
        this.clients.delete(key);
        return this.crashBlock(key);
      }
      this.clients.set(key, c);
      if (this.midair(key, c, Date.now())) return this.crashBlock(key);
      this.separation(key, c, Date.now());
      const messages = [];
      for (const x of this.msgs.values()) if (x.icao === icao && x.status === "sent") { x.status = "delivered"; messages.push({ id: x.id, text: x.text, kind: x.kind, urgent: !!x.urgent, at: x.at }); }
      messages.push(...this.track(key, c, Date.now()));
      const reply = { success: true, messages, traffic_alerts: this.trafficAlerts(key, c) };
      { const cl = this.raClear(key, c); if (cl.length) reply.traffic_clear = cl; }
      const sApt = up(c.pos.phase === "air" ? c.plan.arrival_airport : c.plan.departure_airport);
      const stations = sApt ? [...this.towers.values()].filter(t => t.freq && secOf(t) === secOf(c) && (t.apt || t.name) === sApt).map(t => ({ pos: t.pos || "TWR", freq: t.freq, airport: sApt })) : [];
      if (stations.length) reply.stations = stations;
      const voice = [];
      for (const v of this.clips.values()) if (v.dir === "down" && v.icao === icao && !v.delivered) { v.delivered = true; voice.push({ id: v.id, audio: v.audio, mime: v.mime, ms: v.ms, at: v.at }); }
      if (voice.length) reply.voice = voice;
      if (url.searchParams.get("traffic") === "1") {
        // our client: nearest 100 entries (whole planet) + crashes, so it needs no separate /api/traffic poll
        const t = this.trafficList(key, lat, lon, 13000, 100, secOf(c));
        reply.aircraft = t.out; reply.truncated = t.truncated; reply.crashes = this.crashList(secOf(c));
      }
      return json(reply);
    }

    if ((m === "POST" || m === "PUT") && p === "/api/flightplan") {
      const blocked = this.crashBlock(key);
      if (blocked) return blocked;
      let d = await request.json().catch(() => ({}));
      if (d.flightplan && typeof d.flightplan === "object") d = d.flightplan;
      const plan = {};
      for (const [k, v] of Object.entries(d).slice(0, 30))
        if (["string", "number", "boolean"].includes(typeof v)) plan[k] = typeof v === "string" ? v.slice(0, 500) : v;
      if ("sid" in plan) plan.sid = cleanProc(plan.sid);
      if ("star" in plan) plan.star = cleanProc(plan.star);
      const c = this.clients.get(key) || {};
      const esl = this.evSlotOf(key, Date.now()); if (esl) this.evPlan(plan, esl);   // signed up to an event slot: the slot's plan replaces the pilot's
      c.plan = plan; c.seen = Date.now(); c.route = null;   // a new plan drops the old SimBrief route (the app sends the route right after)
      await this.ctx.storage.put("plan:" + key, plan);
      await this.ctx.storage.delete("route:" + key);
      this.clients.set(key, c);
      if (esl) await this.evRoute(key, c, esl);
      return json({ success: true, ...(esl ? { event_plan: true } : {}) });
    }

    // ---- SimBrief route: sent once by the app after the plan; never part of traffic replies. points: [[lat, lon, alt_ft, ident], ...]
    if ((m === "POST" || m === "PUT") && p === "/api/flightplan/route") {
      const blocked = this.crashBlock(key);
      if (blocked) return blocked;
      const d = await request.json().catch(() => ({}));
      { const c0 = this.clients.get(key); if (c0 && c0.route && c0.route.ev) return json({ success: true, event_plan: true }); }   // the event slot's route stays
      if (!Array.isArray(d.points)) return json({ error: "points required" }, 400);
      const pts = [];
      for (const q of d.points.slice(0, ROUTE_MAX)) {
        if (!Array.isArray(q)) continue;
        const la = Number(q[0]), lo = Number(q[1]);
        if (!Number.isFinite(la) || !Number.isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) continue;
        const al = Number(q[2]);
        pts.push([Math.round(la * 1e5) / 1e5, Math.round(lo * 1e5) / 1e5, Number.isFinite(al) ? Math.round(al) : null, String(q[3] ?? "").slice(0, 12), q[4] === "S" || q[4] === "A" ? q[4] : ""]);
      }
      if (pts.length < 2) return json({ error: "need at least 2 valid points" }, 400);
      const route = { points: pts, route: typeof d.route === "string" ? d.route.slice(0, 1500) : "", at: Date.now() };
      const c = this.clients.get(key) || {};
      c.route = route; c.seen = Date.now();
      await this.ctx.storage.put("route:" + key, route);
      this.clients.set(key, c);
      return json({ success: true, points: pts.length });
    }
    if (m === "GET" && p === "/api/taxi") {
      const icao = String(url.searchParams.get("icao_address") || "").toUpperCase();
      const target = icao ? [...this.clients.values()].find(c => c.pos && c.pos.icao_address === icao) : this.clients.get(key);   // no id = the caller's own route
      if (!target || !target.taxi || Date.now() >= target.taxi.until || (secOf(target) !== reqSec(request))) return json({ error: "no taxi route" }, 404);
      return json(target.taxi);
    }
    if (m === "GET" && p === "/api/route") {
      const icao = String(url.searchParams.get("icao_address") || "").toUpperCase();
      const target = [...this.clients.values()].find(c => c.pos && c.pos.icao_address === icao);
      if (!target || !target.route) return json({ error: "no route" }, 404);
      return json(target.route);
    }

    if (m === "DELETE" && p === "/api/position") {
      this.clients.delete(key);
      await this.ctx.storage.delete("route:" + key);
      return json({ success: true });
    }
    return json({ error: "not found" }, 404);
  }
}
