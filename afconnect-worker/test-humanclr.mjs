// Human controller: pushback direction, runway crossing, chosen runway, IFR clearance, climb via SID / descend via STAR
import worker, { Hub, TEST } from "./src/index.js";
TEST.skipGrades = true; TEST.warnLimit = 0;
let fail = 0; const T = (n, c) => { console.log((c ? "PASS " : "FAIL ") + n); if (!c) fail++; };
const store = new Map();
const ctx = { storage: { get: async k => store.get(k), put: async (k, v) => store.set(k, v), delete: async k => store.delete(k), list: async ({ prefix }) => new Map([...store].filter(([k]) => k.startsWith(prefix))) }, blockConcurrencyWhile: async f => f() };
const hub = new Hub(ctx);
const env = { HUB: { idFromName: () => 1, get: () => ({ fetch: (r, init) => hub.fetch(init && init.headers ? new Request(r, { headers: init.headers }) : r) }) } };
const call = async (method, path, body, key) => { const r = await worker.fetch(new Request("https://x" + path, { method, body: body && JSON.stringify(body), headers: { "X-API-Key": key } }), env); return JSON.parse((await r.text()) || "{}"); };
hub.towers.clear();
await call("PUT", "/api/atc/tower", { name: "SBBR_GND", latitude: -15.87, longitude: -47.92, holder: "hc1", freq: "121.900" }, "pchc1");
await call("PUT", "/api/flightplan", { callsign: "HCL1", departure_airport: "SBBR", departure_runway: "11R", arrival_airport: "SBGR", arrival_runway: "09L", cruise_altitude: 35000, flightplan_route: "AMVU5A NUXEL UZ23 DOTK1A" }, "hcl");
await call("PUT", "/api/flightplan", { callsign: "HCL2", departure_airport: "SBBR", departure_runway: "29L" }, "hcl2");
const pos = (k, o) => call("PUT", "/api/position", { latitude: -15.871, longitude: -47.919, altitude_ft: 3500, ground_speed: 0, freq: "121.900", phase: "ground", ...o }, k);
await pos("hcl"); await pos("hcl2", { latitude: -15.8712 });
const id = hub.clients.get("hcl").pos.icao_address, id2 = hub.clients.get("hcl2").pos.icao_address;
const clr = (b, who = id) => call("PUT", "/api/atc/clearance", { icao_address: who, holder: "hc1", freq: "121.900", msg: true, ...b }, "x");
const keep = {}; const P2 = (k, o = {}) => { keep[k] = { ...(keep[k] || {}), ...o }; return pos(k, keep[k]); };
const pend = async (k = "hcl") => (await pos(k)).messages.map(m => m.text);
const next = async (k = "hcl") => { const a = await P2(k), b = await P2(k); return [...a.messages, ...b.messages].map(m => m.text); };

// pushback: chosen direction + expected runway, or the runway direction by default
let r = await clr({ type: "pushback", face: "4", runway: "11R" }); T("pushback ok", r.success === true);
let t = await next(); T("pushback facing east, expect runway", t.includes("Startup and pushback approved, facing south, expect runway 11R"));
await clr({ type: "pushback" }); t = await next(); T("pushback default = runway direction", t.includes("Startup and pushback approved, facing east, expect runway 11R"));
T("pushback marks pushed", !!hub.clients.get("hcl").st.pushed);

// preferred runway unless the controller chooses one
await clr({ type: "takeoff" }); t = await next(); T("takeoff: pilot's runway", t.some(x => /^Runway 11R, cleared for takeoff/.test(x)));
await clr({ type: "takeoff", runway: "11L" }); t = await next(); T("takeoff: controller's runway", t.some(x => /^Runway 11L, cleared for takeoff/.test(x)));
await P2("hcl", { phase: "air", altitude_ft: 6000, ground_speed: 200, vertical_speed_ft_min: 1500 });
await clr({ type: "land", runway: "09R" }); t = await next(); T("land: controller's runway", t.some(x => /^Runway 09R, cleared to land/.test(x)));
T("land: runway remembered", hub.clients.get("hcl").st.landRwy === "09R");

// SID / STAR
await P2("hcl", { phase: "air", altitude_ft: 30000, ground_speed: 300, vertical_speed_ft_min: 0 });
await clr({ type: "alt", altitude: "350", via: "sid" }); t = await next(); T("climb via SID text", t.includes("Climb via SID AMVU5A to FL350"));
await clr({ type: "alt", altitude: "100", via: "star" }); t = await next(); T("descend via STAR text", t.some(x => /^Descend via STAR DOTK1A to FL100/.test(x)));
T("traffic list carries sid/star", await (async () => { const a = JSON.parse(JSON.stringify(await call("GET", "/api/traffic?lat=-15.87&lon=-47.92&radius_miles=100", null, "zzz"))).aircraft.find(x => x.callsign === "HCL1"); return a && a.sid === "AMVU5A" && a.star === "DOTK1A"; })());
await clr({ type: "alt", altitude: "100", via: "sid" }); t = await next(); T("via SID but descending: plain text", t.some(x => /^Descend/.test(x)));

// IFR clearance (squawk assigned, SID)
await P2("hcl", { phase: "ground", altitude_ft: 3500, ground_speed: 0 });
r = await clr({ type: "clearance" }); T("clearance ok", r.success === true);
t = await next(); const cl = t.find(x => /^Startup approved, cleared to SBGR/.test(x));
T("IFR clearance text with SID, runway, squawk", !!cl && /via AMVU5A departure/.test(cl) && /departure runway 11R/.test(cl) && /squawk \d{4}/.test(cl));
T("squawk stored", !!hub.clients.get("hcl").assigned);
const sq1 = hub.clients.get("hcl").assigned.squawk; await clr({ type: "clearance" }); T("same squawk on repeat", hub.clients.get("hcl").assigned.squawk === sq1);

// runway crossing: lock, busy warning
hub.clients.get("hcl").st.landedAt = 0;
await P2("hcl2", { phase: "ground" });
r = await clr({ type: "cross", runway: "11R" }); t = await next(); T("cross text", t.includes("Cross runway 11R"));
T("cross chip", r.clr.cross === true);
await P2("hcl2", { phase: "runway", rwy_on: "11R/29L", rwy_apt: "SBBR", on_rwy: "29L", ground_speed: 5 });
r = await clr({ type: "cross", runway: "11R" }); T("cross: busy runway reported", r.busy === "HCL2");
r = await clr({ type: "cross", on: false }); T("cross revoked", r.clr.cross === false);
console.log(fail ? fail + " FAIL" : "all pass"); process.exit(fail ? 1 : 0);
