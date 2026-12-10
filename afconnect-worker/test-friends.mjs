import { Hub, TEST } from "./src/index.js";
TEST.skipGrades = true;
let clock = 1_800_000_000_000; Date.now = () => clock;
const store = new Map();
const ctx = { storage: { get: async k => store.get(k), put: async (k, v) => { store.set(k, v); }, delete: async k => { for (const x of [].concat(k)) store.delete(x); return true; }, list: async ({ prefix }) => new Map([...store].filter(([k]) => k.startsWith(prefix)).sort((a, b) => a[0] < b[0] ? -1 : 1)) }, blockConcurrencyWhile: async f => f(), acceptWebSocket() {}, setWebSocketAutoResponse() {}, getWebSockets: () => [] };
let hub = new Hub(ctx);
let fails = 0; const t = (n, c) => { console.log(n + ": " + (c ? "PASS" : "FAIL")); if (!c) fails++; };
const call = async (method, path, body, key = "k1") => { const r = await hub.fetch(new Request("https://x" + path, { method, body: body && JSON.stringify(body), headers: { "X-API-Key": key, "Content-Type": "application/json" } })); return { s: r.status, j: await r.json().catch(() => ({})) }; };
const reg = async n => (await call("POST", "/api/account/register", { name: n, password: "secret1" }, "dev-" + n)).j.token;
const pos = (key, o = {}) => call("POST", "/api/position", { latitude: -15.87, longitude: -47.92, altitude_ft: 9000, ground_speed: 250, heading_true: 90, phase: "air", airplane_model: "A320", callsign: "AFS1", ...o }, key);
const ta = await reg("Ana"), tb = await reg("Bruno"), tc = await reg("Caio"), td = await reg("Dani");

let r = await call("GET", "/api/friends", null, "anon-key"); t("friends need an account", r.s === 401 && r.j.error === "account_required");
r = await call("POST", "/api/friends/request", { name: "Bruno" }, ta); t("request sent", r.s === 200 && r.j.view.outgoing[0] === "Bruno" && r.j.view.friends.length === 0);
r = await call("GET", "/api/friends", null, tb); t("receiver sees it, with the display name", r.j.incoming[0] === "Ana" && r.j.friends.length === 0);
r = await call("POST", "/api/friends/request", { name: "Bruno" }, ta); t("repeating a request is harmless", r.s === 200 && r.j.view.outgoing.length === 1);
r = await call("POST", "/api/friends/request", { name: "Nobody" }, ta); t("unknown account", r.s === 404 && r.j.error === "not_found");
r = await call("POST", "/api/friends/request", { name: "ana" }, ta); t("cannot add yourself", r.s === 400 && r.j.error === "self");
r = await call("POST", "/api/friends/request", { name: "x!" }, ta); t("bad name", r.s === 400);
r = await call("POST", "/api/friends/accept", { name: "Caio" }, tb); t("accept needs a request", r.s === 404 && r.j.error === "no_request");
r = await call("POST", "/api/friends/accept", { name: "ana" }, tb); t("accept (case-insensitive)", r.s === 200 && r.j.view.friends[0].name === "Ana" && r.j.view.incoming.length === 0);
r = await call("GET", "/api/friends", null, ta); t("both sides are friends, request gone", r.j.friends[0].name === "Bruno" && r.j.outgoing.length === 0);
r = await call("POST", "/api/friends/request", { name: "Bruno" }, ta); t("already friends", r.s === 409 && r.j.error === "already_friends");

// mutual requests become a friendship
await call("POST", "/api/friends/request", { name: "Caio" }, ta);
r = await call("POST", "/api/friends/request", { name: "Ana" }, tc); t("mutual request = friends at once", r.s === 200 && r.j.accepted === true && r.j.view.friends[0].name === "Ana");

// decline / cancel
await call("POST", "/api/friends/request", { name: "Dani" }, ta);
r = await call("POST", "/api/friends/decline", { name: "Ana" }, td); t("decline", r.j.view.incoming.length === 0 && (await call("GET", "/api/friends", null, ta)).j.outgoing.length === 0);
await call("POST", "/api/friends/request", { name: "Dani" }, ta);
r = await call("POST", "/api/friends/cancel", { name: "Dani" }, ta); t("cancel", r.j.view.outgoing.length === 0 && (await call("GET", "/api/friends", null, td)).j.incoming.length === 0);

// online status and what friends see
r = await call("GET", "/api/friends", null, ta); t("offline friends listed offline", r.j.friends.length === 2 && r.j.friends.every(f => !f.online));
await pos(tb, { callsign: "BRU22" }); clock += 5000;
r = await call("GET", "/api/friends", null, ta); const fb = r.j.friends.find(f => f.name === "Bruno");
t("online friend shows callsign, model, phase, altitude", r.j.friends[0].name === "Bruno" && fb.online && fb.callsign === "BRU22" && fb.model === "A320" && fb.phase === "air" && fb.alt === 9000);
r = await call("PUT", "/api/friends/settings", { hide: true }, tb); t("hide setting saved", r.j.hide === true);
r = await call("GET", "/api/friends", null, ta); t("hidden friend appears offline, no details", !r.j.friends.find(f => f.name === "Bruno").online && !r.j.friends.find(f => f.name === "Bruno").callsign);
await call("PUT", "/api/friends/settings", { hide: false }, tb);

// friend flag on the traffic list (map)
await pos(ta, { callsign: "ANA1", longitude: -47.9 }); await pos(td, { callsign: "DAN1", longitude: -47.8 });
r = await call("GET", "/api/traffic?lat=-15.87&lon=-47.92&radius=200", null, ta);
const tr = (r.j.aircraft || r.j.traffic || []); const by = cs => tr.find(x => x.callsign === cs);
t("friend flagged in traffic", by("BRU22") && by("BRU22").friend === true);
t("non-friend not flagged", by("DAN1") && !by("DAN1").friend);
r = await call("GET", "/api/traffic?lat=-15.87&lon=-47.92&radius=200", null, td); t("flag is per viewer", (r.j.aircraft || []).find(x => x.callsign === "BRU22") && !(r.j.aircraft || []).find(x => x.callsign === "BRU22").friend);
r = await call("GET", "/api/traffic?lat=-15.87&lon=-47.92&radius=200", null, "anon-key"); t("anonymous viewer gets no flags", (r.j.aircraft || []).length > 0 && !(r.j.aircraft || []).some(x => x.friend));

// block
r = await call("POST", "/api/friends/block", { name: "Bruno" }, ta); t("block removes the friendship", r.s === 200 && r.j.view.blocked[0] === "Bruno" && !r.j.view.friends.some(f => f.name === "Bruno") && !(await call("GET", "/api/friends", null, tb)).j.friends.some(f => f.name === "Ana"));
r = await call("POST", "/api/friends/request", { name: "Ana" }, tb); t("blocked user's request looks normal", r.s === 200);
t("...but nothing is delivered", (await call("GET", "/api/friends", null, ta)).j.incoming.length === 0);
r = await call("POST", "/api/friends/request", { name: "Bruno" }, ta); t("cannot request someone you blocked", r.s === 409 && r.j.error === "you_blocked");
r = await call("POST", "/api/friends/unblock", { name: "Bruno" }, ta); t("unblock", r.s === 200 && r.j.view.blocked.length === 0);
r = await call("POST", "/api/friends/remove", { name: "Caio" }, ta); t("remove", r.s === 200 && !r.j.view.friends.some(f => f.name === "Caio") && (await call("GET", "/api/friends", null, tc)).j.friends.length === 0);

// limits and rate limit
{ const rr = hub.frGet("ana"); rr.out = Array.from({ length: 30 }, (_, i) => "u" + i);
  r = await call("POST", "/api/friends/request", { name: "Dani" }, ta); t("pending request limit", r.s === 409 && r.j.error === "too_many_pending"); rr.out = []; }
{ const rr = hub.frGet("ana"); rr.f = Array.from({ length: 100 }, (_, i) => "f" + i);
  await call("POST", "/api/friends/request", { name: "Ana" }, td); r = await call("POST", "/api/friends/accept", { name: "Dani" }, ta); t("friend limit", r.s === 409 && r.j.error === "friend_limit"); rr.f = []; }
{ hub.frRate.clear(); let last; for (let i = 0; i < 22; i++) last = await call("POST", "/api/friends/request", { name: "Caio" }, ta); t("request rate limit", last.s === 429 || last.s === 409); }

// persistence
await call("POST", "/api/friends/request", { name: "Bruno" }, td); await call("POST", "/api/friends/accept", { name: "Dani" }, tb);
hub = new Hub(ctx); await new Promise(x => setTimeout(x, 10));
r = await call("GET", "/api/friends", null, tb); t("survives restart", r.j.friends.some(f => f.name === "Dani"));
console.log(fails ? fails + " FAIL" : "0 FAIL"); process.exit(fails ? 1 : 0);
