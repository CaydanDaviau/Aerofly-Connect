import { Hub, TEST } from "./src/index.js";
TEST.skipGrades = true;
const store = new Map();
const ctx = { storage: { get: async k => store.get(k), put: async (k, v) => store.set(k, v), delete: async k => store.delete(k), list: async ({ prefix }) => new Map([...store].filter(([k]) => k.startsWith(prefix))) }, blockConcurrencyWhile: async f => f(), acceptWebSocket() {}, setWebSocketAutoResponse() {}, getWebSockets: () => [] };
let hub = new Hub(ctx);
let fails = 0; const t = (n, c) => { console.log(n + ": " + (c ? "PASS" : "FAIL")); if (!c) fails++; };
const call = async (method, path, body, key = "k1", hdr = {}) => { const r = await hub.fetch(new Request("https://x" + path, { method, body: body && JSON.stringify(body), headers: { "X-API-Key": key, "X-Member": "0", ...hdr } })); let j = {}; try { j = await r.json(); } catch {} return { s: r.status, j }; };
const M = { "X-Mgr": "1" };
const reg = async (n) => (await call("POST", "/api/account/register", { name: n, password: "secret1" }, "dev-" + n)).j.token;
const ta = await reg("Ana"), tb = await reg("Bruno");
const start = new Date(Date.now() + 2 * 3600000).toISOString();

let r = await call("PUT", "/api/manager/events", { title: "X", start }, "k1"); t("create needs manager", r.s === 403);
r = await call("PUT", "/api/manager/events", { start }, "k1", M); t("title required", r.s === 400 && r.j.error === "title_required");
r = await call("PUT", "/api/manager/events", { title: "X", start: "nope" }, "k1", M); t("bad start", r.s === 400);
r = await call("PUT", "/api/manager/events", { title: "Brasilia Night", desc: "Fly in", start, duration_h: 3, apt: "sbbr", pilots: [{ callsign: "afs101", dep: "sbbr", arr: "sbgr" }, { callsign: "AFS102", dep: "SBBR", arr: "SBGR" }, { callsign: "" }], ctl: [{ apt: "sbbr", pos: "twr" }, { apt: "SBBR", pos: "XXX" }, { apt: "sbbr", pos: "app" }] }, "k1", M);
t("create", r.s === 200 && r.j.event.pilots.length === 2 && r.j.event.ctl.length === 2 && r.j.event.apt === "SBBR" && r.j.event.pilots[0].callsign === "AFS101" && r.j.event.state === "upcoming");
const id = r.j.id;
r = await call("GET", "/api/events", null, "k1"); t("public list", r.s === 200 && r.j.events.length === 1 && r.j.events[0].title === "Brasilia Night");
r = await call("POST", "/api/events/signup", { id, slot: "p0" }, "plainkey"); t("signup needs account", r.s === 401 && r.j.error === "account_required");
r = await call("POST", "/api/events/signup", { id, slot: "p0" }, ta); t("pilot signs up", r.s === 200 && r.j.event.pilots[0].mine && r.j.event.pilots[0].name === "Ana");
r = await call("POST", "/api/events/signup", { id, slot: "p0" }, tb); t("slot taken", r.s === 409 && r.j.error === "slot_taken");
r = await call("POST", "/api/events/signup", { id, slot: "p1" }, ta); t("one pilot slot per account", r.s === 409 && r.j.error === "already_signed");
r = await call("POST", "/api/events/signup", { id, slot: "c0" }, ta); t("same account can also take a controller slot", r.s === 200 && r.j.event.ctl[0].mine);
r = await call("POST", "/api/events/signup", { id, slot: "c9" }, tb); t("bad slot", r.s === 400);
r = await call("GET", "/api/events", null, tb); t("others see names, not mine", r.j.events[0].pilots[0].name === "Ana" && !r.j.events[0].pilots[0].mine);
r = await call("POST", "/api/events/leave", { id, slot: "p0" }, tb); t("cannot free someone else's slot", r.s === 403);
r = await call("POST", "/api/events/leave", { id, slot: "p0" }, ta); t("leave", r.s === 200 && !r.j.event.pilots[0].taken);
r = await call("POST", "/api/events/signup", { id, slot: "p0" }, tb); t("freed slot can be taken", r.s === 200);
r = await call("POST", "/api/manager/events/free", { id, slot: "p0" }, "k1", M); t("manager frees a slot", r.s === 200 && !r.j.event.pilots[0].taken);
r = await call("POST", "/api/manager/events/free", { id, slot: "p1", remove: true }, "k1", M); t("manager removes a slot", r.j.event.pilots.length === 1);
r = await call("PUT", "/api/manager/events", { id, title: "Brasilia Night 2", start, pilots: [{ callsign: "AFS103", dep: "SBBR", arr: "SBGR" }] }, "k1", M); t("edit keeps slots, adds new", r.j.event.title === "Brasilia Night 2" && r.j.event.pilots.length === 2);
// restart keeps events
hub = new Hub(ctx); await new Promise(x => setTimeout(x, 10));
r = await call("GET", "/api/events", null, "k1"); t("survives restart", r.j.events.length === 1 && r.j.events[0].ctl[0].taken === true);
// ended event cannot be joined; old ones disappear from the list
const past = new Date(Date.now() - 20 * 3600000).toISOString();
r = await call("PUT", "/api/manager/events", { title: "Old", start: past, duration_h: 1, pilots: [{ callsign: "OLD1" }] }, "k1", M); const oid = r.j.id;
r = await call("GET", "/api/events", null, "k1"); t("ended >12 h ago hidden", !r.j.events.some(e => e.id === oid));
const recent = new Date(Date.now() - 3.5 * 3600000).toISOString();
r = await call("PUT", "/api/manager/events", { title: "Recent", start: recent, duration_h: 1, pilots: [{ callsign: "REC1" }] }, "k1", M); const rid = r.j.id;
r = await call("POST", "/api/events/signup", { id: rid, slot: "p0" }, ta); t("ended event refuses sign-up", r.s === 409 && r.j.error === "event_over");
r = await call("GET", "/api/events", null, "k1"); t("recently ended shown as ended", r.j.events.find(e => e.id === rid).state === "ended");
r = await call("DELETE", "/api/manager/events?id=" + oid, null, "k1", M); t("delete", r.s === 200);
r = await call("DELETE", "/api/manager/events?id=" + oid, null, "k1"); t("delete needs manager", r.s === 403);
// recap: credited only to signed-up accounts while the event runs
const live = new Date(Date.now() - 600000).toISOString();
r = await call("PUT", "/api/manager/events", { title: "Live", start: live, duration_h: 2, pilots: [{ callsign: "LIV1" }], ctl: [{ apt: "SBBR", pos: "TWR" }] }, "k1", M); const lid = r.j.id;
await call("POST", "/api/events/signup", { id: lid, slot: "p0" }, tb); await call("POST", "/api/events/signup", { id: lid, slot: "c0" }, tb);
const nw = Date.now();
hub.evCredit(tb, "flight_s", 600, nw); hub.evCredit(tb, "flights", 1, nw); hub.evCredit(tb, "landings", 2, nw); hub.evCredit(tb, "atc_s", 300, nw);
hub.evCredit(ta, "flight_s", 999, nw);
hub.evCredit(tb, "flight_s", 999, nw + 5 * 3600000);
r = await call("GET", "/api/events", null, ta); const lv = r.j.events.find(e => e.id === lid);
t("recap credited to the signed-up account", lv.pilots[0].rec && lv.pilots[0].rec.flight_s === 600 && lv.pilots[0].rec.flights === 1 && lv.pilots[0].rec.landings === 2 && lv.ctl[0].rec.atc_s === 300);
t("not credited to others or after the event", !r.j.events.some(e => e.pilots.some(x => x.name === "Ana" && x.rec)) && lv.pilots[0].rec.flight_s === 600);
// replay: track points recorded every 10 s for signed-up pilots while the event runs
{ const kk = tb; hub.etrk.clear();
  for (let i = 0; i < 4; i++) await hub.evTrack(kk, { latitude: -15.8 + i * 0.01, longitude: -47.9, altitude_ft: 3000, heading_true: 90, ground_speed: 200 }, "LIV1", Date.now() + i * 11000);
  await hub.evTrack(ta, { latitude: 1, longitude: 1 }, "ANA1", Date.now());
  r = await call("GET", "/api/events/replay?id=" + lid, null, "k1");
  t("replay has the pilot's track", r.s === 200 && r.j.tracks.length === 1 && r.j.tracks[0].pts.length === 4 && r.j.tracks[0].callsign === "LIV1");
  t("replay not for unsigned accounts", !r.j.tracks.some(x => x.callsign === "ANA1"));
  r = await call("GET", "/api/events", null, "k1"); t("event lists replay flag", r.j.events.find(e => e.id === lid).replay === true);
  r = await call("GET", "/api/events/replay?id=" + id, null, "k1"); t("no replay when nothing recorded", r.s === 404);
}
{
  // slot flight plan, notify, gold event airport
  hub.apts.set("SBSP", { at: Date.now(), a: { lat: -23.63, lon: -46.65, elev: 2600 } });
  hub.apts.set("SBGL", { at: Date.now(), a: { lat: -22.81, lon: -43.25, elev: 20 } });
  const st = new Date(Date.now() + 30 * 60000).toISOString();
  r = await call("PUT", "/api/manager/events", { title: "Gold", start: st, duration_h: 2, apt: "SBGL", pilots: [{ callsign: "GLD1", dep: "SBGL", arr: "SBSP", model: "b738", dep_rwy: "10", arr_rwy: "17R", cruise: "FL330", route: "UL1 ABC", wps: [{ lat: -23, lon: -44 }] }], ctl: [{ apt: "SBGL", pos: "TWR" }] }, "k1", M);
  const gid = r.j.id, sl0 = r.j.event.pilots[0];
  t("slot keeps its plan", r.s === 200 && sl0.model === "B738" && sl0.dep_rwy === "10" && sl0.arr_rwy === "17R" && sl0.cruise === "FL330" && sl0.has_plan === true);
  await call("POST", "/api/events/signup", { id: gid, slot: "c0" }, tb);
  await new Promise(x => setTimeout(x, 5));
  await call("POST", "/api/events/signup", { id: gid, slot: "p0" }, ta);
  r = await call("POST", "/api/flightplan", { callsign: "OWN1", departure_airport: "SBBR", arrival_airport: "SBGR" }, ta);
  const pk = Object.keys({ x: 1 }) && ta; const cl = hub.clients.get(ta);
  t("signed pilot's own plan is replaced by the slot's", r.j.event_plan === true && cl.plan.callsign === "GLD1" && cl.plan.departure_airport === "SBGL" && cl.plan.arrival_airport === "SBSP" && cl.plan.departure_runway === "10" && cl.plan.arrival_runway === "17R");
  t("slot route is installed", cl.route && cl.route.ev && cl.route.points.length === 3);
  r = await call("POST", "/api/events/notify", { id: gid, on: true }, ta); t("notify on", r.s === 200 && r.j.event.notify === true);
  r = await call("POST", "/api/events/notify", { id: gid, on: true }, "plainkey"); t("notify needs account", r.s === 401);
  r = await call("GET", "/api/health", null, "k1"); t("health reports an event", r.j.ev === "upcoming" || r.j.ev === "live");
  hub.evAptT = 0; await hub.evAirports(Date.now()); t("no airport before the start", !hub.towers.get("SBGL"));
  const e = hub.events.get(gid); e.start = Date.now() - 1000; hub.evAptT = 0; await hub.evAirports(Date.now());
  const tw = hub.towers.get("SBGL");
  t("airport opens at the start, gold", tw && tw.pos === "APT" && tw.ev === gid);
  t("owned by the first to sign up (Bruno took the TWR slot first)", tw && tw.evOwner === hub.pkey(tb).slice(2));
  r = await call("GET", "/api/health", null, "k1"); t("health says live", r.j.ev === "live");
  const ownerReq = new Request("https://x/api/x", { headers: { "X-API-Key": ta } });
  t("event owner controls the airport", hub.ownsApt(tw, "", new Request("https://x/api/x", { headers: { "X-API-Key": tb } })) === true);
  t("others do not", hub.ownsApt(tw, "", ownerReq) === false);
  e.end = Date.now() - 1; hub.evAptT = 0; await hub.evAirports(Date.now()); t("airport closes when the event ends", !hub.towers.get("SBGL"));
}
console.log(fails ? "FAILS: " + fails : "all pass"); process.exit(fails ? 1 : 0);
