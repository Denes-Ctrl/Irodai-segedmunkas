// Irodai Segédmunkás – telefonos alkalmazás (mobil 1.0): helyszíni felmérés, hibalista, árajánlat, anyaglista.
// A gépi program „Küldés a telefonra” paranccsal tölti fel a projektet; itt nézzük, és helyszíni bejegyzéseket adunk hozzá.
// Internet nélkül is működik: a projekt és a bejegyzések a telefonon is megmaradnak, és a következő kapcsolatkor
// szinkronizálódnak.
"use strict";
const VERSION = "1.2";
// Android-alkalmazásként (Capacitor) a szerver más címen van; böngészőben ugyanazon a címen
const CAP = window.Capacitor;
const NATIVE = !!(CAP && CAP.isNativePlatform && CAP.isNativePlatform());
const BASE = NATIVE ? "https://seged-fiok.kdezsaias.workers.dev" : "";
const NP = NATIVE ? { Share: CAP.registerPlugin("Share"), Filesystem: CAP.registerPlugin("Filesystem"), App: CAP.registerPlugin("App") } : {};
const KIND = {
  hiba: { t: "Hiba", l: "!", d: "pl. repedés, beázás" }, feladat: { t: "Feladat", l: "F", d: "elvégzendő munka" },
  foto: { t: "Fotó", l: "K", d: "kép megjegyzéssel" }, meres: { t: "Mérés", l: "M", d: "kézi méret" },
  jegyzet: { t: "Megjegyzés", l: "J", d: "szöveges jegyzet" }, ajanlat: { t: "Árajánlat", l: "Á", d: "" },
  munkavedelem: { t: "Munkavédelem", l: "⚠", d: "hiányosság, azonnali teendő" },
};
const KCOL = { hiba: "#d93025", feladat: "#1a73e8", foto: "#188038", meres: "#9334e6", jegyzet: "#e37400", ajanlat: "#5f6368", munkavedelem: "#b06000" };
const TASKS = ["hiba", "feladat", "munkavedelem"];          // lezárható / készre jelenthető bejegyzések
const ROLE_NAMES = { pv: "Projektvezető", tervezo: "Tervező", me: "Műszaki ellenőr", mv: "Munkavédelmi megbízott",
                     ev: "Építésvezető", elok: "Műszaki előkészítő", alv: "Alvállalkozó" };
// szerepenként más fülek látszanak (a projektvezető a Szereplők kezelésében módosítja a szerepeket)
const ROLE_TABS = { pv: ["plan", "rooms", "items", "revs", "quote", "mats"], ev: ["plan", "rooms", "items", "revs", "quote", "mats"],
                    me: ["plan", "items", "revs", "rooms", "mats"], tervezo: ["plan", "revs", "items", "rooms"], mv: ["plan", "items"],
                    elok: ["quote", "mats", "rooms", "plan"], alv: ["plan", "items"] };
const FULL_PERMS = { plan: true, members: true, close: true, report: false, comment: true, quote: true, mats: true, send_mats: true,
                     delete_any: true, create: ["hiba", "feladat", "foto", "meres", "jegyzet", "ajanlat", "munkavedelem"],
                     rev_draw: true, revs: true, rev_approve: ["tervezo", "ev"] };
const ST_TXT = { nyitott: "nyitott", keszre: "készre jelentve – elfogadásra vár", kesz: "lezárva" };
const FIELDS = { h: ["Belmagasság", "m"], floor: ["Padlóterület", "m²"], per: ["Kerület", "m"], wall: ["Nettó falfelület", "m²"],
                 len: ["Falhossz / távolság", "m"], other: ["Egyéb méret", ""] };
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => "m" + [...crypto.getRandomValues(new Uint8Array(10))].map((x) => x.toString(16).padStart(2, "0")).join("");
const fmtDate = (ms) => { const d = new Date(ms || 0); return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, "0")}.${String(d.getDate()).padStart(2, "0")}. ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
const fnum = (v, nd = 2) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? "–" : Q.fmtNum(Number(v), nd));

// ------------------------------------------------------------------ helyi tár (IndexedDB)
const DB = (() => {
  let dbp = null;
  function open() {
    if (!dbp) dbp = new Promise((res, rej) => {
      const r = indexedDB.open("seged-mobil", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("kv");
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return dbp;
  }
  async function tx(mode, fn) {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction("kv", mode);
      const st = t.objectStore("kv");
      const r = fn(st);
      t.oncomplete = () => res(r && "result" in r ? r.result : undefined);
      t.onerror = () => rej(t.error);
    });
  }
  return {
    get: (k) => tx("readonly", (s) => s.get(k)),
    set: (k, v) => tx("readwrite", (s) => s.put(v, k)),
    del: (k) => tx("readwrite", (s) => s.delete(k)),
  };
})();
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* tele / tiltva */ } },
};

// ------------------------------------------------------------------ szerver
const S = { cred: LS.get("cred", null), projects: null, proj: null, snap: null, items: {}, dirty: new Set(), page: 0, tab: "plan",
            imgUrls: {}, filter: "open", layer: LS.get("layer", true), mm: false, mA: null, mEdge: null, tabs: null, quote: null, syncing: false, lastSync: 0, online: navigator.onLine };

const PM = () => (S.proj && S.proj.perms) || FULL_PERMS;
const ROLE = () => (S.proj && S.proj.role) || "pv";
const canCreate = (k) => PM().create.includes(k);
const isMine = (it) => { const a = (it.data || {})._author; return a ? a === S.cred.email : (!S.proj || S.proj.owner !== false); };
const evLocked = (it) => ROLE() === "ev" && (it.data || {})._role === "tervezo" && !isMine(it);   // 1.2: tervezői pont
const canClose = (it) => !evLocked(it) && (PM().close || (ROLE() === "mv" && it.kind === "munkavedelem") || (isMine(it) && it.kind === "feladat"));
const canEdit = (it) => !evLocked(it) && (isMine(it) || PM().delete_any || PM().close);
async function api(cmd, body) {
  const r = await fetch(BASE + "/api/m/" + cmd, { method: "POST", headers: { "content-type": "application/json" },
                                          body: JSON.stringify(Object.assign({}, body || {}, { email: S.cred.email, auth: S.cred.auth })) });
  let j;
  try { j = await r.json(); } catch (e) { throw new Error("A szerver válasza nem olvasható."); }
  if (!j.ok) { const e = new Error(j.msg || "Hiba"); e.code = j.code; throw e; }
  return j;
}
async function putBlob(blob, kind, project) {
  const r = await fetch(BASE + "/api/m/blob", { method: "PUT", body: blob, headers: { "content-type": blob.type || "image/jpeg",
    "x-email": S.cred.email, "x-auth": S.cred.auth, "x-kind": kind, "x-project": project || "" } });
  const j = await r.json();
  if (!j.ok) throw new Error(j.msg || "Feltöltési hiba");
  return j.id;
}
async function getBlob(id) {
  const c = await DB.get("blob:" + id);
  if (c) return c;
  const r = await fetch(BASE + "/api/m/blob_get", { method: "POST", headers: { "content-type": "application/json" },
                                            body: JSON.stringify({ email: S.cred.email, auth: S.cred.auth, id }) });
  if (!r.headers.get("x-seged-blob")) {            // hibaüzenet jött a fájl helyett
    const j = await r.json().catch(() => null);
    throw new Error((j && j.msg) || "Letöltési hiba");
  }
  const b = await r.blob();
  await DB.set("blob:" + id, b);
  return b;
}
async function blobUrl(id) {
  if (S.imgUrls[id]) return S.imgUrls[id];
  const b = await getBlob(id);
  S.imgUrls[id] = URL.createObjectURL(b);
  return S.imgUrls[id];
}
async function makeAuth(email, password) {
  const salt = new TextEncoder().encode("seged-fiok:" + email.trim().toLowerCase());
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 200000 }, key, 256);
  return [...new Uint8Array(bits)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

// ------------------------------------------------------------------ felület-segédek
function toast(t, ms = 2600) {
  const el = $("#toast");
  el.textContent = t; el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, ms);
}
function setTitle(t, back) {
  $("#title").textContent = t;
  $("#back").hidden = !back;
  $("#back").onclick = back || null;
}
function sheet(html, onMount) {
  const sh = $("#sheet");
  $(".sheet-box", sh).innerHTML = html;
  sh.hidden = false;
  $(".sheet-bg", sh).onclick = closeSheet;
  if (onMount) onMount($(".sheet-box", sh));
  pushBack();
}
// a böngésző / telefon „vissza” gombja a felugró lapot zárja: egy előzmény-bejegyzést tartunk fenn erre
let backArmed = false;
function pushBack() {
  if (NATIVE || backArmed) return;
  history.pushState({ sheet: 1 }, "");
  backArmed = true;
}
function closeSheet() {
  const sh = $("#sheet");
  if (sh.hidden) return;
  sh.hidden = true;
  $(".sheet-box", sh).innerHTML = "";
}
window.addEventListener("popstate", () => {
  backArmed = false;
  if ($(".viewer")) $(".viewer").remove();
  else if (!$("#sheet").hidden) closeSheet();
});
function numIn(v) {
  const x = Q.num(v, NaN);
  return Number.isFinite(x) ? x : null;
}
function pickPhoto(camera) {
  return new Promise((res) => {
    const inp = camera ? $("#cam") : $("#gal");
    inp.value = "";
    inp.onchange = () => res([...inp.files]);
    inp.click();
  });
}
async function shrinkPhoto(file, max = 1600) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: "from-image" }); } catch (e) { bmp = await createImageBitmap(file); }
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((res) => c.toBlob(res, "image/jpeg", 0.8));
}
function blobToB64(blob) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(",")[1]);
    r.onerror = () => rej(r.error);
    r.readAsDataURL(blob);
  });
}
async function shareFile(blob, name, text) {
  if (NATIVE) {
    try {
      const w = await NP.Filesystem.writeFile({ path: name, data: await blobToB64(blob), directory: "CACHE" });
      await NP.Share.share({ title: name, text: text || "", files: [w.uri], dialogTitle: "Küldés" });
    } catch (e) {
      if (!/cancel/i.test(String(e && e.message))) toast("A megosztás nem sikerült: " + (e && e.message ? e.message : e));
    }
    return;
  }
  const file = new File([blob], name, { type: blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name, text: text || "" }); return; } catch (e) { if (e.name === "AbortError") return; }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(a.href); }, 4000);
  toast("A fájl letöltve: " + name);
}
async function shareText(text, title) {
  if (NATIVE) {
    try { await NP.Share.share({ title, text, dialogTitle: "Küldés" }); } catch (e) { /* mégse */ }
    return;
  }
  if (navigator.share) { try { await navigator.share({ title, text }); return; } catch (e) { if (e.name === "AbortError") return; } }
  try { await navigator.clipboard.writeText(text); toast("Vágólapra másolva."); } catch (e) { toast("A megosztás nem sikerült."); }
}

// ------------------------------------------------------------------ szinkron
function syncBadge() {
  const b = $("#sync");
  b.classList.toggle("off", !S.online);
  b.classList.toggle("busy", S.syncing);
  const n = S.dirty.size;
  $("#synctxt").textContent = !S.online ? (n ? `${n} vár` : "nincs net") : S.syncing ? "szinkron…" : n ? `${n} vár` : "kész";
}
async function saveLocal() {
  if (!S.proj) return;
  await DB.set("items:" + S.proj.id, S.items);
  await DB.set("dirty:" + S.proj.id, [...S.dirty]);
}
async function syncNow(quiet) {
  if (!S.proj || S.syncing) return;
  S.online = navigator.onLine;
  if (!S.online) { syncBadge(); return; }
  S.syncing = true; syncBadge();
  const pid = S.proj.id;
  let changed = false;
  try {
    for (const id of [...S.dirty]) {
      const it = S.items[id];
      if (!it) { S.dirty.delete(id); continue; }
      const photos = [];
      for (const ph of it.photos || []) {
        if (ph.startsWith("L")) {
          const b = await DB.get("blob:" + ph);
          if (!b) continue;
          const sid = await putBlob(b, "photo", pid);
          await DB.set("blob:" + sid, b);
          photos.push(sid);
        } else photos.push(ph);
      }
      it.photos = photos;
      let r;
      try { r = await api("item_save", { project: pid, item: it }); }
      catch (e) {
        if (e.code !== "forbidden") throw e;
        toast(e.message, 4500);                                  // a szerver nem engedte: a szerver szerinti állapot jön vissza
        delete S.items[id]; S.dirty.delete(id); LS.set("since:" + pid, 0); changed = true;
        continue;
      }
      if (S.proj && S.proj.id === pid) {
        S.items[id] = Object.assign(r.item, { photos: r.item.photos });
        S.dirty.delete(id);
      }
      changed = true;
    }
    const since = LS.get("since:" + pid, 0);
    const r = await api("items", { project: pid, since });
    for (const it of r.items) {
      if (S.dirty.has(it.id)) continue;
      const old = S.items[it.id];
      if (!old || (it.updated || 0) >= (old.updated || 0)) { S.items[it.id] = it; changed = true; }
    }
    LS.set("since:" + pid, r.now || since);
    checkNotes(true);
    loadRevs(true);
    if (S.snap && r.updated && r.updated > (S.proj.updated || 0)) toast("A gépről frissebb változat érkezett – a Projektek listából nyisd meg újra.", 5000);
    S.lastSync = Date.now();
  } catch (e) {
    if (!quiet) toast("Szinkron: " + e.message);
    if (e.code === "auth") return logout();
  } finally {
    S.syncing = false;
    await saveLocal();
    syncBadge();
  }
  if (changed) rerender();
}
setInterval(() => { if (S.proj && document.visibilityState === "visible") syncNow(true); }, 45000);
window.addEventListener("online", () => { S.online = true; syncNow(true); });
window.addEventListener("offline", () => { S.online = false; syncBadge(); });
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") syncNow(true); });
$("#sync").onclick = () => syncNow(false);

async function saveItem(it) {
  it.updated = Date.now();
  S.items[it.id] = it;
  S.dirty.add(it.id);
  await saveLocal();
  syncBadge();
  rerender();
  syncNow(true);
}

// ------------------------------------------------------------------ helyiségek (a pillanatképből + a helyszíni mérésekből)
function measOverrides() {
  // helyiségnév -> {mező: {v, it}} (a legutóbbi mérés számít)
  const o = {};
  for (const it of Object.values(S.items)) {
    if (it.deleted || it.kind !== "meres" || !it.room) continue;
    const f = (it.data || {}).field, v = (it.data || {}).value;
    if (!["h", "floor", "per", "wall"].includes(f) || !Number.isFinite(v)) continue;
    const r = (o[it.room] = o[it.room] || {});
    if (!r[f] || (r[f].it.updated || 0) < (it.updated || 0)) r[f] = { v, it };
  }
  return o;
}
function allRooms() {
  // [{label, page, pageTitle, poly, floor, per, h, wall, ...metrics, ovr: {mező: true}}]
  const out = [], seen = new Set(), ov = measOverrides();
  (S.snap ? S.snap.pages : []).forEach((p, pi) => {
    for (const r of p.rooms) {
      let label = r.label || r.name || "Helyiség";
      if (seen.has(label)) { let k = 2; while (seen.has(`${label} (${k})`)) k++; label = `${label} (${k})`; }
      seen.add(label);
      out.push(Object.assign({}, r, { label, page: pi, pageTitle: p.title }));
    }
  });
  for (const name of Object.keys(ov)) if (!seen.has(name)) { seen.add(name); out.push({ label: name, page: -1, poly: [], extra: true }); }
  for (const r of out) {
    const o = ov[r.label] || {};
    r.ovr = {};
    for (const f of ["h", "floor", "per", "wall"]) if (o[f]) { r[f] = o[f].v; r.ovr[f] = true; }
    if ((r.ovr.h || r.ovr.per) && !r.ovr.wall) {
      r.wall = Math.max(0, (Number(r.per) || 0) * (Number(r.h) || 2.7) - (Number(r.open_area) || 0));
      r.ovr.wallcalc = true;
    }
  }
  return out;
}
function roomAt(page, x, y) {
  const p = S.snap.pages[page];
  if (!p) return null;
  for (const r of p.rooms) {
    const P = r.poly || [];
    if (P.length < 3) continue;
    let ins = false;
    for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
      const xi = P[i][0], yi = P[i][1], xj = P[j][0], yj = P[j][1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi) ins = !ins;
    }
    if (ins) return r.label || r.name;
  }
  return null;
}
function centroid(P) {
  let x = 0, y = 0;
  for (const p of P) { x += p[0]; y += p[1]; }
  return [x / P.length, y / P.length];
}

// ------------------------------------------------------------------ nézetek
function rerender() {
  if (!S.proj) return;
  if (S.tab === "plan") return renderPlanOverlay();
  if (!$("#sheet").hidden) return;           // szerkesztés közben ne ugorjon el a lap
  renderTab();
}
function showTabs(on) {
  $("#tabs").hidden = !on;
  document.body.classList.toggle("withtabs", on);
}
$$("#tabs button").forEach((b) => (b.onclick = () => { S.tab = b.dataset.tab; renderTab(); }));

function renderLogin(msg) {
  showTabs(false);
  setTitle("Irodai Segédmunkás");
  $("#main").innerHTML = `<div class="login">
    <img src="icon-192.png" alt="">
    <h2 style="text-align:center">Helyszíni munka</h2>
    <p class="mute" style="text-align:center">Lépj be ugyanazzal a fiókkal, mint a gépi programban.</p>
    <label class="f">E-mail cím</label><input id="em" type="email" autocomplete="username" value="${esc(LS.get("lastEmail", ""))}">
    <label class="f">Jelszó</label><input id="pw" type="password" autocomplete="current-password">
    <p id="err" style="color:var(--hiba);min-height:1.4em">${esc(msg || "")}</p>
    <button id="go" class="btn pri wide">Belépés</button>
    <p class="mute" style="margin-top:22px">Nincs még fiókod? A gépi programban: Súgó fül &gt; Fiók és gép.</p></div>`;
  $("#go").onclick = async () => {
    const email = $("#em").value.trim().toLowerCase(), pw = $("#pw").value;
    if (!email || !pw) return ($("#err").textContent = "Add meg az e-mail címet és a jelszót.");
    $("#go").disabled = true; $("#go").textContent = "Belépés…";
    try {
      const auth = await makeAuth(email, pw);
      S.cred = { email, auth };
      await api("login", {});
      LS.set("cred", S.cred); LS.set("lastEmail", email);
      renderProjects();
    } catch (e) {
      S.cred = null;
      $("#err").textContent = e.message || "A belépés nem sikerült.";
      $("#go").disabled = false; $("#go").textContent = "Belépés";
    }
  };
  $("#pw").onkeydown = (e) => { if (e.key === "Enter") $("#go").click(); };
}
function logout() {
  S.cred = null; S.proj = null; S.snap = null;
  LS.set("cred", null);
  renderLogin("Jelentkezz be újra.");
}

// ------------------------------------------------------------------ közös projektek: meghívás, értesítés, szereplők
async function checkInvites() {
  let j;
  try { j = await api("invites", {}); } catch (e) { return; }
  const show = (i) => {
    const v = j.invites[i];
    if (!v) return renderProjects();
    sheet(`<h3>Meghívás</h3><p><b>${esc(v.by || "")}</b> meghívott a(z) <b>„${esc(v.name)}”</b> projektbe.</p>
      <p>Szereped: <b>${esc(v.role_name)}</b></p><p class="mute">Elfogadás után a projekt megjelenik a listádban.</p>
      <div class="row"><button class="btn" id="no">Elutasítom</button><button class="btn pri" id="yes">Elfogadom</button></div>`, (box) => {
      const ans = async (acc) => {
        try { await api("invite_answer", { project: v.project, accept: acc }); toast(acc ? "Csatlakoztál a projekthez." : "Meghívás elutasítva."); }
        catch (e) { toast(e.message); }
        closeSheet(); show(i + 1);
      };
      $("#yes", box).onclick = () => ans(true);
      $("#no", box).onclick = () => ans(false);
    });
  };
  if (j.invites.length) show(0);
}
async function checkNotes(quiet) {
  let j;
  try { j = await api("notes", {}); } catch (e) { return []; }
  const last = LS.get("lastNote", 0), fresh = j.notes.filter((n) => n.id > last);
  if (fresh.length) {
    LS.set("lastNote", fresh[0].id);
    if (quiet) toast((fresh[0].kind === "munkavedelem" ? "⚠ " : "") + fresh[0].text + (fresh.length > 1 ? ` (+${fresh.length - 1})` : ""), 6000);
  }
  return j.notes;
}
async function membersSheet() {
  let j;
  try { j = await api("members", { project: S.proj.id }); } catch (e) { return toast(e.message); }
  const pv = j.me.perms.members;
  const roleSel = (sel, id) => `<select ${id ? `id="${id}"` : ""} data-r>${Object.entries(j.roles).map(([k, v]) => `<option value="${k}" ${k === sel ? "selected" : ""}>${esc(v)}</option>`).join("")}</select>`;
  const st = { aktiv: "csatlakozott", meghivott: "meghívva, még nem fogadta el", elutasitva: "elutasította" };
  sheet(`<h3>Szereplők – ${esc(S.proj.name)}</h3>
    <div class="list">${j.members.map((m) => `<div class="it" data-e="${esc(m.email)}"><div class="main">
      <div class="t1">${esc(m.email)}</div><div class="t2">${m.owner ? "tulajdonos · " : ""}${esc(st[m.status] || m.status)}${m.role === "elok" && m.can_send ? " · kiküldhet anyaglistát" : ""}</div>
      ${pv && !m.owner ? `<div class="row" style="margin-top:6px">${roleSel(m.role)}<button class="btn danger" data-x>Eltávolítás</button></div>
        ${m.role === "elok" ? `<label class="row" style="margin-top:6px;flex:none"><input type="checkbox" data-cs ${m.can_send ? "checked" : ""} style="flex:none;width:22px;height:22px"> Anyaglistát kiküldhet</label>` : ""}`
        : `<div class="t2"><b>${esc(m.role_name)}</b></div>`}</div></div>`).join("")}</div>
    ${pv ? `<h3>Új szereplő meghívása</h3><label class="f">E-mail cím (a fiókja címe)</label><input id="ne" type="email" placeholder="nev@ceg.hu">
      <label class="f">Szerep</label>${roleSel("alv", "nr")}<button class="btn pri wide" id="inv" style="margin-top:10px">Meghívás</button>
      <p class="mute">A meghívott a saját fiókjában, felugró ablakban fogadja el. Egy szerephez több ember is tartozhat.</p>` : `<p class="mute">Szerepet a projektvezető módosíthat.</p>`}`, (box) => {
    const set = async (body) => { try { await api("member_set", { project: S.proj.id, ...body }); toast("Mentve."); closeSheet(); membersSheet(); } catch (e) { toast(e.message); } };
    $$(".it[data-e]", box).forEach((el) => {
      const e = el.dataset.e;
      if ($("[data-r]", el)) $("[data-r]", el).onchange = (ev) => set({ target: e, role: ev.target.value });
      if ($("[data-x]", el)) $("[data-x]", el).onclick = () => { if (confirm(`Eltávolítod: ${e}?`)) set({ target: e, remove: true }); };
      if ($("[data-cs]", el)) $("[data-cs]", el).onchange = (ev) => set({ target: e, can_send: ev.target.checked });
    });
    if ($("#inv", box)) $("#inv", box).onclick = () => { const e = $("#ne", box).value.trim(); if (!e) return toast("Add meg az e-mail címet."); set({ target: e, role: $("#nr", box).value }); };
  });
}

async function renderProjects() {
  S.proj = null; S.snap = null; S.items = {}; S.dirty = new Set();
  showTabs(false);
  setTitle("Projektjeim");
  syncBadge();
  const cached = LS.get("projects", []);
  const draw = (list, note) => {
    $("#main").innerHTML = `<div class="pad">
      ${note ? `<p class="mute">${esc(note)}</p>` : ""}
      <div class="list">${list.length ? list.map((p) => `<div class="it" data-id="${esc(p.id)}">
          <span class="badge" style="background:#1f3a5f">▦</span>
          <div class="main"><div class="t1">${esc(p.name)}</div>
          <div class="t2">${p.owner === 0 ? `<b>${esc(p.role_name || "")}</b> · közös projekt · ` : ""}${p.pages} lap · ${p.rooms} helyiség · ${p.open_n ? `<b style="color:var(--hiba)">${p.open_n} nyitott hiba/feladat</b>` : "nincs nyitott hiba"}<br>gépről küldve: ${fmtDate(p.updated)}</div></div>
        </div>`).join("") : `<div class="empty">Még nincs projekt a telefonon.<br><br>A gépi programban nyisd meg a munkát, majd:<br><b>Fájl fül › Telefon (helyszín) › Küldés a telefonra</b></div>`}</div>
      <div class="card mute" style="margin-top:24px">Belépve: ${esc(S.cred.email)} · mobil ${VERSION}<br><br>
        <button id="lo" class="btn">Kilépés</button>
        <button id="rf" class="btn">Frissítés</button></div></div>`;
    $$(".it[data-id]").forEach((el) => (el.onclick = () => openProject(list.find((p) => p.id === el.dataset.id))));
    $("#lo").onclick = () => { if (confirm("Kilépsz a fiókból ezen a telefonon?")) logout(); };
    $("#rf").onclick = () => renderProjects();
  };
  draw(cached, navigator.onLine ? "Frissítés…" : "Nincs internet – a telefonra már letöltött projektek láthatók.");
  if (!navigator.onLine) return;
  try {
    const j = await api("projects", {});
    LS.set("projects", j.projects);
    draw(j.projects, "");
    if (j.invites) checkInvites();
    const notes = await checkNotes(false);
    if (notes.length && $("#main .pad")) {
      const c = document.createElement("div");
      c.className = "card";
      c.innerHTML = `<b>Értesítések</b>${notes.slice(0, 8).map((n) => `<div class="t2" style="margin-top:6px">${n.kind === "munkavedelem" ? "⚠ " : ""}${esc(n.text)} <span class="mute">${fmtDate(n.created)}</span></div>`).join("")}
        <button class="btn" id="nseen" style="margin-top:10px">Rendben, elolvastam</button>`;
      $("#main .pad").prepend(c);
      $("#nseen").onclick = async () => { await api("notes", { seen: notes[0].id }).catch(() => {}); c.remove(); };
    }
  } catch (e) {
    if (e.code === "auth") return logout();
    draw(cached, "A lista nem frissült: " + e.message);
  }
}

async function openProject(p) {
  S.proj = Object.assign({}, p);
  S.items = (await DB.get("items:" + p.id)) || {};
  S.dirty = new Set((await DB.get("dirty:" + p.id)) || []);
  S.page = LS.get("page:" + p.id, 0);
  S.tab = "plan";
  setTitle(p.name, () => renderProjects());
  $("#main").innerHTML = `<div class="empty">A projekt betöltése…</div>`;
  let meta = LS.get("meta:" + p.id, null);
  try {
    if (navigator.onLine) {
      const j = await api("project_get", { id: p.id });
      meta = j.project;
      LS.set("meta:" + p.id, meta);
    }
    if (!meta) throw new Error("A projekt még nincs letöltve, és nincs internet.");
    S.proj.updated = meta.updated;
    S.proj.role = meta.role || "pv"; S.proj.perms = meta.perms || FULL_PERMS; S.proj.owner = meta.owner !== false;
    const sb = await getBlob(meta.snap);
    S.snap = JSON.parse(await sb.text());
    S.snap.pages.forEach((pg) => { if (pg.img) getBlob(pg.img).catch(() => {}); });   // előtöltés internet nélküli munkához
  } catch (e) {
    $("#main").innerHTML = `<div class="empty">${esc(e.message)}<br><br><button class="btn" onclick="renderProjects()">Vissza</button></div>`;
    return;
  }
  if (S.page >= S.snap.pages.length) S.page = 0;
  S.quote = (await DB.get("quote:" + p.id)) || null;
  const rc = LS.get("revs:" + p.id, null);
  S.revs = rc ? rc.revs : []; S.revVer = rc ? rc.version : 0; S.prev = null; S.draw = null; S.snapOrig = null; S.revF = null;
  S.revLayer = LS.get("revLayer", true);
  S.tabs = (ROLE_TABS[S.proj.role] || ROLE_TABS.pv).filter((t) => (t !== "quote" || PM().quote) && (t !== "mats" || PM().mats) && (t !== "revs" || PM().revs));
  S.tab = S.tabs[0];
  $$("#tabs button").forEach((b) => { b.hidden = !S.tabs.includes(b.dataset.tab); });
  if (S.proj.role !== "pv" || !S.proj.owner) setTitle(`${p.name} · ${ROLE_NAMES[S.proj.role] || ""}`, () => renderProjects());
  showTabs(true);
  renderTab();
  syncNow(true);
}

function renderTab() {
  $$("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === S.tab));
  ({ plan: renderPlan, rooms: renderRooms, items: renderItems, quote: renderQuote, mats: renderMats, revs: renderRevs })[S.tab]();
}

// ------------------------------------------------------------------ alaprajz (nagyítás, mozgatás, pontok)
const V = { s: 1, x: 0, y: 0, w: 0, h: 0 };
async function renderPlan() {
  const pages = S.snap.pages;
  if (!pages.length) { $("#main").innerHTML = `<div class="empty">Ebben a projektben nincs alaprajz.</div>`; return; }
  const pg = pages[S.page];
  $("#main").innerHTML = `<div class="plan" id="plan">${S.draw ? drawBar() : `
    <div class="plan-bar">${pages.length > 1 ? `<select id="pgsel">${pages.map((p, i) => `<option value="${i}" ${i === S.page ? "selected" : ""}>${esc(p.title)}</option>`).join("")}</select>` : `<div></div>`}
      <button class="btn" id="lay" title="Hibalista réteg">${S.layer ? "Hibák ✓" : "Hibák ✗"}</button>
      ${canCreate("meres") ? `<button class="btn ${S.mm ? "pri" : ""}" id="mm" title="Méretfelvétel">📏</button>` : ""}
      ${PM().rev_draw ? `<button class="btn" id="drw" title="Rajz a tervre">✎</button>` : ""}
      <button class="btn" id="fit">Teljes</button></div>`}
    <div class="stage" id="stage"><img id="pimg" alt=""><svg id="psvg"></svg></div>${S.prev ? prevBanner() : ""}
    <div class="plan-hint" id="hint">${S.layer ? "Koppints az alaprajzra: hiba, feladat, fotó · 📏 méretfelvétel" : "A hibalista réteg ki van kapcsolva (Hibák ✗)"}</div></div>`;
  if (S.draw) bindDrawBar(); else {
  if ($("#drw")) $("#drw").onclick = startDraw;
  if ($("#pgsel")) $("#pgsel").onchange = (e) => { S.page = +e.target.value; LS.set("page:" + S.proj.id, S.page); renderPlan(); };
  $("#fit").onclick = fitPlan;
  $("#lay").onclick = () => { S.layer = !S.layer; LS.set("layer", S.layer); $("#lay").textContent = S.layer ? "Hibák ✓" : "Hibák ✗"; renderPlanOverlay(); };
  if ($("#mm")) $("#mm").onclick = () => {
    S.mm = !S.mm; S.mA = null; $("#mm").classList.toggle("pri", S.mm); renderPlanOverlay();
    toast(S.mm ? "Méretfelvétel: koppints egy falra, vagy két pontra, amelyek között mértél." : "Méretfelvétel vége.", 4000);
  };
  }
  bindPrevBanner();
  setTimeout(() => { const h = $("#hint"); if (h) h.style.display = "none"; }, 6000);
  const img = $("#pimg");
  try { img.src = await blobUrl(pg.img); } catch (e) { $("#plan").innerHTML = `<div class="empty">Az alaprajzkép nem tölthető le: ${esc(e.message)}</div>`; return; }
  await img.decode().catch(() => {});
  if (!img.isConnected || !$("#psvg")) return;          // közben másik lapra váltott
  V.w = pg.w; V.h = pg.h;
  img.width = pg.w; img.height = pg.h;
  const svg = $("#psvg");
  svg.setAttribute("width", pg.w); svg.setAttribute("height", pg.h); svg.setAttribute("viewBox", `0 0 ${pg.w} ${pg.h}`);
  const saved = LS.get("view:" + S.proj.id + ":" + S.page, null);
  if (saved) Object.assign(V, saved); else fitPlan(true);
  applyView();
  renderPlanOverlay();
  planGestures($("#plan"));
}
function fitPlan(noApply) {
  const el = $("#plan");
  const W = el.clientWidth, H = el.clientHeight - 50;
  V.s = Math.min(W / V.w, H / V.h);
  V.x = (W - V.w * V.s) / 2; V.y = 50 + (H - V.h * V.s) / 2;
  if (noApply !== true) { applyView(); renderPlanOverlay(); }
}
function applyView() {
  const st = $("#stage");
  if (st) st.style.transform = `translate(${V.x}px, ${V.y}px) scale(${V.s})`;
}
function saveView() { LS.set("view:" + S.proj.id + ":" + S.page, { s: V.s, x: V.x, y: V.y }); }
function renderPlanOverlay() {
  const svg = $("#psvg");
  if (!svg || !S.snap) return;
  const pg = S.snap.pages[S.page], k = 1 / V.s, W = pg.w, H = pg.h;
  let h = "";
  for (const r of pg.rooms) {
    if (!r.poly || r.poly.length < 3) continue;
    h += `<polygon points="${r.poly.map((p) => `${p[0] * W},${p[1] * H}`).join(" ")}" fill="rgba(26,115,232,.07)" stroke="rgba(26,115,232,.55)" stroke-width="${1.5 * k}"/>`;
  }
  if (V.s * Math.max(W, H) > 900) {
    for (const r of pg.rooms) {
      if (!r.poly || r.poly.length < 3) continue;
      const [cx, cy] = centroid(r.poly);
      h += `<text x="${cx * W}" y="${cy * H}" font-size="${12 * k}" text-anchor="middle" fill="#1a3d7c" font-weight="600" paint-order="stroke" stroke="#fff" stroke-width="${3 * k}">${esc(r.code || r.label)}</text>`;
    }
  }
  const its = S.layer || S.mm ? Object.values(S.items).filter((it) => !it.deleted && it.pid === pg.pid && it.x !== null && it.x !== undefined
    && (S.layer || it.kind === "meres")) : [];
  its.sort((a, b) => (a.created || 0) - (b.created || 0));
  for (const it of its) {
    const d = it.data || {};
    if (it.kind === "meres" && Array.isArray(d.a) && Array.isArray(d.b)) {      // méretvonal a két pont között
      const [x1, y1, x2, y2] = [d.a[0] * W, d.a[1] * H, d.b[0] * W, d.b[1] * H];
      h += `<g data-id="${esc(it.id)}"><line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${KCOL.meres}" stroke-width="${3 * k}"/>
        <circle cx="${x1}" cy="${y1}" r="${4 * k}" fill="${KCOL.meres}"/><circle cx="${x2}" cy="${y2}" r="${4 * k}" fill="${KCOL.meres}"/>
        <text x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 - 6 * k}" font-size="${14 * k}" text-anchor="middle" fill="${KCOL.meres}" font-weight="700" paint-order="stroke" stroke="#fff" stroke-width="${4 * k}">${esc(fnum(d.value, 2))} m</text></g>`;
      continue;
    }
    const x = it.x * W, y = it.y * H, done = it.status === "kesz", rep = it.status === "keszre", r = 13 * k;
    h += `<g data-id="${esc(it.id)}"><circle cx="${x}" cy="${y}" r="${r}" fill="${done ? "#9aa0a6" : KCOL[it.kind] || "#555"}" stroke="${rep ? "#188038" : "#fff"}" stroke-width="${(rep ? 4 : 2.5) * k}"/>
      <text x="${x}" y="${y + 4.5 * k}" font-size="${13 * k}" text-anchor="middle" fill="#fff" font-weight="700">${done ? "✓" : rep ? "?" : (KIND[it.kind] || {}).l || "?"}</text></g>`;
  }
  h += revOverlay(pg, k);
  if (S.mm && S.mA) h += `<circle cx="${S.mA[0] * W}" cy="${S.mA[1] * H}" r="${6 * k}" fill="${KCOL.meres}" stroke="#fff" stroke-width="${2 * k}"/>`;
  if (S.mm && S.mEdge) h += `<line x1="${S.mEdge[0][0] * W}" y1="${S.mEdge[0][1] * H}" x2="${S.mEdge[1][0] * W}" y2="${S.mEdge[1][1] * H}" stroke="#f9ab00" stroke-width="${6 * k}" opacity=".8"/>`;
  svg.innerHTML = h;
}
function planGestures(el) {
  const pts = new Map();
  let start = null, moved = false, lastTap = 0;
  const toImg = (cx, cy) => { const b = el.getBoundingClientRect(); return [(cx - b.left - V.x) / V.s, (cy - b.top - V.y) / V.s]; };
  const clampS = (s) => Math.max(0.05, Math.min(8, s));
  el.addEventListener("pointerdown", (e) => {
    if (e.target.closest(".plan-bar, .prev-bar")) return;
    el.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) {
      start = { x: e.clientX, y: e.clientY, t: Date.now(), vx: V.x, vy: V.y }; moved = false;
      if (S.draw && S.draw.tool === "pen") {                     // 1.2: rajzolás egy ujjal
        const pg = S.snap.pages[S.page], [ix, iy] = toImg(e.clientX, e.clientY);
        S.stroke = { pid: pg.pid, c: S.draw.c, w: 3, pts: [[Math.round(ix / pg.w * 1e5) / 1e5, Math.round(iy / pg.h * 1e5) / 1e5]] };
        start.draw = true;
      }
    }
    else if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      S.stroke = null;
      start = { pinch: true, d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, s: V.s, vx: V.x, vy: V.y };
      moved = true;
    }
  });
  el.addEventListener("pointermove", (e) => {
    if (!pts.has(e.pointerId) || !start) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const b = el.getBoundingClientRect();
    if (start.pinch && pts.size >= 2) {
      const [p, q] = [...pts.values()];
      const d = Math.hypot(p.x - q.x, p.y - q.y), mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
      const s = clampS(start.s * d / start.d);
      const ix = (start.mx - b.left - start.vx) / start.s, iy = (start.my - b.top - start.vy) / start.s;
      V.s = s; V.x = mx - b.left - ix * s; V.y = my - b.top - iy * s;
      applyView();
    } else if (start.draw && S.stroke) {
      const pg = S.snap.pages[S.page], [ix, iy] = toImg(e.clientX, e.clientY), f = [Math.round(ix / pg.w * 1e5) / 1e5, Math.round(iy / pg.h * 1e5) / 1e5];
      const l = S.stroke.pts[S.stroke.pts.length - 1];
      if (Math.hypot((f[0] - l[0]) * pg.w, (f[1] - l[1]) * pg.h) * V.s > 3) { S.stroke.pts.push(f); moved = true; renderPlanOverlay(); }
    } else if (!start.pinch) {
      const dx = e.clientX - start.x, dy = e.clientY - start.y;
      if (Math.hypot(dx, dy) > 8) moved = true;
      if (moved) { V.x = start.vx + dx; V.y = start.vy + dy; applyView(); }
    }
  });
  const end = (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (start && start.pinch) { renderPlanOverlay(); saveView(); if (pts.size === 0) start = null; else start = null; return; }
    if (pts.size === 0 && start && start.draw) {
      if (S.stroke && S.stroke.pts.length >= 2 && S.draw) { S.draw.strokes.push(S.stroke); S.draw.order.push("strokes"); }
      S.stroke = null; start = null; renderPlanOverlay(); return;
    }
    if (pts.size === 0 && start) {
      if (!moved && Date.now() - start.t < 500) {
        const now = Date.now();
        if (now - lastTap < 300) {               // dupla koppintás: nagyítás
          const b = el.getBoundingClientRect(), [ix, iy] = toImg(e.clientX, e.clientY), s = clampS(V.s * 2);
          V.s = s; V.x = e.clientX - b.left - ix * s; V.y = e.clientY - b.top - iy * s;
          applyView(); renderPlanOverlay(); saveView(); lastTap = 0; clearTimeout(planGestures._t);
        } else {
          lastTap = now;
          const cx = e.clientX, cy = e.clientY;
          planGestures._t = setTimeout(() => planTap(cx, cy, toImg), 280);
        }
      } else if (moved) saveView();
      start = null;
    }
  };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
  el.addEventListener("wheel", (e) => {
    e.preventDefault();
    const b = el.getBoundingClientRect(), [ix, iy] = toImg(e.clientX, e.clientY), s = clampS(V.s * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
    V.s = s; V.x = e.clientX - b.left - ix * s; V.y = e.clientY - b.top - iy * s;
    applyView(); renderPlanOverlay(); saveView();
  }, { passive: false });
}
function nearestEdge(pg, ix, iy, tol) {
  // a legközelebbi helyiségkontúr-él (fal) a koppintás körül: [[x,y],[x,y]] 0..1 arányban, vagy null
  let best = null, bd = tol;
  for (const r of pg.rooms) {
    const P = r.poly || [];
    for (let i = 0; i < P.length; i++) {
      const a = [P[i][0] * pg.w, P[i][1] * pg.h], b = [P[(i + 1) % P.length][0] * pg.w, P[(i + 1) % P.length][1] * pg.h];
      const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
      if (L2 < 1) continue;
      const t = Math.max(0, Math.min(1, ((ix - a[0]) * dx + (iy - a[1]) * dy) / L2));
      const d = Math.hypot(a[0] + t * dx - ix, a[1] + t * dy - iy);
      if (d < bd && t > 0.03 && t < 0.97) { bd = d; best = [P[i], P[(i + 1) % P.length]]; }
    }
  }
  return best;
}
function measureTap(pg, ix, iy) {
  const f = [Math.round(ix / pg.w * 1e5) / 1e5, Math.round(iy / pg.h * 1e5) / 1e5];
  let a, b, wall = false;
  if (!S.mA) {
    const e = nearestEdge(pg, ix, iy, 16 / V.s);
    if (!e) { S.mA = f; S.mEdge = null; renderPlanOverlay(); return toast("Első pont kijelölve – koppints a második pontra."); }
    [a, b] = e; wall = true; S.mEdge = e; renderPlanOverlay();
  } else { a = S.mA; b = f; }
  S.mA = null;
  const px = Math.hypot((a[0] - b[0]) * pg.w, (a[1] - b[1]) * pg.h), est = pg.m_per_px ? px * pg.m_per_px : null;
  const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], room = roomAt(S.page, mid[0], mid[1]) || "";
  const it = { id: uid(), kind: "meres", pid: pg.pid, x: Math.round(mid[0] * 1e5) / 1e5, y: Math.round(mid[1] * 1e5) / 1e5, room, text: "",
               status: "nyitott", data: { field: "len", value: null, label: wall ? "fal" : "távolság", a, b, est: est ? Math.round(est * 100) / 100 : null },
               photos: [], created: Date.now(), updated: Date.now(), deleted: 0, by: "mobil" };
  S.mEdge = null; renderPlanOverlay();
  editItem(it, true);
}
function planTap(cx, cy, toImg) {
  const pg = S.snap.pages[S.page];
  const [ix, iy] = toImg(cx, cy);
  if (S.draw) return S.draw.tool === "text" ? drawTextAt(pg, ix, iy) : null;
  if (S.mm) return measureTap(pg, ix, iy);
  if (!S.layer) return toast("A hibalista réteg ki van kapcsolva – kapcsold be a „Hibák” gombbal.");
  // meglévő pont?
  let best = null, bd = 24 / V.s;
  for (const it of Object.values(S.items)) {
    if (it.deleted || it.pid !== pg.pid || it.x === null || it.x === undefined) continue;
    const d = Math.hypot(it.x * pg.w - ix, it.y * pg.h - iy);
    if (d < bd) { bd = d; best = it; }
  }
  if (best) return editItem(best);
  if (ix < 0 || iy < 0 || ix > pg.w || iy > pg.h) return;
  const fx = ix / pg.w, fy = iy / pg.h, room = roomAt(S.page, fx, fy);
  addMenu({ pid: pg.pid, x: Math.round(fx * 1e5) / 1e5, y: Math.round(fy * 1e5) / 1e5, room: room || "" });
}
function addMenu(at) {
  sheet(`<h3>Új bejegyzés${at.room ? ` – ${esc(at.room)}` : ""}</h3>
    <div class="kinds">${["hiba", "feladat", "munkavedelem", "foto", "meres", "jegyzet"].filter(canCreate).map((k) => `<button data-k="${k}"><span class="badge k-${k}">${KIND[k].l}</span>${KIND[k].t}</button>`).join("")}
    <button data-k="x"><span class="badge" style="background:#9aa0a6">×</span>Mégse</button></div>`, (box) => {
    $$("[data-k]", box).forEach((b) => (b.onclick = async () => {
      const k = b.dataset.k;
      if (k === "x") return closeSheet();
      const it = { id: uid(), kind: k, pid: at.pid || "", x: at.x ?? null, y: at.y ?? null, room: at.room || "", text: "",
                   status: "nyitott", data: {}, photos: [], created: Date.now(), updated: Date.now(), deleted: 0, by: "mobil" };
      if (k === "meres") it.data = { field: at.field || "h", value: null };
      if (k === "munkavedelem") it.data = { assign: "" };
      closeSheet();
      if (k === "foto") {
        const files = await pickPhoto(true);
        for (const f of files) it.photos.push(await storeLocalPhoto(f));
      }
      editItem(it, true);
    }));
  });
}
async function storeLocalPhoto(file) {
  const b = await shrinkPhoto(file);
  const id = "L" + uid().slice(1);
  await DB.set("blob:" + id, b);
  return id;
}

// ------------------------------------------------------------------ bejegyzés szerkesztése
function roomOptions(sel) {
  const names = allRooms().map((r) => r.label);
  if (sel && !names.includes(sel)) names.unshift(sel);
  return `<option value="">– nincs helyiséghez kötve –</option>${names.map((n) => `<option ${n === sel ? "selected" : ""}>${esc(n)}</option>`).join("")}<option value="__new">+ Új helyiség (név megadása)…</option>`;
}
function editItem(it0, isNew) {
  const it = JSON.parse(JSON.stringify(it0));
  const draw = (box) => {
    const meas = it.kind === "meres";
    const ro = !isNew && !canEdit(it);
    const task = TASKS.includes(it.kind);
    const cms = (it.data.comments || []).concat(it._newc ? [it._newc] : []);
    box.innerHTML = `<h3>${isNew ? "Új " + KIND[it.kind].t.toLowerCase() : KIND[it.kind].t}</h3>
      ${!ro && it.kind !== "ajanlat" ? `<div class="seg" id="kseg">${["hiba", "feladat", "munkavedelem", "foto", "meres", "jegyzet"].filter((k) => k === it.kind || (isNew && canCreate(k))).map((k) => `<button data-k="${k}" class="${k === it.kind ? "on" : ""}">${KIND[k].t}</button>`).join("")}</div>` : ""}
      <label class="f">Helyiség</label><select id="room">${roomOptions(it.room)}</select>
      ${meas ? `<label class="f">Mit mértél?</label><select id="fld">${Object.entries(FIELDS).map(([k, v]) => `<option value="${k}" ${k === (it.data.field || "h") ? "selected" : ""}>${v[0]}${v[1] ? ` (${v[1]})` : ""}</option>`).join("")}</select>
        <div id="lblrow" ${["len", "other"].includes(it.data.field) ? "" : "hidden"}><label class="f">Megnevezés (pl. északi fal)</label><input id="lbl" type="text" value="${esc(it.data.label || "")}"></div>
        <label class="f">Érték</label><input id="val" inputmode="decimal" placeholder="${it.data.est ? `rajz szerint kb. ${esc(Q.fmtNum(it.data.est, 2))}` : "pl. 2,65"}" value="${it.data.value === null || it.data.value === undefined ? "" : esc(Q.fmtNum(it.data.value, 3))}">
        ${it.data.est ? `<p class="mute">A rajz szerint kb. ${esc(Q.fmtNum(it.data.est, 2))} m – írd be a helyszínen mért értéket.</p>` : ""}
        <p class="mute" id="mhint"></p>` : ""}
      <label class="f">${meas ? "Megjegyzés" : "Leírás"}</label><textarea id="txt" placeholder="${esc(KIND[it.kind].d)}">${esc(it.text)}</textarea>
      <label class="f">Fotók</label><div class="photos" id="phs"></div>
      <div class="row" style="margin-top:8px"><button class="btn" id="cam1">📷 Fotó</button><button class="btn" id="gal1">Galéria</button></div>
      ${task ? `<p style="margin-top:14px">Állapot: <b id="stt">${esc(ST_TXT[it.status] || it.status)}</b></p>
        <div class="row">${it.status !== "kesz" && canClose(it) ? `<button class="btn" data-st="kesz">✓ Lezárás${it.status === "keszre" ? " (elfogadom)" : ""}</button>` : ""}
        ${it.status === "nyitott" && PM().report && !isNew ? `<button class="btn" data-st="keszre">Készre jelentem</button>` : ""}
        ${it.status !== "nyitott" && canClose(it) ? `<button class="btn" data-st="nyitott">Újranyitás</button>` : ""}</div>` : ""}
      ${!isNew && (cms.length || PM().comment || PM().report) ? `<label class="f">Megjegyzések</label>${cms.map((c) => `<div class="t2" style="margin:4px 0"><b>${esc(c.by || "")}</b>${c.role ? ` (${esc(ROLE_NAMES[c.role] || c.role)})` : ""}: ${esc(c.text)} <span class="mute">${fmtDate(c.t)}</span></div>`).join("")}
        ${PM().comment || PM().report ? `<div class="row"><input id="cmt" type="text" placeholder="Megjegyzés hozzáadása"><button class="btn" id="cmtb" style="flex:none">+</button></div>` : ""}` : ""}
      ${it.x !== null && it.x !== undefined ? "" : `<p class="mute">Nincs az alaprajzon (helyiséghez vagy a projekthez tartozik).</p>`}
      <div class="row" style="margin-top:16px">${isNew || !(isMine(it) || PM().delete_any) ? "" : `<button class="btn danger" id="del">Törlés</button>`}<button class="btn pri" id="ok">Mentés</button></div>
      <p class="mute" style="margin-top:10px">${isNew ? "" : `Felvéve: ${fmtDate(it.created)} · ${it.by === "gep" ? "a gépen" : "telefonon"}${it.data._author ? " · " + esc(it.data._author) : ""}`}</p>`;
    if (ro) $$("#room, #fld, #val, #lbl, #txt, #cam1, #gal1", box).forEach((el) => { el.disabled = true; });
    $$("[data-st]", box).forEach((b) => (b.onclick = () => { grab(box); it.status = b.dataset.st; $("#stt", box).textContent = ST_TXT[it.status] + " (mentésre vár)"; $$("[data-st]", box).forEach((x) => { x.disabled = x === b; }); }));
    if ($("#cmtb", box)) $("#cmtb", box).onclick = () => {
      const t = $("#cmt", box).value.trim();
      if (!t) return;
      grab(box);
      it.data.comments = (it.data.comments || []).concat([{ t: Date.now(), by: S.cred.email, role: ROLE(), text: t }]);
      draw(box);
    };
    $$("#kseg button", box).forEach((b) => (b.onclick = () => { grab(box); it.kind = b.dataset.k; if (it.kind === "meres" && !it.data.field) it.data = { field: "h", value: null }; draw(box); }));
    $("#room", box).onchange = (e) => {
      if (e.target.value === "__new") {
        const n = prompt("Az új helyiség neve:");
        it.room = (n || "").trim();
        grab(box, true); draw(box);
      }
    };
    if (meas) {
      const hint = () => {
        const f = $("#fld", box).value;
        $("#lblrow", box).hidden = !["len", "other"].includes(f);
        $("#mhint", box).textContent = ["h", "floor", "per", "wall"].includes(f)
          ? "A helyiség ezen mérete ezzel az értékkel számol az ajánlatban és az anyaglistában." : "Csak feljegyzés (nem módosítja a számítást).";
      };
      $("#fld", box).onchange = hint; hint();
    }
    drawPhotos(box);
    $("#cam1", box).onclick = async () => { grab(box); for (const f of await pickPhoto(true)) it.photos.push(await storeLocalPhoto(f)); drawPhotos(box); };
    $("#gal1", box).onclick = async () => { grab(box); for (const f of await pickPhoto(false)) it.photos.push(await storeLocalPhoto(f)); drawPhotos(box); };
    if ($("#del", box)) $("#del", box).onclick = async () => {
      if (!confirm("Törlöd ezt a bejegyzést (a gépről is)?")) return;
      it.deleted = 1; closeSheet(); await saveItem(it); toast("Törölve.");
    };
    $("#ok", box).onclick = async () => {
      grab(box);
      if (it.kind === "meres" && !Number.isFinite(it.data.value)) return toast("Add meg a mért értéket (pl. 2,65).");
      if (!it.text && !it.photos.length && it.kind !== "meres") return toast("Írj leírást vagy készíts fotót.");
      closeSheet();
      await saveItem(it);
      toast(isNew ? "Elmentve." : "Módosítva.");
    };
  };
  const grab = (box, keepRoom) => {
    if ($("#cmt", box) && $("#cmt", box).value.trim()) {       // be nem küldött megjegyzés se vesszen el
      it.data.comments = (it.data.comments || []).concat([{ t: Date.now(), by: S.cred.email, role: ROLE(), text: $("#cmt", box).value.trim() }]);
      $("#cmt", box).value = "";
    }
    if (!keepRoom && $("#room", box) && $("#room", box).value !== "__new") it.room = $("#room", box).value;
    if ($("#txt", box)) it.text = $("#txt", box).value.trim();
    if ($("#fld", box)) {
      it.data.field = $("#fld", box).value;
      it.data.value = numIn($("#val", box).value);
      it.data.label = ["len", "other"].includes(it.data.field) ? $("#lbl", box).value.trim() : "";
      if (!["len", "other"].includes(it.data.field)) { delete it.data.a; delete it.data.b; }
    }
  };
  const drawPhotos = async (box) => {
    const el = $("#phs", box);
    if (!el) return;
    el.innerHTML = it.photos.map((p, i) => `<div class="ph" data-i="${i}"><img alt=""><button data-x="${i}">×</button></div>`).join("") || `<span class="mute">Nincs fotó.</span>`;
    for (const d of $$(".ph", el)) {
      const id = it.photos[+d.dataset.i];
      blobUrl(id).then((u) => { $("img", d).src = u; }).catch(() => {});
      $("img", d).onclick = () => viewPhoto(id);
    }
    $$("[data-x]", el).forEach((b) => (b.onclick = (e) => { e.stopPropagation(); it.photos.splice(+b.dataset.x, 1); drawPhotos(box); }));
  };
  sheet("", draw);
}
async function viewPhoto(id) {
  const v = document.createElement("div");
  v.className = "viewer";
  v.innerHTML = `<img alt="">`;
  v.onclick = () => v.remove();
  document.body.appendChild(v);
  pushBack();
  $("img", v).src = await blobUrl(id);
}

// ------------------------------------------------------------------ helyiségek
function renderRooms() {
  const rooms = allRooms();
  const cnt = {};
  for (const it of Object.values(S.items)) if (!it.deleted && it.room) cnt[it.room] = (cnt[it.room] || 0) + 1;
  $("#main").innerHTML = `<div class="pad"><h2>Helyiségek (${rooms.length})</h2>
    <p class="mute">A lila értéket a helyszínen mérted – az ajánlat és az anyaglista már azzal számol.</p>
    <div class="list">${rooms.map((r, i) => `<div class="it" data-i="${i}"><div class="main">
      <div class="t1">${esc(r.label)}${cnt[r.label] ? ` <span class="mute">· ${cnt[r.label]} bejegyzés</span>` : ""}</div>
      <div class="t2">${mv(r, "floor", "m²")} · kerület ${mv(r, "per", "m")} · belm. ${mv(r, "h", "m")}${r.page >= 0 && S.snap.pages.length > 1 ? ` · ${esc(r.pageTitle)}` : ""}${r.extra ? " · helyszínen felvett" : ""}</div>
      </div><span class="mute">›</span></div>`).join("") || `<div class="empty">Nincs helyiség. A gépen keress helyiségeket (Helyiségek fül), vagy mérj területet, és küldd újra.</div>`}</div>
    <button class="btn wide" id="newroom">+ Új helyiség felvétele méréssel</button></div>`;
  $$(".it[data-i]").forEach((el) => (el.onclick = () => roomSheet(rooms[+el.dataset.i])));
  $("#newroom").onclick = () => {
    const n = (prompt("Az új helyiség neve (pl. Kamra):") || "").trim();
    if (n) addMenuMeasure({ room: n, field: "floor" });
  };
}
function mv(r, f, u) {
  const v = r[f];
  const s = v === null || v === undefined || v === "" ? "–" : `${Q.fmtNum(Number(v))} ${u}`;
  return r.ovr && (r.ovr[f] || (f === "wall" && r.ovr.wallcalc)) ? `<span class="ovr">${s}</span>` : s;
}
function addMenuMeasure(at) {
  const it = { id: uid(), kind: "meres", pid: "", x: null, y: null, room: at.room || "", text: "", status: "nyitott",
               data: { field: at.field || "h", value: null }, photos: [], created: Date.now(), updated: Date.now(), deleted: 0, by: "mobil" };
  editItem(it, true);
}
function roomSheet(r) {
  const its = Object.values(S.items).filter((it) => !it.deleted && it.room === r.label).sort((a, b) => b.created - a.created);
  sheet(`<h3>${esc(r.label)}</h3>
    <div class="card metric">
      <span>Padlóterület</span><b>${mv(r, "floor", "m²")}</b><span>Kerület</span><b>${mv(r, "per", "m")}</b>
      <span>Belmagasság</span><b>${mv(r, "h", "m")}</b><span>Nettó falfelület</span><b>${mv(r, "wall", "m²")}</b>
      <span>Ajtók / ablakok</span><b>${r.doors ?? "–"} / ${r.windows ?? "–"}</b>${r.stated ? `<span>Terv szerint</span><b>${fnum(r.stated)} m²</b>` : ""}
    </div>
    ${canCreate("meres") ? `<h3>Mérés rögzítése</h3>
    <div class="row"><button class="btn" data-f="h">Belmagasság</button><button class="btn" data-f="floor">Terület</button></div>
    <div class="row" style="margin-top:8px"><button class="btn" data-f="per">Kerület</button><button class="btn" data-f="len">Falhossz</button></div>` : ""}
    <h3 style="margin-top:16px">Bejegyzések</h3>
    <div class="row">${canCreate("hiba") ? `<button class="btn" id="rh">+ Hiba</button>` : ""}<button class="btn" id="rf">📷 Fotó</button>${canCreate("feladat") ? `<button class="btn" id="rt">+ Feladat</button>` : ""}</div>
    <div class="list" style="margin-top:10px">${its.map(itemCard).join("") || `<p class="mute">Még nincs bejegyzés.</p>`}</div>
    ${r.page >= 0 ? `<button class="btn wide" id="show">Megmutatás az alaprajzon</button>` : ""}`, (box) => {
    const at = () => {
      if (r.page < 0 || !r.poly || r.poly.length < 3) return { pid: r.page >= 0 ? S.snap.pages[r.page].pid : "", x: null, y: null, room: r.label };
      const [cx, cy] = centroid(r.poly);
      return { pid: S.snap.pages[r.page].pid, x: Math.round(cx * 1e5) / 1e5, y: Math.round(cy * 1e5) / 1e5, room: r.label };
    };
    $$("[data-f]", box).forEach((b) => (b.onclick = () => { closeSheet(); addMenuMeasure({ room: r.label, field: b.dataset.f }); }));
    const quick = async (k) => {
      const a = at();
      const it = { id: uid(), kind: k, pid: a.pid, x: a.x, y: a.y, room: r.label, text: "", status: "nyitott", data: {}, photos: [],
                   created: Date.now(), updated: Date.now(), deleted: 0, by: "mobil" };
      closeSheet();
      if (k === "foto") for (const f of await pickPhoto(true)) it.photos.push(await storeLocalPhoto(f));
      editItem(it, true);
    };
    if ($("#rh", box)) $("#rh", box).onclick = () => quick("hiba");
    $("#rf", box).onclick = () => quick("foto");
    if ($("#rt", box)) $("#rt", box).onclick = () => quick("feladat");
    bindItemCards(box);
    if ($("#show", box)) $("#show", box).onclick = () => {
      closeSheet();
      S.page = r.page; S.tab = "plan";
      if (r.poly && r.poly.length >= 3) {
        const pg = S.snap.pages[r.page], [cx, cy] = centroid(r.poly), el = $("#main");
        V.s = Math.min(3, Math.max(0.3, 0.9 * el.clientWidth / (pg.w * 0.35)));
        V.x = el.clientWidth / 2 - cx * pg.w * V.s; V.y = el.clientHeight / 2 - cy * pg.h * V.s;
        LS.set("view:" + S.proj.id + ":" + S.page, { s: V.s, x: V.x, y: V.y });
      }
      renderTab();
    };
  });
}

// ------------------------------------------------------------------ hibalista
function itemDesc(it) {
  if (it.kind === "meres") {
    const f = FIELDS[(it.data || {}).field] || FIELDS.other;
    const lab = (it.data || {}).label || f[0];
    return `${lab}: ${fnum((it.data || {}).value, 3)} ${f[1]}${it.text ? " – " + it.text : ""}`;
  }
  if (it.kind === "ajanlat") return `${(it.data || {}).title || "Árajánlat"} – ${Q.fmtFt((it.data || {}).gross || 0)}`;
  return it.text || (it.photos && it.photos.length ? `${it.photos.length} fotó` : "");
}
function itemCard(it) {
  const done = it.status === "kesz", rep = it.status === "keszre";
  const canDone = TASKS.includes(it.kind) && (canClose(it) || (PM().report && it.status === "nyitott"));
  return `<div class="it ${done ? "done" : ""}" data-item="${esc(it.id)}">
    <span class="badge k-${it.kind}">${done ? "✓" : KIND[it.kind].l}</span>
    <div class="main"><div class="t1">${esc(KIND[it.kind].t)}${it.room ? " · " + esc(it.room) : ""}</div>
      <div class="t2">${esc(itemDesc(it))}</div>${rep ? `<div class="t2" style="color:var(--foto)"><b>Készre jelentve – elfogadásra vár</b></div>` : ""}<div class="t2">${fmtDate(it.created)}${it.by === "gep" ? " · a gépről" : ""}${(it.data || {})._author && it.data._author !== S.cred.email ? " · " + esc(it.data._author) : ""}${S.dirty.has(it.id) ? " · ⟳ még nincs feltöltve" : ""}</div></div>
    ${it.photos && it.photos.length ? `<img class="thumb" data-ph="${esc(it.photos[0])}" alt="">` : ""}
    ${canDone ? `<span class="check ${done ? "on" : ""}" data-done="${esc(it.id)}">✓</span>` : ""}</div>`;
}
function bindItemCards(root) {
  $$("[data-ph]", root).forEach((im) => blobUrl(im.dataset.ph).then((u) => { im.src = u; }).catch(() => {}));
  $$("[data-done]", root).forEach((c) => (c.onclick = async (e) => {
    e.stopPropagation();
    const it = JSON.parse(JSON.stringify(S.items[c.dataset.done]));
    it.status = canClose(it) ? (it.status === "kesz" ? "nyitott" : "kesz") : "keszre";
    await saveItem(it);
    toast(it.status === "kesz" ? "Lezárva." : it.status === "keszre" ? "Készre jelentve – elfogadásra vár." : "Újranyitva.");
  }));
  $$("[data-item]", root).forEach((el) => (el.onclick = () => {
    const it = S.items[el.dataset.item];
    if (!it) return;
    closeSheet();
    if (it.kind === "ajanlat") return openSavedQuote(it);
    editItem(it);
  }));
}
function renderItems() {
  const F = { open: ["Nyitott", (it) => TASKS.includes(it.kind) && it.status !== "kesz"],
              keszre: ["Elfogadásra vár", (it) => it.status === "keszre"], munkavedelem: ["Munkavédelem", (it) => it.kind === "munkavedelem"],
              all: ["Mind", () => true], hiba: ["Hibák", (it) => it.kind === "hiba"], feladat: ["Feladatok", (it) => it.kind === "feladat"],
              foto: ["Fotók", (it) => it.photos && it.photos.length], meres: ["Mérések", (it) => it.kind === "meres"],
              jegyzet: ["Megjegyzések", (it) => it.kind === "jegyzet"], kesz: ["Kész", (it) => it.status === "kesz"],
              ajanlat: ["Ajánlatok", (it) => it.kind === "ajanlat"] };
  const all = Object.values(S.items).filter((it) => !it.deleted);
  const list = all.filter(F[S.filter][1]).sort((a, b) => (b.created || 0) - (a.created || 0));
  const nOpen = all.filter(F.open[1]).length;
  $("#main").innerHTML = `<div class="pad">
    <h2>Hibalista <span class="mute">· ${nOpen} nyitott</span></h2>
    <div class="chips">${Object.entries(F).map(([k, v]) => `<button class="chip ${k === S.filter ? "on" : ""}" data-f="${k}">${v[0]}</button>`).join("")}</div>
    <div class="row" style="margin-bottom:12px">${PM().create.some((k) => k !== "ajanlat") ? `<button class="btn" id="newi">+ Új bejegyzés</button>` : ""}<button class="btn" id="pdfi">Hibalista PDF</button><button class="btn" id="mbr">👥 Szereplők</button></div>
    <div class="list">${list.map(itemCard).join("") || `<div class="empty">Nincs ilyen bejegyzés.<br>Az alaprajzon koppintva vehetsz fel hibát, feladatot, fotót.</div>`}</div></div>`;
  $$(".chip").forEach((c) => (c.onclick = () => { S.filter = c.dataset.f; renderItems(); }));
  if ($("#newi")) $("#newi").onclick = () => addMenu({ pid: "", x: null, y: null, room: "" });
  $("#mbr").onclick = () => membersSheet();
  $("#pdfi").onclick = () => defectPdf();
  bindItemCards($("#main"));
}

// ------------------------------------------------------------------ árajánlat
function quoteRoomsState() {
  // a helyiségek és a választott sablon (alapból a név szerinti javaslat)
  const q = S.quote || {};
  const sel = q.sel || {};
  return allRooms().filter((r) => Number(r.floor) > 0 || r.extra).map((r) => ({
    r, tpl: r.label in sel ? sel[r.label] : Q.suggestTemplate(r.label) }));
}
async function saveQuote() { await DB.set("quote:" + S.proj.id, S.quote); }
function buildDoc() {
  const q = S.quote;
  const rows = quoteRoomsState().filter((x) => x.tpl);
  const metric = (r) => ({ name: r.label, floor: r.floor, per: r.per, h: r.h, wall: r.ovr && (r.ovr.wall || r.ovr.wallcalc) ? r.wall : r.wall,
                           doors: r.doors, windows: r.windows, open_area: r.open_area });
  const doc = Q.newDoc(rows.map((x) => metric(x.r)), S.snap.name, S.snap.cfg);
  const tpls = Object.fromEntries((S.snap.templates || []).map((t) => [t.name, t]));
  for (const x of rows) { const t = tpls[x.tpl]; if (t) Q.apply(doc, S.snap.lib, t.items, [x.r.label]); }
  Object.assign(doc.header, q.header || {});
  doc.discount = Q.num(q.discount, 0, 0, 100);
  for (const [id, v] of Object.entries(q.qty || {})) {      // kézzel átírt mennyiségek (helyiség + tétel szerint)
    const [room, key] = id.split("\u0001");
    const ln = doc.lines.find((l) => l.room === room && l.recipe.key === key);
    if (ln) { ln.qty = v; ln.auto = false; }
  }
  const off = new Set(q.off || []);
  doc.lines = doc.lines.filter((l) => !off.has(l.room + "\u0001" + l.recipe.key));
  for (const ex of q.extra || []) {                        // kézzel hozzáadott tételek
    const rec = S.snap.lib.find((r) => r.key === ex.key);
    if (!rec) continue;
    const ln = Q.addLine(doc, rec, ex.room === Q.GENERAL ? null : ex.room);
    if (ex.qty !== undefined && ex.qty !== null) { ln.qty = ex.qty; ln.auto = false; }
  }
  return doc;
}
function renderQuote() {
  if (!S.quote) S.quote = { sel: {}, header: { customer: "", cust_addr: "", cust_contact: "" }, discount: 0, qty: {}, off: [], extra: [] };
  const q = S.quote;
  const rs = quoteRoomsState();
  const tplNames = (S.snap.templates || []).map((t) => t.name);
  const doc = buildDoc();
  const sm = Q.summary(doc);
  let tbl = "";
  for (const g of sm.groups) {
    tbl += `<tr class="grp"><td colspan="2">${esc(g.name)}</td><td class="n">${Q.fmtFt(g.total)}</td></tr>`;
    for (const r of sm.rows.filter((x) => x.group === g.name))
      tbl += `<tr data-l="${esc(r.room + "\u0001" + r.key)}"><td>${esc(r.name)}<br><span class="mute">${Q.fmtFt(r.unit_price)} / ${esc(r.unit)}</span></td>
        <td class="n"><u>${Q.fmtNum(r.qty)}</u> ${esc(r.unit)}${r.auto ? "" : " ✎"}</td><td class="n">${Q.fmtFt(r.total)}</td></tr>`;
  }
  $("#main").innerHTML = `<div class="pad">
    <h2>Gyors árajánlat</h2>
    ${S.snap.budget && S.snap.budget.lines && S.snap.budget.lines.length ? `<div class="card"><b>A gépen már van költségvetés</b> (${S.snap.budget.lines.length} tétel).<br><button class="btn" id="pcb" style="margin-top:8px">PDF a gépi költségvetésből</button></div>` : ""}
    <div class="card"><h3>Megrendelő</h3>
      <input id="cu" type="text" placeholder="Név" value="${esc(q.header.customer)}">
      <input id="ca" type="text" placeholder="Cím" style="margin-top:8px" value="${esc(q.header.cust_addr)}">
      <input id="cc" type="text" placeholder="Telefon / e-mail" style="margin-top:8px" value="${esc(q.header.cust_contact)}">
      <label class="f">Kedvezmény (%)</label><input id="dc" inputmode="decimal" value="${esc(q.discount ? Q.fmtNum(q.discount) : "")}" placeholder="0"></div>
    <div class="card"><h3>Helyiségek és sablonok</h3>
      <p class="mute">A sablon a helyiség nevéből javasolt; átírható. A méretek a terv és a helyszíni mérések szerint.</p>
      ${rs.map((x, i) => `<div style="margin-top:10px"><div><b>${esc(x.r.label)}</b> <span class="mute">${mv(x.r, "floor", "m²")}</span></div>
        <select data-r="${i}"><option value="">– kimarad –</option>${tplNames.map((t) => `<option ${t === x.tpl ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></div>`).join("") || `<p class="mute">Nincs méretes helyiség.</p>`}
    </div>
    <div class="card"><h3>Tételek</h3><p class="mute">Koppints egy tételre a mennyiség átírásához vagy törléséhez.</p>
      <table class="q">${tbl || `<tr><td class="mute">Nincs tétel.</td></tr>`}</table>
      <button class="btn wide" id="addl" style="margin-top:10px">+ Tétel hozzáadása</button></div>
    <div class="card">
      <div class="tot"><span>Anyag</span><span>${Q.fmtFt(sm.mat)}</span></div><div class="tot"><span>Munkadíj</span><span>${Q.fmtFt(sm.lab)}</span></div>
      ${sm.discount ? `<div class="tot"><span>Kedvezmény (${Q.fmtNum(doc.discount)}%)</span><span>−${Q.fmtFt(sm.discount)}</span></div>` : ""}
      <div class="tot"><span>Nettó</span><span>${Q.fmtFt(sm.net)}</span></div><div class="tot"><span>ÁFA ${Q.fmtNum(doc.vat)}%</span><span>${Q.fmtFt(sm.vat)}</span></div>
      <div class="tot big"><span>Bruttó</span><span>${Q.fmtFt(sm.gross)}</span></div></div>
    <button class="btn acc wide" id="pdf">PDF készítése és küldése</button>
    <button class="btn wide" id="save" style="margin-top:8px">Mentés a gépnek (Helyszíni bejegyzések)</button>
    <button class="btn wide" id="reset" style="margin-top:8px">Újrakezdés</button></div>`;
  const hdr = () => {
    q.header = { customer: $("#cu").value.trim(), cust_addr: $("#ca").value.trim(), cust_contact: $("#cc").value.trim() };
    q.discount = Q.num($("#dc").value, 0, 0, 100);
    saveQuote();
  };
  ["#cu", "#ca", "#cc"].forEach((s) => ($(s).onchange = hdr));
  $("#dc").onchange = () => { hdr(); renderQuote(); };
  $$("select[data-r]").forEach((s) => (s.onchange = () => { q.sel[rs[+s.dataset.r].r.label] = s.value || null; saveQuote(); renderQuote(); }));
  $$("tr[data-l]").forEach((tr) => (tr.onclick = () => lineSheet(tr.dataset.l, doc)));
  $("#addl").onclick = () => addLineSheet();
  $("#pdf").onclick = async () => { hdr(); await quotePdf(buildDoc(), true); };
  $("#save").onclick = async () => { hdr(); await saveQuoteItem(buildDoc()); toast("Elmentve – a gépen: Telefon › Helyszíni bejegyzések › Árajánlat átvétele."); };
  $("#reset").onclick = () => { if (confirm("Elölről kezded az ajánlatot?")) { S.quote = null; saveQuote(); renderQuote(); } };
  if ($("#pcb")) $("#pcb").onclick = () => { const d = JSON.parse(JSON.stringify(S.snap.budget)); hdr(); Object.assign(d.header, q.header); quotePdf(d, false); };
}
function lineSheet(id, doc) {
  const [room, key] = id.split("\u0001");
  const ln = doc.lines.find((l) => l.room === room && l.recipe.key === key);
  if (!ln) return;
  sheet(`<h3>${esc(ln.recipe.name)}</h3><p class="mute">${esc(room)}</p>
    <label class="f">Mennyiség (${esc(ln.recipe.unit)})</label><input id="qv" inputmode="decimal" value="${esc(Q.fmtNum(ln.qty, 3))}">
    <div class="row" style="margin-top:14px"><button class="btn danger" id="rm">Törlés</button><button class="btn" id="au">Méretből</button><button class="btn pri" id="ok">Mentés</button></div>`, (box) => {
    const q = S.quote;
    $("#ok", box).onclick = () => {
      const v = numIn($("#qv", box).value);
      if (v === null) return toast("Hibás szám.");
      const ex = (q.extra || []).find((e) => e.room === room && e.key === key);
      if (ex) ex.qty = v; else q.qty[id] = v;
      saveQuote(); closeSheet(); renderQuote();
    };
    $("#au", box).onclick = () => {
      delete q.qty[id];
      const ex = (q.extra || []).find((e) => e.room === room && e.key === key);
      if (ex) ex.qty = null;
      saveQuote(); closeSheet(); renderQuote();
    };
    $("#rm", box).onclick = () => {
      q.extra = (q.extra || []).filter((e) => !(e.room === room && e.key === key));
      if (!q.off.includes(id)) q.off.push(id);
      delete q.qty[id];
      saveQuote(); closeSheet(); renderQuote();
    };
  });
}
function addLineSheet() {
  const rooms = [Q.GENERAL, ...quoteRoomsState().map((x) => x.r.label)];
  const lib = S.snap.lib;
  sheet(`<h3>Tétel hozzáadása</h3>
    <label class="f">Helyiség</label><select id="lr">${rooms.map((r) => `<option>${esc(r)}</option>`).join("")}</select>
    <label class="f">Keresés</label><input id="ls" type="text" placeholder="pl. festés, csempe, gipszkarton">
    <div class="list" id="ll" style="margin-top:10px"></div>`, (box) => {
    const draw = () => {
      const s = $("#ls", box).value.trim().toLowerCase();
      const hits = lib.filter((r) => !s || (r.name + " " + r.trade).toLowerCase().includes(s)).slice(0, 60);
      $("#ll", box).innerHTML = hits.map((r) => `<div class="it" data-k="${esc(r.key)}"><div class="main"><div class="t1">${esc(r.name)}</div>
        <div class="t2">${esc(r.trade)} · ${esc(r.unit)}</div></div></div>`).join("");
      $$("[data-k]", box).forEach((el) => (el.onclick = () => {
        const q = S.quote;
        const room = $("#lr", box).value;
        q.extra = q.extra || [];
        q.extra.push({ room, key: el.dataset.k, qty: null });
        q.off = (q.off || []).filter((x) => x !== room + "\u0001" + el.dataset.k);
        saveQuote(); closeSheet(); renderQuote(); toast("Hozzáadva.");
      }));
    };
    $("#ls", box).oninput = draw;
    draw();
  });
}
async function saveQuoteItem(doc, pdfBlobId) {
  const sm = Q.summary(doc);
  const it = { id: (S.quote && S.quote.itemId) || uid(), kind: "ajanlat", pid: "", x: null, y: null, room: "",
               text: doc.header.customer ? "Megrendelő: " + doc.header.customer : "", status: "nyitott",
               data: { doc, title: `${doc.header.no || "Árajánlat"}${doc.header.customer ? " – " + doc.header.customer : ""}`, gross: sm.gross, net: sm.net,
                       no: doc.header.no || "" },
               photos: [], created: Date.now(), updated: Date.now(), deleted: 0, by: "mobil" };
  if (S.items[it.id]) it.created = S.items[it.id].created;
  if (S.quote) { S.quote.itemId = it.id; saveQuote(); }
  await saveItem(it);
  return it;
}
function openSavedQuote(it) {
  const d = (it.data || {}).doc;
  if (!d) return;
  sheet(`<h3>${esc((it.data || {}).title || "Árajánlat")}</h3><p>Bruttó: <b>${Q.fmtFt((it.data || {}).gross || 0)}</b></p>
    <p class="mute">${fmtDate(it.created)}</p>
    <div class="row"><button class="btn danger" id="del">Törlés</button><button class="btn acc" id="pdf">PDF újra</button></div>`, (box) => {
    $("#pdf", box).onclick = () => { closeSheet(); quotePdf(JSON.parse(JSON.stringify(d)), false); };
    $("#del", box).onclick = async () => { if (confirm("Törlöd ezt az ajánlatot?")) { closeSheet(); await saveItem(Object.assign({}, it, { deleted: 1 })); } };
  });
}
function offerNo() {
  const d = new Date();
  const n = LS.get("offerCounter", {});
  const y = String(d.getFullYear());
  n[y] = (n[y] || 0) + 1;
  LS.set("offerCounter", { [y]: n[y] });
  return `AJ-${y}-M${String(n[y]).padStart(3, "0")}`;
}
async function loadImg(src) {
  const im = new Image();
  im.src = src;
  await im.decode();
  return im;
}
async function companyHeader(doc, title, sub) {
  const c = S.snap.company || {};
  const top = doc.y;
  let lx = doc.x0;
  if (c.logo) {
    try {
      const im = await loadImg(c.logo);
      const k = Math.min(260 / im.width, 130 / im.height);
      doc.image(im, doc.x0, top, im.width * k, im.height * k);
      lx = doc.x0;
      doc.y = top;
    } catch (e) { /* nincs logó */ }
  }
  doc.y = top;
  const W = doc.W;
  doc.text(c.name || "", { x: doc.x0 + W * 0.45, w: W * 0.55, size: 28, bold: true, align: "right" });
  const lines = [c.addr, c.tax ? "Adószám: " + c.tax : "", c.phone ? "Tel.: " + c.phone : "", c.email, c.bank ? "Bankszámla: " + c.bank : "", c.web].filter(Boolean);
  for (const l of lines) doc.text(l, { x: doc.x0 + W * 0.45, w: W * 0.55, size: 20, color: "#5f6368", align: "right" });
  doc.y = Math.max(doc.y, top + 140) + 20;
  doc.line("#1f3a5f", 4);
  doc.gap(26);
  doc.text(title, { size: 46, bold: true, color: "#1f3a5f" });
  if (sub) doc.text(sub, { size: 22, color: "#5f6368" });
  doc.gap(14);
  return lx;
}
async function quotePdf(d, fromDraft) {
  toast("PDF készül…", 8000);
  if (!d.header.no) d.header.no = offerNo();
  d.header.date = d.header.date || Q.today();
  const sm = Q.summary(d);
  const c = S.snap.company || {};
  const doc = new PDF.Doc({ footer: c.name || "Árajánlat" });
  await companyHeader(doc, "ÁRAJÁNLAT", `Szám: ${d.header.no}   ·   Kelt: ${d.header.date}   ·   Érvényes: ${d.header.valid || 30} napig`);
  const W = doc.W, y0 = doc.y;
  doc.text("Megrendelő", { size: 20, bold: true, color: "#5f6368", w: W / 2 - 20 });
  for (const l of [d.header.customer, d.header.cust_addr, d.header.cust_contact].filter(Boolean)) doc.text(l, { size: 24, w: W / 2 - 20 });
  const y1 = doc.y;
  doc.y = y0;
  doc.text("A munkavégzés helye", { x: doc.x0 + W / 2, w: W / 2, size: 20, bold: true, color: "#5f6368" });
  doc.text(d.header.site || d.title || S.snap.name || "", { x: doc.x0 + W / 2, w: W / 2, size: 24 });
  doc.y = Math.max(y1, doc.y) + 24;
  const cols = (a) => [{ t: a[0], w: 0.6, align: "right" }, { t: a[1], w: 4.6 }, { t: a[2], w: 1.5, align: "right" }, { t: a[3], w: 1.6, align: "right" }, { t: a[4], w: 1.8, align: "right" }];
  const head = () => doc.row(cols(["#", "Megnevezés", "Mennyiség", "Egységár", "Összesen"]).map((x) => Object.assign(x, { color: "#fff" })), { fill: "#1f3a5f", bold: true, size: 20 });
  head();
  for (const g of sm.groups) {
    doc.row([{ t: g.name, w: 8.3, bold: true }, { t: Q.fmtFt(g.total), w: 1.8, align: "right", bold: true }], { fill: "#eef2f7", size: 21, onBreak: head });
    for (const r of sm.rows.filter((x) => x.group === g.name))
      doc.row(cols([String(r.n), r.name, `${Q.fmtNum(r.qty)} ${r.unit}`, Q.fmtFt(r.unit_price), Q.fmtFt(r.total)]), { size: 20, onBreak: head });
  }
  doc.gap(20);
  const tot = (a, b, o = {}) => doc.row([{ t: a, w: 6, align: "right", bold: o.bold }, { t: b, w: 2.4, align: "right", bold: o.bold }], { size: o.size || 22, rule: false, pad: 5 });
  tot("Anyagköltség", Q.fmtFt(sm.mat)); tot("Munkadíj", Q.fmtFt(sm.lab));
  if (sm.discount) tot(`Kedvezmény (${Q.fmtNum(d.discount)}%)`, "−" + Q.fmtFt(sm.discount));
  tot("Nettó összesen", Q.fmtFt(sm.net), { bold: true }); tot(`ÁFA (${Q.fmtNum(d.vat)}%)`, Q.fmtFt(sm.vat));
  doc.ensure(60); doc.line("#1f3a5f", 3); doc.gap(6);
  tot("Bruttó végösszeg", Q.fmtFt(sm.gross), { bold: true, size: 30 });
  doc.gap(26);
  for (const [t, v] of [["Fizetési feltételek", d.header.pay], ["Teljesítési határidő", d.header.deadline], ["Jótállás", d.header.warranty], ["Megjegyzés", d.header.note]]) {
    if (!v) continue;
    doc.ensure(70);
    doc.text(t, { size: 20, bold: true, color: "#5f6368" });
    doc.text(v, { size: 21 });
    doc.gap(10);
  }
  doc.gap(50); doc.ensure(120);
  doc.text("…………………………………………", { x: doc.x0 + W * 0.55, w: W * 0.45, size: 22, align: "center" });
  doc.text(c.name || "Ajánlattevő", { x: doc.x0 + W * 0.55, w: W * 0.45, size: 20, align: "center", color: "#5f6368" });
  const pdf = await doc.toPdf(`Arajanlat ${d.header.no}`);
  const name = `Árajánlat ${d.header.no}${d.header.customer ? " - " + d.header.customer : ""}.pdf`.replace(/[\\/:*?"<>|]/g, "-");
  if (fromDraft) { S.quote.header.no = d.header.no; await saveQuoteItem(d); }
  await shareFile(pdf, name, `Árajánlat – ${S.snap.name}`);
}

// ------------------------------------------------------------------ hibalista PDF (fotókkal és alaprajz-részlettel)
async function defectPdf() {
  const its = Object.values(S.items).filter((it) => !it.deleted && ["hiba", "feladat", "jegyzet", "foto", "meres"].includes(it.kind));
  if (!its.length) return toast("Nincs bejegyzés.");
  const onlyOpen = confirm("Csak a nyitott hibák és feladatok kerüljenek bele?\n(Mégse: minden bejegyzés.)");
  let list = onlyOpen ? its.filter((it) => (it.kind === "hiba" || it.kind === "feladat") && it.status !== "kesz") : its;
  if (!list.length) return toast("Nincs nyitott hiba vagy feladat.");
  list.sort((a, b) => (a.status === "kesz") - (b.status === "kesz") || (a.room || "").localeCompare(b.room || "", "hu") || a.created - b.created);
  toast("PDF készül…", 15000);
  const c = S.snap.company || {};
  const doc = new PDF.Doc({ footer: `${S.snap.name} – hibalista` });
  await companyHeader(doc, onlyOpen ? "HIBALISTA" : "HELYSZÍNI BEJEGYZÉSEK", `${S.snap.name}   ·   ${fmtDate(Date.now())}   ·   ${list.length} tétel`);
  const pageImgs = {};
  const W = doc.W;
  let n = 0;
  for (const it of list) {
    n++;
    const hasPlan = it.x !== null && it.x !== undefined && S.snap.pages.find((p) => p.pid === it.pid);
    const need = 90 + (it.photos.length || hasPlan ? 330 : 0);
    doc.ensure(need);
    const y0 = doc.y;
    const done = it.status === "kesz";
    doc.text(`${n}. ${KIND[it.kind].t}${it.room ? " – " + it.room : ""}${done ? "   ✓ KÉSZ" : ""}`, { size: 26, bold: true, color: done ? "#188038" : it.kind === "hiba" ? "#c5221f" : "#202124" });
    doc.text(itemDesc(it) || "(nincs leírás)", { size: 22 });
    doc.text(`Felvéve: ${fmtDate(it.created)}`, { size: 18, color: "#80868b" });
    doc.gap(8);
    let x = doc.x0;
    const ph = 300, yImg = doc.y;
    if (hasPlan) {
      const pg = S.snap.pages.find((p) => p.pid === it.pid);
      try {
        if (!pageImgs[pg.pid]) pageImgs[pg.pid] = await loadImg(await blobUrl(pg.img));
        const im = pageImgs[pg.pid];
        const cw = Math.min(im.width, 520), chh = Math.min(im.height, 390);
        const sx = Math.max(0, Math.min(im.width - cw, it.x * im.width - cw / 2)), sy = Math.max(0, Math.min(im.height - chh, it.y * im.height - chh / 2));
        const dw = ph * cw / chh;
        doc.g.drawImage(im, sx, sy, cw, chh, x, yImg, dw, ph);
        const px = x + (it.x * im.width - sx) * dw / cw, py = yImg + (it.y * im.height - sy) * ph / chh;
        doc.g.strokeStyle = "#d93025"; doc.g.lineWidth = 6; doc.g.beginPath(); doc.g.arc(px, py, 22, 0, 7); doc.g.stroke();
        doc.g.strokeStyle = "#bdc1c6"; doc.g.lineWidth = 2; doc.g.strokeRect(x, yImg, dw, ph);
        x += dw + 16;
      } catch (e) { /* kép nélkül */ }
    }
    for (const p of it.photos) {
      if (x > doc.x0 + W - 150) break;
      try {
        const im = await loadImg(await blobUrl(p));
        let dw = ph * im.width / im.height;
        if (x + dw > doc.x0 + W) dw = doc.x0 + W - x;
        const dh = Math.min(ph, dw * im.height / im.width);
        doc.image(im, x, yImg, dw, dh);
        x += dw + 16;
      } catch (e) { /* hiányzó fotó */ }
    }
    if (x > doc.x0) doc.y = yImg + ph;
    doc.gap(18); doc.line(); doc.gap(18);
    if (doc.y < y0) doc.y = doc.y;   // új lapra került
  }
  const pdf = await doc.toPdf("Hibalista");
  await shareFile(pdf, `Hibalista - ${S.snap.name}.pdf`.replace(/[\\/:*?"<>|]/g, "-"), `Hibalista – ${S.snap.name}`);
}

// ------------------------------------------------------------------ anyaglista
function renderMats() {
  const has = S.quote && Object.keys(S.quote).length;
  const doc = buildDoc.call(null, S.quote || (S.quote = { sel: {}, header: {}, discount: 0, qty: {}, off: [], extra: [] }));
  const E = LS.get("matsed:" + S.proj.id, { q: {}, off: {}, extra: [], note: "", to: "" });   // a kiküldés előtti pontosítás
  const mats = Q.materials(doc).filter((m) => !E.off[m.key + "|" + m.unit]).map((m) => {
    const k = m.key + "|" + m.unit, q = E.q[k];
    if (q === undefined) return m;
    return m.packs !== null ? { ...m, packs: q, edited: true } : { ...m, buy: q, edited: true };
  }).concat(E.extra.map((x, i) => ({ key: "x" + i, unit: x.unit || "db", name: x.name, packs: null, buy: x.qty, qty: x.qty, cost: 0, rooms: ["kézzel hozzáadva"], extra: i })));
  const got = LS.get("got:" + S.proj.id, {});
  const done = mats.filter((m) => got[m.key + "|" + m.unit]).length;
  $("#main").innerHTML = `<div class="pad">
    <h2>Anyaglista vásárláshoz</h2>
    <p class="mute">${has ? "Az Ajánlat fülön választott helyiségekből és sablonokból" : "Minden helyiség a javasolt sablonnal (az Ajánlat fülön módosítható)"}, a helyszíni mérésekkel. Egész kiszerelésre kerekítve, veszteséggel.</p>
    <p><b>${done} / ${mats.length}</b> megvéve</p>
    <div class="list">${mats.map((m) => {
      const k = m.key + "|" + m.unit, on = !!got[k];
      return `<div class="it ${on ? "done" : ""}" data-k="${esc(k)}"><span class="check ${on ? "on" : ""}">✓</span><div class="main">
        <div class="t1">${esc(m.name)}</div>
        <div class="t2"><b>${m.packs !== null ? `${m.packs} ${esc(m.pack_name || "kiszerelés")}` : `${Q.fmtNum(m.buy)} ${esc(m.unit)}`}</b>
        ${m.packs !== null && !m.edited ? ` (${Q.fmtNum(m.buy)} ${esc(m.unit)}; kell ${Q.fmtNum(m.qty)})` : ""}${m.edited ? " · <b>módosítva</b>" : ""}${m.price && !m.edited ? ` · kb. ${Q.fmtFt(m.cost)}` : ""}</div>
        <div class="t2">${esc(m.rooms.join(", "))}</div></div></div>`;
    }).join("") || `<div class="empty">Nincs anyag – válassz sablont az Ajánlat fülön.</div>`}</div>
    ${mats.length ? `<div class="card"><div class="tot big"><span>Becsült anyagköltség</span><span>${Q.fmtFt(mats.reduce((s, m) => s + m.cost, 0))}</span></div></div>
    <button class="btn wide" id="ed">✎ Lista pontosítása kiküldés előtt</button>
    ${E.note ? `<p class="mute">Megjegyzés: ${esc(E.note)}</p>` : ""}
    ${PM().send_mats ? `<button class="btn acc wide" id="sh" style="margin-top:8px">Lista kiküldése (üzenet, e-mail)</button>`
      : `<p class="mute">Az anyaglistát az építésvezető vagy a projektvezető küldheti ki (műszaki előkészítő csak külön engedéllyel).</p>`}
    <button class="btn wide" id="clr" style="margin-top:8px">Pipák törlése</button>` : ""}</div>`;
  $$(".it[data-k]").forEach((el) => (el.onclick = () => { got[el.dataset.k] = !got[el.dataset.k]; LS.set("got:" + S.proj.id, got); renderMats(); }));
  if ($("#sh")) $("#sh").onclick = () => {
    const t = `Anyaglista – ${S.snap.name}${E.to ? "\nCímzett: " + E.to : ""}\n\n` + mats.map((m) => `${got[m.key + "|" + m.unit] ? "✓" : "☐"} ${m.name}: ${m.packs !== null ? `${m.packs} ${m.pack_name || "kiszerelés"} (${Q.fmtNum(m.buy)} ${m.unit})` : `${Q.fmtNum(m.buy)} ${m.unit}`}`).join("\n") + (E.note ? `\n\nMegjegyzés: ${E.note}` : "");
    shareText(t, "Anyaglista");
  };
  if ($("#clr")) $("#clr").onclick = () => { LS.set("got:" + S.proj.id, {}); renderMats(); };
  if ($("#ed")) $("#ed").onclick = () => matsEdit(Q.materials(doc), E);
}
function matsEdit(all, E) {
  sheet(`<h3>Anyaglista pontosítása</h3><p class="mute">Írd át a mennyiséget, vedd ki a felesleges tételt, vagy adj hozzá újat. A számított érték marad, ha üresen hagyod.</p>
    <div class="list">${all.map((m) => { const k = m.key + "|" + m.unit, off = !!E.off[k];
      return `<div class="it" data-k="${esc(k)}"><div class="main"><div class="t1" style="${off ? "text-decoration:line-through" : ""}">${esc(m.name)}</div>
        <div class="row" style="margin-top:6px"><input data-q inputmode="decimal" placeholder="${esc(Q.fmtNum(m.packs !== null ? m.packs : m.buy))}" value="${E.q[k] === undefined ? "" : esc(Q.fmtNum(E.q[k]))}">
        <span style="flex:none">${esc(m.packs !== null ? m.pack_name || "kiszerelés" : m.unit)}</span><button class="btn" data-off style="flex:none">${off ? "Vissza" : "Kivesz"}</button></div></div></div>`; }).join("")}
      ${E.extra.map((x, i) => `<div class="it"><div class="main"><div class="t1">${esc(x.name)}</div><div class="t2">${esc(Q.fmtNum(x.qty))} ${esc(x.unit)}</div></div><button class="btn danger" data-xd="${i}" style="flex:none">×</button></div>`).join("")}</div>
    <h3>Új tétel</h3><div class="row"><input id="xn" type="text" placeholder="megnevezés"><input id="xq" inputmode="decimal" placeholder="menny." style="max-width:80px"><input id="xu" type="text" placeholder="egység" style="max-width:70px"></div>
    <button class="btn wide" id="xa" style="margin-top:8px">+ Hozzáadás</button>
    <label class="f">Címzett (pl. beszállító, telep)</label><input id="to" type="text" value="${esc(E.to)}">
    <label class="f">Megjegyzés a listához</label><textarea id="nt">${esc(E.note)}</textarea>
    <div class="row" style="margin-top:12px"><button class="btn" id="rs">Alaphelyzet</button><button class="btn pri" id="ok">Kész</button></div>`, (box) => {
    const grab = () => {
      $$(".it[data-k]", box).forEach((el) => { const v = numIn($("[data-q]", el).value); if (Number.isFinite(v)) E.q[el.dataset.k] = v; else delete E.q[el.dataset.k]; });
      E.to = $("#to", box).value.trim(); E.note = $("#nt", box).value.trim();
    };
    const save = () => LS.set("matsed:" + S.proj.id, E);
    const again = () => { save(); closeSheet(); matsEdit(all, E); };
    $$("[data-off]", box).forEach((b) => (b.onclick = () => { grab(); const k = b.closest("[data-k]").dataset.k; if (E.off[k]) delete E.off[k]; else E.off[k] = true; again(); }));
    $$("[data-xd]", box).forEach((b) => (b.onclick = () => { grab(); E.extra.splice(+b.dataset.xd, 1); again(); }));
    $("#xa", box).onclick = () => {
      grab();
      const n = $("#xn", box).value.trim(), q = numIn($("#xq", box).value);
      if (!n || !Number.isFinite(q)) return toast("Add meg a megnevezést és a mennyiséget.");
      E.extra.push({ name: n, qty: q, unit: $("#xu", box).value.trim() || "db" }); again();
    };
    $("#rs", box).onclick = () => { if (!confirm("Minden módosítást elvetsz a listán?")) return; LS.set("matsed:" + S.proj.id, { q: {}, off: {}, extra: [], note: "", to: "" }); closeSheet(); renderMats(); };
    $("#ok", box).onclick = () => { grab(); save(); closeSheet(); renderMats(); };
  });
}

// ------------------------------------------------------------------ indulás
if (!NATIVE && "serviceWorker" in navigator) navigator.serviceWorker.register("sw.js", { scope: "./" }).catch(() => {});
if (NATIVE) {
  // a telefon „vissza” gombja: előbb a felugró lap / fotó záródik, majd a projektlista, végül kilép
  NP.App.addListener("backButton", () => {
    if ($(".viewer")) return $(".viewer").remove();
    if (!$("#sheet").hidden) return closeSheet();
    if (S.proj) return renderProjects();
    NP.App.exitApp();
  });
}
function verNewer(a, b) {
  const pa = String(a).split(".").map(Number), pb = String(b).split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
  return false;
}
// ------------------------------------------------------------------ 1.2: rajzverziók (rajz a tervre, jóváhagyás, kiadott változatok)
// A tervező / építésvezető a tervre rajzol (szabadkézi vonal, felirat), és jóváhagyásra küldi. A tervezőét a projektvezető,
// az építésvezetőét a tervező, a projektvezető vagy a műszaki ellenőr hagyja jóvá. A jóváhagyott rajz kiadott változat:
// mindenkinél megjelenik a terven (narancs réteg). A tervező gépről küldött tervváltozata is itt bírálható el.
const REV_ST = { jovahagyasra: ["jóváhagyásra vár", "#e37400"], jovahagyva: ["kiadva", "#188038"], elutasitva: ["elutasítva", "#d93025"], visszavont: ["visszavonva", "#9aa0a6"] };
const DRAW_COLS = ["#e8710a", "#d93025", "#1a73e8", "#188038"];
async function loadRevs(quiet) {
  if (!S.proj) return;
  const pid = S.proj.id;
  try {
    const j = await api("revs", { project: pid });
    if (!S.proj || S.proj.id !== pid) return;
    const old = JSON.stringify(S.revs || []);
    S.revs = j.revs; S.revVer = j.version; LS.set("revs:" + pid, { revs: j.revs, version: j.version });
    if (old !== JSON.stringify(j.revs)) { if (S.tab === "revs" && $("#sheet").hidden) renderRevs(); else if (S.tab === "plan") renderPlanOverlay(); }
  } catch (e) { if (!quiet) toast("Rajzverziók: " + e.message); }
}
function revSvg(rev, pg, k, preview) {
  const d = rev.data || {}, W = pg.w, H = pg.h;
  let h = "";
  for (const s of d.strokes || []) {
    if (s.pid !== pg.pid) continue;
    h += `<polyline points="${s.pts.map((p) => `${p[0] * W},${p[1] * H}`).join(" ")}" fill="none" stroke="${s.c}" stroke-width="${(s.w || 3) * (preview ? 1.4 : 1) * k}" stroke-linecap="round" stroke-linejoin="round" opacity="${preview ? 1 : 0.85}"${preview ? ` stroke-dasharray="${8 * k} ${4 * k}"` : ""}/>`;
  }
  for (const t of d.texts || []) {
    if (t.pid !== pg.pid) continue;
    h += `<text x="${t.x * W}" y="${t.y * H}" font-size="${15 * k}" fill="${t.c}" font-weight="700" paint-order="stroke" stroke="#fff" stroke-width="${4 * k}">${esc(t.t)}</text>`;
  }
  return h;
}
function revOverlay(pg, k) {
  // a kiadott rajzok (réteg), az előnézet és a most készülő rajz
  let h = "";
  if (S.revLayer !== false) for (const r of S.revs || []) if (r.status === "jovahagyva" && r.kind === "rajz" && (!S.prev || S.prev.id !== r.id)) h += revSvg(r, pg, k);
  if (S.prev && S.prev.kind === "rajz") h += revSvg(S.prev, pg, k, true);
  if (S.draw) h += revSvg({ data: S.draw }, pg, k) + (S.stroke ? revSvg({ data: { strokes: [S.stroke] } }, pg, k) : "");
  return h;
}
function drawBar() {
  const D = S.draw;
  return `<div class="plan-bar draw-bar">
    <button class="btn ${D.tool === "pen" ? "pri" : ""}" id="dpen">✎</button>
    <button class="btn ${D.tool === "text" ? "pri" : ""}" id="dtxt">T</button>
    <button class="btn" id="dcol"><span style="display:inline-block;width:16px;height:16px;border-radius:50%;background:${D.c}"></span></button>
    <button class="btn" id="dundo">↶</button>
    <button class="btn" id="dno">Mégse</button>
    <button class="btn acc" id="dok">Kész</button></div>`;
}
function bindDrawBar() {
  const D = S.draw;
  $("#dpen").onclick = () => { D.tool = "pen"; renderPlan(); };
  $("#dtxt").onclick = () => { D.tool = "text"; renderPlan(); toast("Koppints oda, ahová a feliratot írnád."); };
  $("#dcol").onclick = () => { D.c = DRAW_COLS[(DRAW_COLS.indexOf(D.c) + 1) % DRAW_COLS.length]; renderPlan(); };
  $("#dundo").onclick = () => {
    const last = D.order.pop();
    if (last) D[last].pop();
    renderPlanOverlay();
  };
  $("#dno").onclick = () => {
    if ((D.strokes.length || D.texts.length) && !confirm("Eldobod a rajzot?")) return;
    S.draw = null; renderPlan();
  };
  $("#dok").onclick = () => submitDrawing();
}
function startDraw() {
  if (!PM().rev_draw) return toast("A te szereped nem rajzolhat a tervre.");
  S.prev = null; S.mm = false;
  S.draw = { strokes: [], texts: [], order: [], tool: "pen", c: DRAW_COLS[0] };
  S.tab = "plan"; renderTab();
  toast("Rajzolj egy ujjal a tervre (két ujjal nagyítasz). „T”: felirat. Végül „Kész”.", 5000);
}
function drawTextAt(pg, ix, iy) {
  sheet(`<h3>Felirat a tervre</h3><textarea id="dt" rows="3" placeholder="pl. ide kerül az új ajtó (90/210)"></textarea>
    <div class="row"><button class="btn" id="x">Mégse</button><button class="btn pri" id="ok">Felírom</button></div>`, (box) => {
    $("#dt", box).focus();
    $("#x", box).onclick = closeSheet;
    $("#ok", box).onclick = () => {
      const t = $("#dt", box).value.trim();
      if (t) { S.draw.texts.push({ pid: pg.pid, x: Math.round(ix / pg.w * 1e5) / 1e5, y: Math.round(iy / pg.h * 1e5) / 1e5, t, c: S.draw.c }); S.draw.order.push("texts"); }
      closeSheet(); renderPlanOverlay();
    };
  });
}
function submitDrawing() {
  const D = S.draw;
  if (!D.strokes.length && !D.texts.length) return toast("Még nem rajzoltál semmit.");
  const pv = ROLE() === "pv";
  const who = ROLE() === "tervezo" ? "A projektvezető hagyja jóvá." : ROLE() === "ev" ? "A tervező, a projektvezető vagy a műszaki ellenőr hagyja jóvá." : "Projektvezetőként azonnal kiadott változat lesz.";
  sheet(`<h3>${pv ? "Kiadás új változatként" : "Beküldés jóváhagyásra"}</h3>
    <label>Rövid cím</label><input id="rt" placeholder="pl. Konyha – falnyílás áthelyezése">
    <label>Megjegyzés (nem kötelező)</label><textarea id="rn" rows="3"></textarea>
    <p class="mute">${who}</p>
    <div class="row"><button class="btn" id="x">Vissza</button><button class="btn pri" id="ok">${pv ? "Kiadom" : "Beküldöm"}</button></div>`, (box) => {
    $("#x", box).onclick = closeSheet;
    $("#ok", box).onclick = async () => {
      const title = $("#rt", box).value.trim();
      if (!title) return $("#rt", box).focus();
      $("#ok", box).disabled = true;
      try {
        const j = await api("rev_save", { project: S.proj.id, rev: { id: uid(), kind: "rajz", title, note: $("#rn", box).value.trim(), data: { strokes: D.strokes, texts: D.texts } } });
        closeSheet(); S.draw = null;
        toast(j.pending ? "Beküldve jóváhagyásra – értesítést kapsz a döntésről." : `Kiadva: ${j.rev.version}. változat.`, 4500);
        await loadRevs(true); renderPlan();
      } catch (e) { $("#ok", box).disabled = false; toast(e.message + (navigator.onLine ? "" : " (nincs internet – próbáld újra később)"), 5000); }
    };
  });
}
async function previewRev(rev) {
  closeSheet();
  if (rev.kind === "terv") {
    try {
      const sb = await getBlob(rev.snap);
      S.snapOrig = S.snapOrig || S.snap;
      S.snap = JSON.parse(await sb.text());
      if (S.page >= S.snap.pages.length) S.page = 0;
    } catch (e) { return toast("A tervváltozat nem tölthető le: " + e.message); }
  } else if (S.snapOrig) { S.snap = S.snapOrig; S.snapOrig = null; }
  S.prev = rev; S.draw = null; S.tab = "plan"; renderTab();
  if (rev.kind === "rajz") {
    const pg = S.snap.pages.findIndex((p) => (rev.data.strokes || []).concat(rev.data.texts || []).some((s) => s.pid === p.pid));
    if (pg >= 0 && pg !== S.page) { S.page = pg; renderPlan(); }
  }
}
function closePreview() {
  if (S.snapOrig) { S.snap = S.snapOrig; S.snapOrig = null; if (S.page >= S.snap.pages.length) S.page = 0; }
  S.prev = null; renderTab();
}
function prevBanner() {
  const r = S.prev;
  return `<div class="prev-bar"><div><b>Előnézet:</b> ${esc(r.title)} <span class="mute">· ${esc(r.role_name)} · ${esc(REV_ST[r.status] ? REV_ST[r.status][0] : r.status)}</span></div>
    <div class="row">${r.can_approve ? `<button class="btn" id="pno">Elutasítom</button><button class="btn pri" id="pok">Jóváhagyom</button>` : ""}<button class="btn" id="pcl">Bezár</button></div></div>`;
}
function bindPrevBanner() {
  if (!$("#pcl")) return;
  $("#pcl").onclick = closePreview;
  if ($("#pok")) $("#pok").onclick = () => decideRev(S.prev, true);
  if ($("#pno")) $("#pno").onclick = () => decideRev(S.prev, false);
}
function decideRev(rev, ok) {
  sheet(`<h3>${ok ? "Jóváhagyás és kiadás" : "Elutasítás"}</h3><p><b>${esc(rev.title)}</b> <span class="mute">· ${esc(rev.by)} (${esc(rev.role_name)})</span></p>
    <p class="mute">${ok ? (rev.kind === "terv" ? "A tervváltozat lesz mindenkinél az aktuális terv." : "A rajz kiadott változatként mindenkinél megjelenik a terven.") : "A szerző értesítést kap az indoklással."}</p>
    <label>${ok ? "Megjegyzés (nem kötelező)" : "Indoklás"}</label><textarea id="dn" rows="3"></textarea>
    <div class="row"><button class="btn" id="x">Mégse</button><button class="btn ${ok ? "pri" : "danger"}" id="ok">${ok ? "Jóváhagyom" : "Elutasítom"}</button></div>`, (box) => {
    $("#x", box).onclick = closeSheet;
    $("#ok", box).onclick = async () => {
      $("#ok", box).disabled = true;
      try {
        const j = await api("rev_decide", { project: S.proj.id, id: rev.id, approve: ok, note: $("#dn", box).value.trim() });
        closeSheet();
        toast(ok ? `Jóváhagyva – ${j.rev.version}. kiadott változat.` : "Elutasítva.", 4000);
        const wasPlan = rev.kind === "terv" && ok;
        if (S.prev && S.prev.id === rev.id) { S.snapOrig = null; S.prev = null; }
        await loadRevs(true);
        if (wasPlan) return openProject(S.projects ? (S.projects.find((p) => p.id === S.proj.id) || S.proj) : S.proj);
        renderTab();
      } catch (e) { $("#ok", box).disabled = false; toast(e.message, 5000); }
    };
  });
}
function revCard(r) {
  const st = REV_ST[r.status] || [r.status, "#5f6368"];
  return `<div class="card rev" data-rev="${esc(r.id)}">
    <div class="t1"><b>${esc(r.title)}</b>${r.version ? ` <span class="mute">· ${r.version}. változat</span>` : ""}</div>
    <div class="t2">${r.kind === "terv" ? "📄 Tervváltozat (a gépről)" : "✎ Rajz a tervre"} · ${esc(r.role_name)} · ${esc(r.mine ? "te" : r.by)}</div>
    <div class="t2"><span class="pill" style="background:${st[1]}">${esc(st[0])}</span> ${fmtDate(r.created)}${r.decided_by ? ` · döntött: ${esc(r.decided_by)}` : ""}</div>
    ${r.note ? `<div class="t2">${esc(r.note)}</div>` : ""}${r.decision ? `<div class="t2"><i>„${esc(r.decision)}”</i></div>` : ""}
    ${(r.comments || []).map((c) => `<div class="t2 cm"><b>${esc(c.by)}</b> (${esc(ROLE_NAMES[c.role] || c.role)}): ${esc(c.text)}</div>`).join("")}
    <div class="row" style="margin-top:8px;flex-wrap:wrap"><button class="btn" data-rv="${esc(r.id)}">Megnézem</button>
      ${r.can_approve ? `<button class="btn pri" data-ok="${esc(r.id)}">Jóváhagyom</button><button class="btn danger" data-no="${esc(r.id)}">Elutasítom</button>` : ""}
      <button class="btn" data-cm="${esc(r.id)}">💬</button>
      ${r.mine && r.status === "jovahagyasra" ? `<button class="btn" data-wd="${esc(r.id)}">Visszavonom</button>` : ""}</div></div>`;
}
function renderRevs() {
  const F = { todo: ["Teendőm", (r) => r.can_approve], wait: ["Jóváhagyásra vár", (r) => r.status === "jovahagyasra"],
              out: ["Kiadott", (r) => r.status === "jovahagyva"], mine: ["Sajátom", (r) => r.mine], all: ["Mind", () => true] };
  const revs = S.revs || [];
  if (!S.revF) S.revF = revs.some((r) => r.can_approve) ? "todo" : "all";
  const list = revs.filter(F[S.revF][1]);
  $("#main").innerHTML = `<div class="pad">
    <h2>Rajzverziók <span class="mute">· ${S.revVer ? `kiadva: ${S.revVer}. változat` : "még nincs kiadott változat"}</span></h2>
    <div class="chips">${Object.entries(F).map(([k, v]) => `<button class="chip ${k === S.revF ? "on" : ""}" data-f="${k}">${v[0]}${k === "todo" ? ` (${revs.filter(v[1]).length})` : ""}</button>`).join("")}</div>
    <div class="row" style="margin-bottom:12px">${PM().rev_draw ? `<button class="btn pri" id="nrev">✎ Rajz a tervre</button>` : ""}<button class="btn" id="rrl">↻ Frissítés</button>
      <button class="btn" id="rlay">Kiadott réteg ${S.revLayer !== false ? "✓" : "✗"}</button></div>
    <div class="list">${list.map(revCard).join("") || `<div class="empty">Nincs ilyen rajzverzió.${PM().rev_draw ? "<br>A „Rajz a tervre” gombbal javasolhatsz módosítást." : ""}</div>`}</div>
    ${ROLE() === "tervezo" ? `<p class="mute">Teljes tervváltozatot a gépi programból küldhetsz: Fájl fül > Telefon (helyszín) > Küldés a telefonra – a projektvezető jóváhagyása után frissül mindenkinél.</p>` : ""}</div>`;
  $$(".chip").forEach((c) => (c.onclick = () => { S.revF = c.dataset.f; renderRevs(); }));
  if ($("#nrev")) $("#nrev").onclick = startDraw;
  $("#rrl").onclick = () => loadRevs(false).then(renderRevs);
  $("#rlay").onclick = () => { S.revLayer = S.revLayer === false; LS.set("revLayer", S.revLayer); renderRevs(); };
  const by = (id) => revs.find((r) => r.id === id);
  $$("[data-rv]").forEach((b) => (b.onclick = () => previewRev(by(b.dataset.rv))));
  $$("[data-ok]").forEach((b) => (b.onclick = () => decideRev(by(b.dataset.ok), true)));
  $$("[data-no]").forEach((b) => (b.onclick = () => decideRev(by(b.dataset.no), false)));
  $$("[data-wd]").forEach((b) => (b.onclick = async () => {
    if (!confirm("Visszavonod ezt a verziót?")) return;
    try { await api("rev_save", { project: S.proj.id, id: b.dataset.wd, withdraw: true }); toast("Visszavonva."); await loadRevs(true); renderRevs(); }
    catch (e) { toast(e.message); }
  }));
  $$("[data-cm]").forEach((b) => (b.onclick = () => {
    const r = by(b.dataset.cm);
    sheet(`<h3>Megjegyzés – ${esc(r.title)}</h3><textarea id="ct" rows="4"></textarea>
      <div class="row"><button class="btn" id="x">Mégse</button><button class="btn pri" id="ok">Küldés</button></div>`, (box) => {
      $("#ct", box).focus();
      $("#x", box).onclick = closeSheet;
      $("#ok", box).onclick = async () => {
        const text = $("#ct", box).value.trim();
        if (!text) return;
        try { await api("rev_comment", { project: S.proj.id, id: r.id, text }); closeSheet(); toast("Elküldve."); await loadRevs(true); renderRevs(); }
        catch (e) { toast(e.message); }
      };
    });
  }));
}

async function checkUpdate() {
  // az Android-alkalmazás magától nem frissül: ha a szerver újabbat jelez, felajánljuk a letöltést
  if (!NATIVE || !navigator.onLine) return;
  try {
    const j = await (await fetch(BASE + "/api/ping")).json();
    const a = j.app || {};
    if (a.version && a.apk && verNewer(a.version, VERSION) && LS.get("skipVer", "") !== a.version) {
      sheet(`<h3>Új változat: ${esc(a.version)}</h3><p>Elérhető a telefonos alkalmazás újabb változata. A letöltés után nyisd meg a fájlt, és telepítsd (a régi adatok megmaradnak).</p>
        <div class="row"><button class="btn" id="later">Később</button><button class="btn pri" id="dl">Letöltés</button></div>`, (box) => {
        $("#later", box).onclick = () => { LS.set("skipVer", a.version); closeSheet(); };
        $("#dl", box).onclick = () => { closeSheet(); window.location.href = a.apk; };
      });
    }
  } catch (e) { /* nincs net */ }
}
setTimeout(checkUpdate, 3000);
syncBadge();
if (S.cred) renderProjects(); else renderLogin();
