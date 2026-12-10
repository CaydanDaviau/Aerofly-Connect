import { Hub, TEST } from "./src/index.js";
TEST.skipGrades = true;
let clock = 1_800_000_000_000; Date.now = () => clock;
const store = new Map();
const ctx = { storage: { get: async k => store.get(k), put: async (k, v) => { store.set(k, v); }, delete: async k => { for (const x of [].concat(k)) store.delete(x); return true; }, list: async ({ prefix }) => new Map([...store].filter(([k]) => k.startsWith(prefix)).sort((a, b) => a[0] < b[0] ? -1 : 1)) }, blockConcurrencyWhile: async f => f(), acceptWebSocket() {}, setWebSocketAutoResponse() {}, getWebSockets: () => [] };
let hub = new Hub(ctx);
let fails = 0; const t = (n, c) => { console.log(n + ": " + (c ? "PASS" : "FAIL")); if (!c) fails++; };
const call = async (method, path, body, key = "k1") => { const r = await hub.fetch(new Request("https://x" + path, { method, body: body && JSON.stringify(body), headers: { "X-API-Key": key, "Content-Type": "application/json" } })); return { s: r.status, j: await r.json().catch(() => ({})) }; };
const reg = async n => (await call("POST", "/api/account/register", { name: n, password: "secret1" }, "dev-" + n)).j.token;
const tick = async (key, phase, o = {}) => call("POST", "/api/position", { latitude: -15.87, longitude: -47.92, altitude_ft: 0, ground_speed: 0, heading_true: 90, phase, airplane_model: "B738", callsign: "TEST1", ...o }, key);
const sleep = s => { clock += s * 1000; };
// fly: ground ticks, then air ticks every 10 s moving east at ~420 kt (~0.117 nm/s -> ~1.17 nm per tick), then touchdown
async function fly(key, mins, land = { fpm: -180, apt: "SBGR", rwy: "09L" }) {
  await tick(key, "ground", { rwy_apt: "SBBR", on_rwy: "11L" }); sleep(10);
  let lon = -47.92;
  for (let i = 0; i < mins * 6; i++) { lon += 0.0194; await tick(key, "air", { longitude: lon, altitude_ft: 35000, ground_speed: 420, vertical_speed_ft_min: 0 }); sleep(10); }
  if (land) { await tick(key, "ground", { longitude: lon, ground_speed: 120, landing_fpm: land.fpm, rwy_apt: land.apt, on_rwy: land.rwy }); sleep(10); }
}
const ta = await reg("Ana"), tb = await reg("Bruno"), tc = await reg("Caio");
store.set("plan:" + ta, { callsign: "TEST1", departure_airport: "SBBR", arrival_airport: "SBGR" });

await fly(ta, 20);
let r = await call("GET", "/api/logbook", null, ta);
t("one flight saved", r.s === 200 && r.j.account && r.j.total === 1 && r.j.entries.length === 1);
let e = r.j.entries[0] || {};
t("callsign, model, planned route", e.cs === "TEST1" && e.model === "B738" && e.dep === "SBBR" && e.arr === "SBGR");
t("detected airports and runways", e.dep_a === "SBBR" && e.arr_a === "SBGR" && e.dep_rwy === "11L" && e.arr_rwy === "09L");
t("air time ~20 min", e.air_s >= 1150 && e.air_s <= 1250);
t("distance, max alt / gs", e.nm > 120 && e.nm < 200 && e.max_alt === 35000 && e.max_gs === 420);
t("landing rate", e.fpm === -180 && e.crash === false && e.tg === 0);
t("stats and profile totals", r.j.stats.flights === 1 && r.j.stats.best_fpm === -180 && r.j.stats.airports === 2 && r.j.stats.top_model === "B738" && r.j.profile.flights === 1);

// short hop (60 s in the air) is not logged
sleep(300); await fly(ta, 1); r = await call("GET", "/api/logbook", null, ta); t("short hop not logged", r.j.total === 1 && r.j.entries[0].tg === 0);

// touch-and-go: lands, airborne again within 60 s = same flight; final landing rate wins
sleep(300); await tick(ta, "ground", { rwy_apt: "SBBR", on_rwy: "11L" }); sleep(10);
let lon = -47.9;
for (let i = 0; i < 24; i++) { lon += 0.01; await tick(ta, "air", { longitude: lon, altitude_ft: 3000, ground_speed: 140 }); sleep(10); }
await tick(ta, "ground", { longitude: lon, landing_fpm: -350, rwy_apt: "SBBR", on_rwy: "11L" }); sleep(20);
for (let i = 0; i < 20; i++) { lon += 0.01; await tick(ta, "air", { longitude: lon, altitude_ft: 3000, ground_speed: 140 }); sleep(10); }
await tick(ta, "ground", { longitude: lon, landing_fpm: -120, rwy_apt: "SBBR", on_rwy: "11L" }); sleep(10);
r = await call("GET", "/api/logbook", null, ta);
t("touch-and-go is one flight", r.j.total === 2 && r.j.entries[0].tg === 1 && r.j.entries[0].fpm === -120 && r.j.entries[0].air_s > 400);

// landing rate that arrives a moment after the phase change
await tick(tb, "ground", { rwy_apt: "SBGL", on_rwy: "10" }); sleep(10);
lon = -43.2; for (let i = 0; i < 40; i++) { lon += 0.01; await tick(tb, "air", { longitude: lon, altitude_ft: 5000, ground_speed: 200 }); sleep(10); }
await tick(tb, "ground", { longitude: lon, rwy_apt: "SBGL" }); sleep(5);
await tick(tb, "ground", { longitude: lon, landing_fpm: -260, rwy_apt: "SBGL" }); sleep(5);
r = await call("GET", "/api/logbook", null, tb); t("late landing rate filled in", r.j.total === 1 && r.j.entries[0].fpm === -260);

// hard landing = crash entry
await tick(tc, "ground", { rwy_apt: "SBSP" }); sleep(10);
lon = -46.6; for (let i = 0; i < 24; i++) { lon += 0.01; await tick(tc, "air", { longitude: lon, altitude_ft: 2000, ground_speed: 150 }); sleep(10); }
await tick(tc, "ground", { longitude: lon, landing_fpm: -2200, rwy_apt: "SBSP" }); sleep(10);
r = await call("GET", "/api/logbook", null, tc); t("crash is logged as a crash", r.j.total === 1 && r.j.entries[0].crash === true && r.j.stats.crashes === 1 && r.j.stats.best_fpm === null);

// disconnect in the air: dropped; next flight is separate
{ const td = await reg("Dani");
  await tick(td, "ground", { rwy_apt: "SBBR" }); sleep(10);
  for (let i = 0; i < 30; i++) { await tick(td, "air", { longitude: -47.9 + i * 0.01, altitude_ft: 8000, ground_speed: 200 }); sleep(10); }
  sleep(1200);
  await fly(td, 5);
  r = await call("GET", "/api/logbook", null, td); t("flight lost in the air dropped, next one kept", r.j.total === 1 && r.j.entries[0].air_s < 400);
}

// anonymous keys have no logbook
await fly("anon-key", 5); r = await call("GET", "/api/logbook", null, "anon-key"); t("no account = no logbook", r.s === 200 && r.j.account === false && r.j.entries.length === 0);

// API: paging, get, delete
r = await call("GET", "/api/logbook?limit=1", null, ta); t("limit and more", r.j.entries.length === 1 && r.j.more === true && r.j.total === 2);
const oldest = (await call("GET", "/api/logbook?limit=1&before=" + r.j.entries[0].id, null, ta)).j;
t("before pages to the older flight", oldest.entries.length === 1 && oldest.entries[0].id < r.j.entries[0].id && oldest.more === false);
r = await call("GET", "/api/logbook/" + oldest.entries[0].id, null, ta); t("get one", r.s === 200 && r.j.entry.cs === "TEST1");
r = await call("GET", "/api/logbook/" + oldest.entries[0].id, null, tb); t("cannot read another account's flight", r.s === 404);
r = await call("DELETE", "/api/logbook/" + oldest.entries[0].id, null, tb); r = await call("GET", "/api/logbook", null, ta); t("other account cannot delete it", r.j.total === 2);
r = await call("DELETE", "/api/logbook/" + oldest.entries[0].id, null, ta); r = await call("GET", "/api/logbook", null, ta); t("delete one", r.j.total === 1);
r = await call("DELETE", "/api/logbook", null, ta); t("clear needs all=1", r.s === 400);

// survives a restart
hub = new Hub(ctx); await new Promise(x => setTimeout(x, 10));
r = await call("GET", "/api/logbook", null, ta); t("survives restart", r.j.total === 1);

// retention: only the newest 200 are kept
const pre = hub.lbPrefix(ta); for (let i = 0; i < 205; i++) store.set(pre + String(1000 + i).padStart(13, "0"), { id: 1000 + i, air_s: 600, nm: 50, cs: "X" });
sleep(120); hub.lbSave(pre, { id: 5000, air_s: 600, nm: 50, cs: "NEW", off: 5000, on: 5000 }); await new Promise(x => setTimeout(x, 20));
const left = [...store.keys()].filter(k => k.startsWith(pre)); t("trimmed to 200, newest kept", left.length === 200 && store.has(pre + "0000000005000") && !store.has(pre + "0000000001000"));

r = await call("DELETE", "/api/logbook?all=1", null, ta); r = await call("GET", "/api/logbook", null, ta); t("clear all", r.s === 200 && r.j.total === 0);
console.log(fails ? fails + " FAIL" : "0 FAIL"); process.exit(fails ? 1 : 0);
