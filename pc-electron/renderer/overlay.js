(function () {
  const root = document.getElementById("root");
  let voiceOn = true; try { voiceOn = localStorage.getItem("afc_voice") !== "0"; } catch (e) {}
  let ptt = null, lastVoice = null, actx = null, rxs = {}, hint = { text: "", until: 0 };
  let S = null, open = false, autoExp = false, lastPend = "", lastAlert = "", collapseT = null, atisOpen = false, atisWhich = "", atisT = null, holdT = null, held = false, tab = "radio", view = "mini", hideTabs = false, big = false;
  const UI = () => (S && (S.ui || S.lang)) || "en";
  const T = (en, pt) => (UI() === "pt" ? pt : (window.I18N && I18N[UI()] && I18N[UI()][en]) || en);
  function h(tag, a, ...kids) {
    const e = document.createElement(tag);
    for (const k in a || {}) { if (k === "class") e.className = a[k]; else if (k.startsWith("on")) e.addEventListener(k.slice(2), a[k]); else if (a[k] !== false && a[k] != null) e.setAttribute(k, a[k] === true ? "" : a[k]); }
    for (const c of kids.flat()) if (c != null) e.append(c.nodeType ? c : document.createTextNode(c));
    return e;
  }

  // ---- drag (header and bubble); a click without movement is a tap ----
  function dragable(el, onTap) {
    let sx, sy, moved, down = false;
    el.addEventListener("mousedown", e => { if (e.target.closest("button,input")) return; down = true; moved = false; sx = e.screenX; sy = e.screenY; window.ov.drag("start", sx, sy); });
    window.addEventListener("mousemove", e => { if (!down) return; if (Math.abs(e.screenX - sx) + Math.abs(e.screenY - sy) > 4) moved = true; if (moved) window.ov.drag("move", e.screenX, e.screenY); });
    window.addEventListener("mouseup", () => { if (!down) return; down = false; window.ov.drag("end"); if (!moved && onTap) onTap(); });
  }

  // ---- bubble ----
  const bubble = h("div", { class: "bubble" }, "ATC"); dragable(bubble, () => { open = true; autoExp = false; draw(); });

  // ---- panel parts ----
  const ct = h("span", { class: "ct" }), minB = h("button", { class: "hd2", onclick: () => { open = false; autoExp = false; draw(); } }, "–");
  const volB = h("button", { class: "hd2", onclick: () => { voiceOn = !voiceOn; try { localStorage.setItem("afc_voice", voiceOn ? "1" : "0"); } catch (e) {} if (!voiceOn) for (const k in rxs) delete rxs[k]; draw(); } }, "");
  const hideB = h("button", { class: "hd2", onclick: () => { hideTabs = !hideTabs; draw(); } }, "⌃");
  const bigB = h("button", { class: "hd2 bigb", onclick: () => { big = !big; draw(); } }, "\u2922");
  const hd = h("div", { class: "hd" }, h("b", {}, "ATC"), ct, volB, bigB, hideB, minB); dragable(hd, null);
  const ta = h("div", { class: "ta" });
  const msg = h("div", { class: "msg" }), more = h("div", { class: "more" });
  const bW = h("button", { class: "ok", onclick: () => S.pending && window.ov.reply(S.pending.id, "wilco") }, "Wilco");
  const bU = h("button", { class: "no", onclick: () => S.pending && window.ov.reply(S.pending.id, "unable") }, "");
  const ans = h("div", { class: "row" }, bW, bU);
  const reqs = {}; const grid = h("div", { class: "g2" });
  for (const [k, en, pt] of [["clearance", "Clearance", "Autorização"], ["pushback", "Pushback", "Pushback"], ["taxi", "Taxi", "Táxi"]]) {
    reqs[k] = h("button", { onclick: () => window.ov.request(k) }); reqs[k].dataset.en = en; reqs[k].dataset.pt = pt; grid.append(reqs[k]);
  }
  // one button for runway clearances: Take off on the ground, Landing in the air
  const bRwy = h("button", { onclick: () => window.ov.request(S.offers.includes("land") ? "land" : "takeoff") }); grid.append(bRwy);
  // climb / descent: altitude typed by the pilot (100 = FL100, 5000 = feet)
  const altIn = h("input", { class: "fr", placeholder: "ALT", autocomplete: "off", spellcheck: "false", maxlength: "5", onfocus: () => window.ov.typing(true), onblur: () => window.ov.typing(false),
    onkeydown: e => { if (e.key === "Enter") altIn.blur(); } });
  const altReq = type => { const a = altIn.value.trim(); if (!a) { altIn.focus(); return; } window.ov.request(type, a); };
  const bCl = h("button", { onclick: () => altReq("climb") }), bDe = h("button", { onclick: () => altReq("descent") });
  const altRow = h("div", { class: "row" }, altIn, bCl, bDe);
  const bE = h("button", { class: "no", onclick: () => window.ov.emergency() }), bA = h("button", { onclick: toggleAtis });
  const rowEA = h("div", { class: "row" }, bE, bA);
  const aHead = h("div", { class: "row" }), aTitle = h("div", { class: "fr tt" }), aSwap = h("button", { class: "fix", onclick: () => { atisWhich = atisWhich === "dep" ? "arr" : "dep"; fetchAtis(); } }, "⇄");
  aHead.append(aTitle, aSwap); const aBox = h("div", { class: "atis" });
  const atisWrap = h("div", {}, aHead, aBox);
  // push to talk: hold the button, release to end. Replay plays the last transmission (heard or sent) from memory, nothing is sent again.
  const bPtt = h("button", { class: "ptt" }, ""), bRep = h("button", { class: "fix2", disabled: true, onclick: () => replay() }, "↺");
  bPtt.addEventListener("mousedown", e => { e.preventDefault(); pttStart(); });
  window.addEventListener("mouseup", () => pttEnd());
  const pttRow = h("div", { class: "row" }, bPtt, bRep);
  // frequency row
  const fIn = h("input", { class: "fr", placeholder: "ALL", autocomplete: "off", spellcheck: "false", maxlength: "7", onfocus: () => window.ov.typing(true), onblur: () => { window.ov.typing(false); window.ov.freq("set", fIn.value); },
    onkeydown: e => { if (e.key === "Enter") { fIn.blur(); } } });
  function holdBtn(label, dir) {
    const b = h("button", { class: "fix" }, label);
    b.addEventListener("mousedown", () => { held = false; clearTimeout(holdT); const rep = () => { held = true; window.ov.freq("step", { dir, khz: 1000 }); holdT = setTimeout(rep, 220); }; holdT = setTimeout(rep, 450); });
    const end = () => { clearTimeout(holdT); };
    b.addEventListener("mouseup", () => { end(); if (!held) window.ov.freq("step", { dir, khz: 25 }); });
    b.addEventListener("mouseleave", end); return b;
  }
  const bAll = h("button", { class: "fix", onclick: () => window.ov.freq("set", "") }, "ALL");
  const fRow = h("div", { class: "row" }, bAll, holdBtn("‹", -1), fIn, holdBtn("›", 1));
  const quick = h("div", { class: "q" });
  // chat
  const cIn = h("input", { maxlength: "200", autocomplete: "off", spellcheck: "false", onfocus: () => window.ov.typing(true), onblur: () => window.ov.typing(false), onkeydown: e => { if (e.key === "Enter") sendChat(); } });
  const bS = h("button", { class: "fix", onclick: sendChat }, "➤"); const cRow = h("div", { class: "row" }, cIn, bS);
  const st = h("div", { class: "st" });
  const fsecEl = h("div", { class: "sec", id: "fsec" }), colL = h("div", {}), colR = h("div", {});
  let arranged = false;
  const radioPane = h("div", {}, ta, msg, more, ans, grid, altRow, rowEA, atisWrap, pttRow, fsecEl, fRow, quick, cRow);
  // Flight tab: telemetry + plan (Flight plan view) or the minimap (Minimap view)
  const tRadio = h("button", { onclick: () => { tab = "radio"; draw(); } }), tFlight = h("button", { onclick: () => { tab = "flight"; draw(); } });
  const tabsRow = h("div", { class: "tabs" }, tRadio, tFlight);
  const vPlan = h("button", { onclick: () => { view = "plan"; draw(); } }), vMini = h("button", { onclick: () => { view = "mini"; draw(); } });
  const segRow = h("div", { class: "tabs" }, vPlan, vMini);
  const tel = h("div", { class: "tel" }), plan = h("div", { class: "plan" }), hero = h("div", { class: "hero" }), wptB = h("button", { class: "wpt", onclick: () => { wptOpen = !wptOpen; draw(); } }); let wptOpen = false, progMax = 0; const mini = h("iframe", { class: "mini" }), link = h("div", { class: "st" });
  const flightPane = h("div", {}, segRow, hero, tel, mini, wptB, plan);
  let miniSrc = "";
  // compact: one column; enlarged: controls on the left, messages / ATIS on the right
  const arrange = () => {
    if (!big) radioPane.replaceChildren(ta, msg, more, ans, grid, altRow, rowEA, atisWrap, pttRow, fsecEl, fRow, quick, cRow);
    else { colL.replaceChildren(grid, altRow, rowEA, pttRow, fsecEl, fRow, quick, cRow); colR.replaceChildren(ta, msg, more, ans, atisWrap); radioPane.replaceChildren(colL, colR); }
    radioPane.classList.toggle("two", big); arranged = big;
  };
  const panel = h("div", { class: "panel" }, hd, tabsRow, radioPane, flightPane, st);
  const fsec = panel.querySelector("#fsec");
  const INSTR = /\d|cleared|taxi|hold|climb|descend|squawk|contact|proceed|turn|line up|pushback|autoriz|vire|suba|desça/i;

  function sendChat() { const v = cIn.value.trim(); if (!v) return; window.ov.chat(v); cIn.value = ""; cIn.blur(); }
  function curIcao() { return S && S[atisWhich] ? S[atisWhich] : ""; }
  function fetchAtis() { window.ov.atis(curIcao()); draw(); }
  function toggleAtis() {
    atisOpen = !atisOpen; clearInterval(atisT);
    if (atisOpen) { if (!atisWhich) atisWhich = S.air ? "arr" : "dep"; fetchAtis(); atisT = setInterval(fetchAtis, 60000); }
    draw();
  }


  // ---------- live voice ----------
  const say = (text, ms = 3000) => { hint = { text, until: Date.now() + ms }; draw(); setTimeout(draw, ms + 50); };
  function ac() { if (!actx) { try { actx = new AudioContext(); } catch (e) {} } if (actx && actx.state === "suspended") actx.resume(); return actx; }
  // radio sound: band-pass 420-2800 Hz, a little gain, short static burst at the end (same as the radar page)
  function chain(c) { const hp = c.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 420; const lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 2800; const g = c.createGain(); g.gain.value = 1.6; hp.connect(lp); lp.connect(g); g.connect(c.destination); return hp; }
  function squelch(c, when) { const n = Math.floor(c.sampleRate * .07), nb = c.createBuffer(1, n, c.sampleRate), d = nb.getChannelData(0); for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * .25 * (1 - i / n); const s = c.createBufferSource(); s.buffer = nb; const g = c.createGain(); g.gain.value = .5; s.connect(g); g.connect(c.destination); s.start(when); }
  function toBuf(c, pcm, sr) { const b = c.createBuffer(1, pcm.length, sr), d = b.getChannelData(0); for (let i = 0; i < pcm.length; i++) d[i] = pcm[i] / 32768; return b; }
  function join(chunks) { let t = 0; chunks.forEach(x => t += x.length); const all = new Int16Array(t); let o = 0; chunks.forEach(x => { all.set(x, o); o += x.length; }); return all; }
  function remember(chunks, sr) { if (!chunks.length) return; lastVoice = { chunks, sr }; bRep.disabled = false; }
  function replay() {
    if (!lastVoice || !voiceOn) return; const c = ac(); if (!c) return;
    const buf = toBuf(c, join(lastVoice.chunks), lastVoice.sr), src = c.createBufferSource(); src.buffer = buf; src.connect(chain(c));
    const t = c.currentTime + .05; src.start(t); squelch(c, t + buf.duration);
  }
  // incoming stream from the controller (or another pilot on the frequency): chunks are played as they arrive
  function rx(j) {
    if (!j || !j.id || !voiceOn || (j.event || "").indexOf("replay") === 0) return;
    const c = ac(); if (!c) return; let r = rxs[j.id];
    if (j.event === "start") {
      rxs[j.id] = { chunks: [], sr: Number(j.meta && j.meta.sampleRate) || 16000, next: c.currentTime + .08, c, out: chain(c) };
      const who = (j.meta && j.meta.callsign) || ""; say("◀ " + who + (j.meta && j.meta.freq ? "  " + j.meta.freq : ""), 4000);
      if (!open) { open = true; autoExp = true; clearTimeout(collapseT); draw(); }
      return;
    }
    if (!r) return;
    if (j.event === "chunk" && j.data) {
      let pcm; try { pcm = AFVoice.b64ToPcm(j.data); } catch (e) { return; }
      if (!pcm.length) return; r.chunks.push(pcm);
      const src = c.createBufferSource(); src.buffer = toBuf(c, pcm, r.sr); src.connect(r.out);
      const when = Math.max(c.currentTime + .02, r.next); src.start(when); r.next = when + src.buffer.duration; return;
    }
    if (j.event === "end") { squelch(c, Math.max(c.currentTime, r.next)); remember(r.chunks, r.sr); delete rxs[j.id]; if (autoExp && !(S && S.pending)) { clearTimeout(collapseT); collapseT = setTimeout(() => { collapseT = null; if (autoExp) { open = false; autoExp = false; draw(); } }, 6000); } }
  }
  const MAX_CHUNKS = 330;   // about 26 s, under the server limit of one transmission
  async function pttStart() {
    if (ptt || !S) return;
    if (!S.freq) { say(T("Tune a frequency to talk", "Sintonize uma frequência para falar"), 3500); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { say(T("No microphone available", "Microfone indisponível")); return; }
    const me = ptt = { id: "pc" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), chunks: [], n: 0, ended: false, st: null, proc: null, src: null, enc: null };
    draw();
    let media; try { media = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } }); }
    catch (e) { if (ptt === me) ptt = null; say(T("Microphone blocked: allow it in Windows privacy settings", "Microfone bloqueado: permita nas configurações de privacidade do Windows"), 5000); return; }
    if (ptt !== me || me.ended) { media.getTracks().forEach(t => t.stop()); if (ptt === me) ptt = null; draw(); return; }
    me.st = media; const c = ac(); me.src = c.createMediaStreamSource(media); me.proc = c.createScriptProcessor(2048, 1, 1); me.enc = null; me.sr = c.sampleRate;
    // pilot -> ATC goes as a clip (autoplays on /atc, shows in the strip); only the local replay keeps raw PCM
    try { me.rec = new MediaRecorder(media); me.parts = []; me.t0 = Date.now(); me.rec.ondataavailable = e => { if (e.data && e.data.size) me.parts.push(e.data); }; me.rec.start(); }
    catch (e) { cleanup(me); say(T("Recording not supported", "Gravação não suportada"), 4000); return; }
    if (me.ended) { cleanup(me); return; }
    me.proc.onaudioprocess = e => { if (me.ended) return; me.chunks.push(Int16Array.from(new Float32Array(e.inputBuffer.getChannelData(0)), v => Math.max(-32768, Math.min(32767, Math.round(v * 32767))))); me.n++; if (Date.now() - me.t0 >= 20000) pttEnd(); };
    me.src.connect(me.proc); me.proc.connect(c.destination); draw();
  }
  function cleanup(me) { try { me.proc && me.proc.disconnect(); me.src && me.src.disconnect(); } catch (e) {} if (me.st) me.st.getTracks().forEach(t => t.stop()); if (ptt === me) ptt = null; draw(); }
  function pttEnd() {
    const me = ptt; if (!me || me.ended) return; me.ended = true;
    const ms = Date.now() - (me.t0 || Date.now());
    const done = () => {
      cleanup(me);
      if (ms < 400 || !me.parts || !me.parts.length) { say(T("Too short", "Muito curto"), 2000); return; }
      const blob = new Blob(me.parts, { type: me.rec.mimeType || "audio/webm" });
      blob.arrayBuffer().then(buf => {
        let bin = ""; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
        return window.ov.clip({ audio: btoa(bin), mime: blob.type || "audio/webm", ms: Math.min(ms, 20000) });
      }).then(r => {
        const code = r && (r.code || r.status), body = String((r && r.body && (typeof r.body === "string" ? r.body : JSON.stringify(r.body))) || "");
        if (code === 200 || code === 201) say(T("Sent to ATC", "Enviado ao ATC"), 2500);
        else if (/frequency_required/.test(body)) say(T("Tune a frequency first", "Sintonize uma frequência primeiro"), 3500);
        else if (/no_listener/.test(body)) say(T("No controller can hear voice, use text", "Nenhum controlador ouve voz, use texto"), 4000);
        else if (/voice_off/.test(body)) say(T("Your voice is off", "Sua voz está desligada"), 3000);
        else say(T("Clip not sent", "Áudio não enviado"), 3000);
      }).catch(() => say(T("Clip not sent", "Áudio não enviado"), 3000));
    };
    if (me.chunks.length) remember(me.chunks, me.sr || 48000);
    if (me.rec && me.rec.state !== "inactive") { me.rec.onstop = done; try { me.rec.stop(); } catch (e) { done(); } } else done();
  }

  function draw() {
    if (!S) return;
    root.replaceChildren(open ? panel : bubble);
    const p = S.pending, hot = !!p || !!S.alert;
    bubble.className = "bubble" + (S.alert ? " red" : hot ? " hot" : "");
    ct.textContent = S.contact ? T("Controller: ", "Controlador: ") + S.contact : "";
    ta.style.display = S.alert ? "" : "none"; ta.textContent = S.alert;
    msg.style.display = p ? "" : "none"; ans.style.display = p ? "" : "none"; more.style.display = p && S.more ? "" : "none";
    if (p) { msg.textContent = p.text; msg.className = "msg" + (p.urgent ? " u" : ""); }
    more.textContent = S.more ? "+" + S.more + T(" more", " mais") : "";
    bU.textContent = T("Unable", "Impossível");
    // phase buttons: shown only when they fit (like Android); hidden grid when ATIS open
    for (const k in reqs) { const on = S.offers.includes(k); reqs[k].textContent = T(reqs[k].dataset.en, reqs[k].dataset.pt); reqs[k].disabled = !on; reqs[k].style.display = on ? "" : "none"; }
    const rwyOn = S.offers.includes("takeoff") || S.offers.includes("land");
    bRwy.textContent = S.offers.includes("land") ? T("Landing", "Pouso") : T("Take off", "Decolagem"); bRwy.disabled = !rwyOn; bRwy.style.display = rwyOn ? "" : "none";
    grid.style.display = !atisOpen && S.offers.length ? "" : "none";
    bCl.textContent = T("Climb", "Subir"); bDe.textContent = T("Descend", "Descer");
    altRow.style.display = !atisOpen && S.air ? "" : "none";
    bE.textContent = S.emergency ? T("Cancel Mayday", "Cancelar Mayday") : S.armed ? T("Confirm Mayday", "Confirmar Mayday") : T("Emergency ×2", "Emergência ×2");
    bA.textContent = atisOpen ? T("Back", "Voltar") : "ATIS" + (S.atis && S.atis.letter ? " " + S.atis.letter : "");
    atisWrap.style.display = atisOpen ? "" : "none";
    if (atisOpen) { aTitle.textContent = "ATIS " + (curIcao() || "-"); aBox.textContent = S.atis && S.atis.icao === curIcao() && S.atis.text ? S.atis.text : "…"; }
    const live = !!ptt && !!ptt.proc;
    bPtt.className = "ptt" + (live ? " live" : "") + (S.freq ? "" : " off");
    bPtt.textContent = live ? T("● LIVE · release to stop", "● AO VIVO · solte para parar") : (S.freq ? T("Hold to talk (PTT)", "Segure para falar (PTT)") : T("Tune a frequency to talk", "Sintonize para falar"));
    volB.textContent = voiceOn ? "🔊" : "🔇"; bRep.title = T("Replay last transmission", "Repetir última transmissão");
    fsec.textContent = "FREQ"; if (document.activeElement !== fIn) fIn.value = S.freq || "";
    fIn.placeholder = "ALL"; bAll.className = "fix" + (S.freq ? "" : " ok");
    quick.replaceChildren(...S.quick.map(q => h("button", { onclick: () => window.ov.freq("set", q.freq) }, q.pos + " " + q.freq)));
    // tabs
    tRadio.textContent = T("Radio", "Rádio"); tFlight.textContent = T("Flight", "Voo");
    tRadio.className = tab === "radio" ? "on" : ""; tFlight.className = tab === "flight" ? "on" : "";
    vPlan.textContent = T("Flight plan", "Plano de voo"); vMini.textContent = T("Minimap", "Minimapa");
    vPlan.className = view === "plan" ? "on" : ""; vMini.className = view === "mini" ? "on" : "";
    tabsRow.style.display = hideTabs ? "none" : ""; segRow.style.display = hideTabs || tab !== "flight" ? "none" : "";
    hideB.textContent = hideTabs ? "⌄" : "⌃"; bigB.textContent = big ? "\u2921" : "\u2922"; panel.classList.toggle("big", big); if (arranged !== big) arrange();
    radioPane.style.display = tab === "radio" ? "" : "none"; flightPane.style.display = tab === "flight" ? "" : "none";
    if (tab === "flight") {
      const t = S.tel, p = S.plan || {}, c = (k, v) => [h("div", {}, h("i", {}, k), h("b", {}, v))];
      tel.style.display = view === "plan" ? "" : "none"; hero.style.display = view === "plan" ? "" : "none"; wptB.style.display = view === "plan" ? "" : "none"; plan.style.display = view === "plan" && wptOpen ? "" : "none";
      const f = S.flt || {}, air = f.phase === "air", eta = f.eta >= 0 && air ? f.eta : -1, nm = air && f.arrNm >= 0 ? f.arrNm : -1;
      if (!air || nm < 0) progMax = 0; else if (nm > progMax) progMax = nm;
      const fr = progMax > 5 ? Math.max(0, Math.min(1, 1 - nm / progMax)) : 0;
      const z = new Date(Date.now() + eta * 60000), chips = [p.cruise ? "CRZ " + p.cruise : "", eta >= 0 ? "ETA " + String(z.getUTCHours()).padStart(2, "0") + ":" + String(z.getUTCMinutes()).padStart(2, "0") + "Z" : "", nm >= 0 ? Math.round(nm) + " nm" : ""].filter(Boolean).join("   ·   ");
      const pgI = h("i"), pgE = h("em", {}, "✈"), pgEl = h("div", { class: "pg" }, pgI, pgE); pgI.style.width = Math.round(fr * 100) + "%"; pgE.style.left = Math.round(fr * 100) + "%";
      hero.replaceChildren(h("div", { class: "hr" }, h("b", {}, p.dep || "----"), pgEl, h("b", {}, p.arr || "----")),
        h("div", { class: "hs" }, h("span", {}, p.deprwy ? "RWY " + p.deprwy : ""), h("span", { class: "mid" }, eta >= 0 ? (eta >= 60 ? Math.floor(eta / 60) + "h" + String(eta % 60).padStart(2, "0") : eta + " min") : (S.tel ? (air ? "--" : T("ON GROUND", "NO SOLO")) : "--")), h("span", {}, p.arrrwy ? "RWY " + p.arrrwy : "")), chips ? h("div", { class: "hc" }, chips) : "");
      wptB.textContent = "Waypoints " + (wptOpen ? "⌄" : "›");
      tel.replaceChildren(...(t ? [...c(T("ALTITUDE", "ALTITUDE"), Math.round(t.alt) + " ft"), ...c(T("HDG TRUE", "PROA VERD."), String(Math.round(t.hdg) % 360).padStart(3, "0") + "°"), ...c(T("GROUND SPEED", "VEL. SOLO"), Math.round(t.gs) + " kt"), ...c("V/S", Math.round(t.vs || 0) + " fpm"), h("div", { class: "pos" }, t.lat.toFixed(4) + "  " + t.lon.toFixed(4))] : [T("Waiting for the sim...", "Aguardando o simulador...")]));
      plan.textContent = p.route || T("No route text yet. Import from SimBrief on the Pilot screen.", "Sem rota ainda. Importe do SimBrief na tela do Piloto.");
      const want = view === "mini" ? (S.mapUrl || "") : "about:blank";
      mini.style.display = view === "mini" ? "" : "none";
      if (want && want !== miniSrc && (view === "mini" || miniSrc)) { miniSrc = want; mini.src = want; }
    } else if (miniSrc) { miniSrc = ""; mini.src = "about:blank"; }
    // Wilco -> Read back for instructions, Roger for information
    if (p) bW.textContent = INSTR.test(p.text) ? T("Read back", "Colacionar") : T("Roger", "Ciente");
    const hn = hint.text && Date.now() < hint.until ? hint.text : ""; st.textContent = hn || S.status; st.className = "st" + (hn || S.status ? " f" : "");
    cIn.placeholder = T("Message to ATC", "Mensagem ao ATC");
  }

  function onState(s) {
    S = s; if (!s) return;
    const pid = s.pending ? s.pending.id : "", al = s.alert || "";
    // a new ATC message or advisory opens the panel by itself, 6 s after the answer it folds again
    if ((pid && pid !== lastPend) || (al && al !== lastAlert)) { if (!open) { open = true; autoExp = true; } clearTimeout(collapseT); }
    if (autoExp && !pid && !al && lastPend && !collapseT) collapseT = setTimeout(() => { collapseT = null; if (autoExp) { open = false; autoExp = false; draw(); } }, 6000);
    lastPend = pid; lastAlert = al; draw();
  }

  new ResizeObserver(() => window.ov.size(Math.ceil(root.offsetWidth), Math.ceil(root.offsetHeight))).observe(root);
  window.ov.onVoice(rx); window.ov.onState(onState); window.ov.ready();
})();
