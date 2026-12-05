// Kobler Lesehjelp til Supabase i stedet for Claude.
// Appen spør etter claude.use("db") og claude.use("user"); her svarer vi med Supabase-tabellen «docs» og familiens id.
// Enheten logger inn anonymt og kobles til familien med en engangskode fra foreldresiden.
(function () {
  const cfg = window.LESEHJELP_SUPABASE;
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

  window.LESEHJELP_VERSION = "sb-2026-12-05a";
  function diag(msg) {
    const show = () => {
      let el = document.getElementById("lhDiag");
      if (!el) { el = document.createElement("div"); el.id = "lhDiag"; el.setAttribute("role", "status"); document.body.appendChild(el); el.addEventListener("click", () => el.remove()); }
      el.textContent = msg;
    };
    if (document.body) show(); else document.addEventListener("DOMContentLoaded", show);
  }
  window.__lhDiag = diag;
  window.addEventListener("error", e => {
    const where = e.filename ? e.filename.split("/").pop() + ":" + e.lineno + ":" + e.colno : "";
    diag("Feil (" + window.LESEHJELP_VERSION + "): " + (e.message || "ukjent") + " " + where);
  });
  const state = window.__lhState = { stage: "start" };
  if (/[?&]debug/.test(location.search)) setInterval(() => diag("Feilsøking " + window.LESEHJELP_VERSION + ": " + JSON.stringify(state) + " · " + navigator.userAgent), 1500);

  let ready;
  const readyP = new Promise(r => { ready = r; });
  const FAM_KEY = "lesehjelp.sbfamily";
  let sb = null;

  function pairScreen() {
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
        const name = (navigator.userAgent.match(/iPad|iPhone|Android/) || ["Enhet"])[0];
        const { data, error } = await sb.rpc("redeem_pair", { p_code: code, p_name: name });
        if (error) throw new Error(/invalid_code/.test(error.message) ? "Fant ikke koden, eller den er gått ut. Be om en ny." : "Det gikk ikke. Be om en ny kode.");
        const fam = { fid: data.fam, kids: data.kids };
        localStorage.setItem(FAM_KEY, JSON.stringify(fam));
        el.remove();
        start2(fam);
      } catch (e) {
        err.textContent = (e && e.message) || "Det gikk ikke. Be om en ny kode.";
        go.disabled = false;
      }
    };
    go.addEventListener("click", run);
    inp.addEventListener("keydown", e => { if (e.key === "Enter") run(); });
  }

  // ---- Dokumentlager med samme form som Claude sin db ----
  const cache = new Map();       // path -> data
  const docL = new Map();        // path -> Set(cb)
  const collL = new Map();       // collection path -> Set(cb)
  let loaded = false;
  const snapDoc = (path, fam) => {
    let d = cache.get(path);
    if (d && /\/?profiles$/.test(path)) d = { ...d, updated: (+d.updated || 0) + 1e12, list: (d.list || []).filter(p => (fam.kids || []).includes(p.id)) };
    return { exists: d !== undefined, id: path.split("/").pop(), data: () => d === undefined ? undefined : JSON.parse(JSON.stringify(d)), metadata: { fromCache: !loaded } };
  };
  const snapColl = (cpath) => {
    const pre = cpath + "/", docs = [];
    for (const [k, v] of cache) if (k.startsWith(pre) && !k.slice(pre.length).includes("/")) docs.push({ id: k.slice(pre.length), data: () => JSON.parse(JSON.stringify(v)) });
    return { docs, size: docs.length, metadata: { fromCache: !loaded } };
  };
  function notify(path, fam) {
    (docL.get(path) || []).forEach(cb => { try { cb(snapDoc(path, fam)); } catch (e) {} });
    const i = path.lastIndexOf("/");
    if (i > 0) { const c = path.slice(0, i); (collL.get(c) || []).forEach(cb => { try { cb(snapColl(c)); } catch (e) {} }); }
  }

  function makeDb(fam) {
    const strip = p => p.replace(/^data\/users\/[^/]+\//, "");
    const isProfiles = p => p === "profiles";
    async function put(path, data) {
      cache.set(path, data); notify(path, fam);
      const { error } = await sb.from("docs").upsert({ fam: fam.fid, path, data, updated_at: new Date().toISOString() });
      if (error) { state.writeErr = error.message; throw error; }
    }
    function doc(full) {
      const path = strip(full);
      return {
        onSnapshot(cb, err) {
          if (!docL.has(path)) docL.set(path, new Set());
          docL.get(path).add(cb);
          setTimeout(() => cb(snapDoc(path, fam)), 0);
          return () => docL.get(path).delete(cb);
        },
        get: async () => snapDoc(path, fam),
        // Enheten skriver aldri over profillisten (den kommer fra Claude)
        set: data => isProfiles(path) ? Promise.resolve() : put(path, JSON.parse(JSON.stringify(data))),
        delete: async () => { if (isProfiles(path)) return; cache.delete(path); notify(path, fam); await sb.from("docs").delete().eq("fam", fam.fid).eq("path", path); },
        collection: name => coll(path + "/" + name)
      };
    }
    function coll(cpath) {
      return {
        onSnapshot(cb) {
          if (!collL.has(cpath)) collL.set(cpath, new Set());
          collL.get(cpath).add(cb);
          setTimeout(() => cb(snapColl(cpath)), 0);
          return () => collL.get(cpath).delete(cb);
        },
        get: async () => snapColl(cpath),
        doc: id => doc(cpath + "/" + id)
      };
    }
    return { doc, collection: p => coll(strip(p)) };
  }

  async function loadAll(fam) {
    const { data, error } = await sb.from("docs").select("path,data").eq("fam", fam.fid);
    if (error) throw error;
    cache.clear();
    for (const r of data) cache.set(r.path, r.data);
    loaded = true;
    state.docs = data.length;
    for (const p of docL.keys()) notify(p, fam);
    for (const c of collL.keys()) (collL.get(c) || []).forEach(cb => { try { cb(snapColl(c)); } catch (e) {} });
  }

  function live(fam) {
    sb.channel("docs-" + fam.fid)
      .on("postgres_changes", { event: "*", schema: "public", table: "docs", filter: "fam=eq." + fam.fid }, payload => {
        const row = payload.new && payload.new.path ? payload.new : payload.old;
        if (!row || !row.path) return;
        if (payload.eventType === "DELETE") cache.delete(row.path); else cache.set(row.path, payload.new.data);
        notify(row.path, fam);
      })
      .subscribe(st => { state.realtime = st; });
    // Når appen kommer tilbake fra bakgrunnen: hent alt på nytt (realtime kan ha sovet)
    document.addEventListener("visibilitychange", () => { if (!document.hidden) loadAll(fam).catch(() => {}); });
  }

  async function start2(fam) {
    state.stage = "laster";
    try { await loadAll(fam); state.stage = "klar"; }
    catch (e) { diag("Fikk ikke hentet tekstene (" + ((e && (e.code || e.message)) || "ukjent") + "). Trykk for å lukke."); }
    ready(fam);
    live(fam);
  }

  async function start() {
    if (!cfg || !window.supabase) { state.stage = "mangler supabase"; diag("Appen fikk ikke lastet lagringen. Sjekk nettet og åpne appen på nytt."); ready(null); return; }
    sb = window.supabase.createClient(cfg.url, cfg.key, { auth: { persistSession: true, autoRefreshToken: true, storageKey: "lesehjelp-device" } });
    state.stage = "auth";
    let { data: { session } } = await sb.auth.getSession();
    if (!session) { const r = await sb.auth.signInAnonymously(); if (r.error) throw r.error; session = r.data.session; }
    const uid = session.user.id; state.uid = uid.slice(0, 6);
    let fam = null; try { fam = JSON.parse(localStorage.getItem(FAM_KEY) || "null"); } catch (e) {}
    // Sjekk at enheten fortsatt er koblet til (foreldre kan fjerne den)
    const { data: dev, error } = await sb.from("devices").select("fam,kids").eq("uid", uid).maybeSingle();
    if (dev) { fam = { fid: dev.fam, kids: dev.kids }; localStorage.setItem(FAM_KEY, JSON.stringify(fam)); start2(fam); return; }
    if (error && fam && !navigator.onLine) { start2(fam); return; }
    localStorage.removeItem(FAM_KEY);
    state.stage = "kode";
    if (document.body) pairScreen(); else document.addEventListener("DOMContentLoaded", pairScreen);
  }

  const api = {
    use(name) {
      if (name === "db") return readyP.then(f => f ? makeDb(f) : null);
      if (name === "user") return readyP.then(f => f ? { id: async () => f.fid } : null);
      return Promise.resolve(null);
    }
  };
  Object.defineProperty(window, "claude", { value: api });
  start().catch(e => { console.error(e); diag("Appen fikk ikke startet lagringen (" + ((e && (e.code || e.message)) || "ukjent feil") + ")."); ready(null); });
})();
