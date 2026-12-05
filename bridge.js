// Kobler Lesehjelp til Firebase i stedet for Claude.
// Appen spør etter claude.use("db") og claude.use("user"); her svarer vi med Firestore og familiens id.
// Enheten logger inn anonymt og kobles til familien med en engangskode fra foreldresiden.
(function () {
  const cfg = window.LESEHJELP_FIREBASE;
  const css = document.createElement("style");
  css.textContent = `
    #hNew,#libNew,#viewNew,#libEdit,#sampleBtn,.exportrow,.book.add,#profEdit{display:none!important}
    .slot:has(.book.add){display:none!important}
    #lhDiag{position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom));z-index:99;background:#3a1f1f;color:#f7c1c1;border-radius:12px;padding:10px 14px;font-size:14px;line-height:1.4}
    .hbtns{grid-template-columns:1fr!important}
    #pair{position:fixed;inset:0;z-index:100;background:#13171e;color:#eef1f6;display:flex;align-items:center;justify-content:center;padding:24px;font-family:inherit}
    #pair .box{max-width:340px;width:100%;text-align:center}
    #pair h1{font-size:26px;font-weight:600;margin:0 0 8px}
    #pair p{color:#a7b0c0;margin:0 0 20px;line-height:1.5}
    #pair input{width:100%;font-size:28px;letter-spacing:.25em;text-align:center;text-transform:uppercase;padding:12px;border-radius:14px;border:1px solid #333c4a;background:#1b212b;color:#eef1f6}
    #pair button{margin-top:14px;width:100%;min-height:52px;border-radius:26px;border:0;background:#8fa6ff;color:#0b1020;font-size:18px;font-weight:600}
    #pair .err{color:#f09595;min-height:1.5em;margin-top:10px}
  `;
  document.head.appendChild(css);

  let ready;
  const readyP = new Promise(r => { ready = r; });
  const FAM_KEY = "lesehjelp.family";

  function pairScreen(auth, fs) {
    const el = document.createElement("div");
    el.id = "pair";
    el.innerHTML = `<div class="box"><h1>Hei!</h1><p>Skriv inn koden du har fått fra mamma eller pappa.</p>
      <input id="pairCode" inputmode="text" autocomplete="off" autocapitalize="characters" maxlength="8" aria-label="Kode">
      <button id="pairGo" type="button">Koble til</button><div class="err" id="pairErr" aria-live="polite"></div></div>`;
    document.body.appendChild(el);
    const inp = el.querySelector("#pairCode"), err = el.querySelector("#pairErr"), go = el.querySelector("#pairGo");
    setTimeout(() => inp.focus(), 100);
    const run = async () => {
      const code = inp.value.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (code.length < 6) { err.textContent = "Koden har 6 tegn."; return; }
      go.disabled = true; err.textContent = "";
      try {
        const uid = auth.currentUser.uid;
        const p = await fs.doc("pair/" + code).get();
        if (!p.exists) throw new Error("Fant ikke koden. Sjekk at den er riktig.");
        const d = p.data();
        if (d.expires.toMillis() < Date.now()) throw new Error("Koden er gått ut. Be om en ny.");
        const name = (navigator.userAgent.match(/iPad|iPhone|Android/) || ["Enhet"])[0];
        await fs.doc("families/" + d.fid).update({
          ["devices." + uid]: { code, kids: d.kids, name: d.label || name, added: firebase.firestore.FieldValue.serverTimestamp() }
        });
        localStorage.setItem(FAM_KEY, JSON.stringify({ fid: d.fid, kids: d.kids }));
        el.remove();
        ready({ fid: d.fid, kids: d.kids });
        setTimeout(() => selfTest(fs, { fid: d.fid, kids: d.kids }), 1500);
      } catch (e) {
        err.textContent = e && e.message && !/permission/i.test(e.message) ? e.message : "Det gikk ikke. Be om en ny kode.";
        go.disabled = false;
      }
    };
    go.addEventListener("click", run);
    inp.addEventListener("keydown", e => { if (e.key === "Enter") run(); });
  }

  function diag(msg) {
    let el = document.getElementById("lhDiag");
    if (!el) { el = document.createElement("div"); el.id = "lhDiag"; el.setAttribute("role", "status"); document.body.appendChild(el); el.addEventListener("click", () => el.remove()); }
    el.textContent = msg;
  }
  window.__lhDiag = diag;
  window.LESEHJELP_VERSION = "2026-12-05f";
  // Vis skriptfeil på skjermen, så vi ser hva som stopper på eldre enheter
  window.addEventListener("error", e => {
    const where = e.filename ? e.filename.split("/").pop() + ":" + e.lineno + ":" + e.colno : "";
    const show = () => diag("Feil (" + window.LESEHJELP_VERSION + "): " + (e.message || "ukjent") + " " + where);
    if (document.body) show(); else document.addEventListener("DOMContentLoaded", show);
  });
  window.addEventListener("unhandledrejection", e => {
    const m = e.reason && (e.reason.code || e.reason.message) || String(e.reason);
    if (document.body) diag("Feil (" + window.LESEHJELP_VERSION + "): " + m);
  });
  const state = window.__lhState = { stage: "start" };
  if (/[?&]debug/.test(location.search)) setInterval(() => diag("Feilsøking " + window.LESEHJELP_VERSION + ": " + JSON.stringify(state) + " · " + navigator.userAgent), 1500);
  // Etter tilkobling: sjekk at enheten faktisk når tekstene, og vis en tydelig melding hvis ikke.
  async function selfTest(fs, fam) {
    try {
      const base = "data/users/" + fam.fid;
      const p = await fs.doc(base + "/profiles").get({ source: "server" });
      if (!p.exists) { diag("Fant ingen profiler. Last opp eksportfilen på foreldresiden."); return; }
      const list = (p.data().list || []).filter(x => (fam.kids || []).includes(x.id));
      if (!list.length) { diag("Denne enheten har ingen barn valgt. Lag en ny kode på foreldresiden."); return; }
      const t = await fs.doc(base + "/" + list[0].lib).collection("texts").get({ source: "server" });
      state.profiler = list.length; state.tekster = t.size;
      console.log("Lesehjelp: " + list.length + " profiler, " + t.size + " tekster");
    } catch (e) {
      diag("Fikk ikke kontakt med lagringen (" + ((e && e.code) || (e && e.message) || "ukjent feil") + "). Trykk for å lukke.");
    }
  }

  async function start() {
    if (!cfg || !window.firebase) { state.stage = "mangler firebase"; diag("Appen fikk ikke lastet lagringen. Sjekk nettet og åpne appen på nytt."); ready(null); return; }
    firebase.initializeApp(cfg);
    const auth = firebase.auth(), fs = firebase.firestore();
    try { fs.settings({ ignoreUndefinedProperties: true }); } catch (e) {}
    try { await fs.enablePersistence({ synchronizeTabs: true }); } catch (e) {}
    await new Promise(res => { const u = auth.onAuthStateChanged(() => { u(); res(); }); });
    state.stage = "auth";
    if (!auth.currentUser) await auth.signInAnonymously();
    const uid = auth.currentUser.uid; state.uid = uid.slice(0, 6); state.anon = auth.currentUser.isAnonymous;
    let fam = null; try { fam = JSON.parse(localStorage.getItem(FAM_KEY) || "null"); } catch (e) {}
    state.stage = "familie"; state.lagretFamilie = !!(fam && fam.fid);
    if (fam && fam.fid) {
      // Sjekk at enheten fortsatt er koblet til (foreldre kan fjerne den)
      try {
        const f = await fs.doc("families/" + fam.fid).get();
        const dev = f.exists && f.data().devices && f.data().devices[uid];
        state.medlem = !!dev;
        if (dev) { state.stage = "klar"; fam.kids = dev.kids || fam.kids; localStorage.setItem(FAM_KEY, JSON.stringify(fam)); ready(fam); setTimeout(() => selfTest(fs, fam), 1500); return; }
        localStorage.removeItem(FAM_KEY);
      } catch (e) {
        state.famErr = (e && e.code) || String(e);
        if (!navigator.onLine) { ready(fam); return; }
        localStorage.removeItem(FAM_KEY);
      }
    }
    if (document.body) pairScreen(auth, fs);
    else document.addEventListener("DOMContentLoaded", () => pairScreen(auth, fs));
  }

  // Firestore med samme form som Claude sin db. Profillisten filtreres til barna denne enheten har lov til,
  // og enheten skriver aldri over profillisten (den styres fra foreldresiden).
  function wrapDb(fs, fam) {
    const isProfiles = p => /^data\/users\/[^/]+\/profiles$/.test(p);
    const filterSnap = snap => ({
      exists: snap.exists, metadata: snap.metadata, id: snap.id,
      // Profillisten styres fra foreldresiden: gjør den alltid "nyere" enn det enheten har lokalt
      data: () => { const d = snap.data(); if (!d) return d; return { ...d, updated: (+d.updated || 0) + 1e12, list: (d.list || []).filter(p => (fam.kids || []).includes(p.id)) }; }
    });
    function docRef(path) {
      const r = fs.doc(path);
      if (!isProfiles(path)) return r;
      return {
        onSnapshot: (cb, err) => r.onSnapshot(s => cb(filterSnap(s)), err),
        get: () => r.get().then(filterSnap),
        set: () => Promise.resolve(), delete: () => Promise.resolve(),
        collection: n => r.collection(n)
      };
    }
    return { doc: docRef, collection: p => fs.collection(p) };
  }

  const api = {
    use(name) {
      if (name === "db") return readyP.then(f => f ? wrapDb(firebase.firestore(), f) : null);
      if (name === "user") return readyP.then(f => f ? { id: async () => f.fid } : null);
      return Promise.resolve(null);
    }
  };
  Object.defineProperty(window, "claude", { value: api });
  start().catch(e => { console.error(e); try { diag("Appen fikk ikke startet lagringen (" + ((e && e.code) || (e && e.message) || "ukjent feil") + ")."); } catch (x) {} ready(null); });
})();
