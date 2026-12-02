// Irodai Segédmunkás mobil – árajánlat és anyaglista (a gépi budget.py számításának pontos átirata).
// A tételek (receptek) a gépről jönnek a pillanatképben, már a cég áraival és óradíjaival; itt csak számolunk.
"use strict";
const Q = (() => {
  const GENERAL = "Általános";
  const DOOR_W = 0.9, DOOR_H = 2.1, DEFAULT_H = 2.7;

  function num(v, dflt = 0, lo = null, hi = null) {
    const x = parseFloat(String(v == null ? "" : v).replace(",", ".").replace(/[\s ]/g, ""));
    if (!Number.isFinite(x) || (lo !== null && x < lo) || (hi !== null && x > hi)) return dflt;
    return x;
  }
  function groupThousands(s) {
    return s.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  }
  function fmtNum(v, nd = 2) {
    const neg = v < 0;
    let [i, d] = Math.abs(v).toFixed(nd).split(".");
    let s = groupThousands(i) + (d ? "," + d : "");
    if (nd && s.includes(",")) s = s.replace(/0+$/, "").replace(/,$/, "");
    return (neg && s !== "0" ? "-" : "") + s;
  }
  function fmtFt(v) {
    const r = Math.round(v);
    return (r < 0 ? "-" : "") + groupThousands(String(Math.abs(r))) + " Ft";
  }

  function roomMetrics(r) {
    const h = r.h === undefined || r.h === null || r.h === "" ? DEFAULT_H : num(r.h, DEFAULT_H, 0.5, 20);
    const floor = num(r.floor, 0, 0, 1e6), per = num(r.per, 0, 0, 1e5), oa = num(r.open_area, 0, 0, 1e5);
    let wall = r.wall === undefined || r.wall === null || r.wall === "" ? Math.max(0, per * h - oa) : num(r.wall, 0, 0, 1e6);
    const o = { name: String(r.name || "Helyiség").trim().slice(0, 80) || "Helyiség", floor, per, h, wall,
                doors: Math.trunc(num(r.doors, 0, 0, 999)), windows: Math.trunc(num(r.windows, 0, 0, 999)), open_area: oa,
                src: r.src || "" };
    if (r.cnt && typeof r.cnt === "object") o.cnt = { ...r.cnt };
    return o;
  }

  function baseQty(rec, room) {
    const b = rec.base;
    if (b === "manual") return Number(rec.dq === undefined ? 1 : rec.dq) || 0;
    if (b === "job" || b === "room") return 1;
    if (!room) return 0;
    if (b === "sym") return (rec.sym || []).reduce((s, k) => s + ((room.cnt || {})[k] || 0), 0);
    if (b === "floor" || b === "ceil") return room.floor;
    if (b === "wall") return room.wall;
    if (b === "per") return room.per;
    if (b === "per_net") return Math.max(0, room.per - room.doors * DOOR_W);
    if (b === "doors") return room.doors;
    if (b === "windows") return room.windows;
    if (b === "open_n") return room.doors + room.windows;
    if (b === "wall_tile") {
      const hg = Math.min(Number(rec.hgt === undefined ? 2.1 : rec.hgt), room.h);
      return Math.max(0, room.per * hg - room.doors * DOOR_W * Math.min(hg, DOOR_H));
    }
    return 0;
  }
  const r3 = (x) => Math.round(x * 1000) / 1000;

  function newDoc(rooms, title, cfg) {
    const c = cfg || {};
    return { version: 1, title: title || "", rooms: (rooms || []).map(roomMetrics), lines: [], nid: 1,
             vat: num(c.vat, 27, 0, 100), mk_mat: num(c.mk_mat, 0, 0, 1000), mk_lab: num(c.mk_lab, 0, 0, 1000), discount: 0,
             group: "room",
             header: { customer: "", cust_addr: "", cust_contact: "", site: title || "", no: "", date: today(), valid: 30,
                       note: c.note || "", pay: c.pay || "", deadline: "", warranty: c.warranty || "" },
             rates: { ...(c.rates || {}) } };
  }
  function today() {
    const d = new Date();
    return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, "0")}.${String(d.getDate()).padStart(2, "0")}.`;
  }
  const getRoom = (doc, n) => doc.rooms.find((r) => r.name === n) || null;

  function addLine(doc, rec, roomName) {
    rec = JSON.parse(JSON.stringify(rec));
    if (rec.base === "job" || !roomName) roomName = GENERAL;
    const ex = doc.lines.find((l) => l.room === roomName && l.recipe.key === rec.key);
    if (ex) return ex;
    const ln = { id: doc.nid, room: roomName, recipe: rec, qty: r3(baseQty(rec, getRoom(doc, roomName))),
                 auto: rec.base !== "manual", note: "" };
    doc.nid += 1;
    doc.lines.push(ln);
    return ln;
  }
  function apply(doc, lib, keys, roomNames) {
    const n0 = doc.lines.length;
    for (const k of keys) {
      const rec = lib.find((r) => r.key === k);
      if (!rec) continue;
      if (rec.base === "job") { addLine(doc, rec, GENERAL); continue; }
      for (const rn of (roomNames && roomNames.length ? roomNames : [GENERAL])) addLine(doc, rec, rn);
    }
    return doc.lines.length - n0;
  }
  function removeLines(doc, pred) {
    doc.lines = doc.lines.filter((l) => !pred(l));
  }
  function setQty(doc, id, q) {
    const ln = doc.lines.find((l) => l.id === id);
    if (!ln) return;
    ln.qty = num(q, ln.qty, 0, 1e9);
    ln.auto = false;
  }
  function updateRooms(doc, rooms) {
    for (const r0 of rooms) {
      const r = roomMetrics(r0);
      const old = getRoom(doc, r.name);
      if (!old) doc.rooms.push(r); else Object.assign(old, r);
    }
    for (const ln of doc.lines)
      if (ln.auto) ln.qty = r3(baseQty(ln.recipe, getRoom(doc, ln.room)));
  }

  const matUnitCost = (rec) => (rec.mats || []).reduce((s, m) => s + m.rate * (1 + m.waste / 100) * m.price, 0);
  function laborUnit(rec, doc) {
    const rt = doc.rates;
    if (rec.nh !== undefined && rec.nh !== null && rt && rec.trade in rt) {
      const rr = Number(rt[rec.trade]);
      if (Math.abs(rr - Number(rec.lr || 0)) > 1e-9) return Number(rec.nh) * rr;
    }
    return Number(rec.labor);
  }
  const chapterOf = (rec) => rec._ch || ["99", "Egyéb munkák"];

  function calcLine(ln, doc) {
    const rec = ln.recipe;
    const mm = 1 + (doc.mk_mat || 0) / 100, ml = 1 + (doc.mk_lab || 0) / 100;
    const mu = matUnitCost(rec) * mm, lu0 = laborUnit(rec, doc), lu = lu0 * ml, q = ln.qty;
    return { id: ln.id, room: ln.room, name: rec.name, trade: rec.trade, unit: rec.unit, qty: q, mat_u: mu, lab_u: lu,
             unit_price: mu + lu, mat: mu * q, lab: lu * q, total: (mu + lu) * q, cost_mat: matUnitCost(rec) * q,
             cost_lab: lu0 * q, auto: ln.auto, key: rec.key, hours: (rec.nh || 0) * q, chapter: chapterOf(rec)[0] };
  }
  function lineOrder(doc) {
    const rix = { [GENERAL]: -1 };
    doc.rooms.forEach((r, i) => { rix[r.name] = i; });
    return [...doc.lines].sort((a, b) => ((rix[a.room] ?? 1e6) - (rix[b.room] ?? 1e6)) || (a.id - b.id));
  }
  function summary(doc) {
    const rows = [], groups = [], seq = {};
    for (const ln of lineOrder(doc)) {
      const c = calcLine(ln, doc);
      c.group = ln.room;
      seq[c.chapter] = (seq[c.chapter] || 0) + 1;
      c.code = `${c.chapter}-${String(seq[c.chapter]).padStart(3, "0")}`;
      c.n = rows.length + 1;
      if (!groups.length || groups[groups.length - 1].name !== c.group) groups.push({ name: c.group, mat: 0, lab: 0, total: 0, n: 0 });
      const g = groups[groups.length - 1];
      g.mat += c.mat; g.lab += c.lab; g.total += c.total; g.n += 1;
      rows.push(c);
    }
    const mat = rows.reduce((s, r) => s + r.mat, 0), lab = rows.reduce((s, r) => s + r.lab, 0);
    const net0 = mat + lab, disc = net0 * (doc.discount || 0) / 100, net = net0 - disc;
    const vat = net * (doc.vat ?? 27) / 100;
    const cost = rows.reduce((s, r) => s + r.cost_mat + r.cost_lab, 0);
    return { rows, groups, mat, lab, net0, discount: disc, net, vat, gross: net + vat, cost, profit: net - cost,
             materials: materials(doc), hours: rows.reduce((s, r) => s + r.hours, 0) };
  }
  function materials(doc) {
    const agg = new Map();
    for (const ln of lineOrder(doc)) {
      for (const m of ln.recipe.mats || []) {
        const q = ln.qty * m.rate * (1 + m.waste / 100);
        if (q <= 0) continue;
        const k = m.key + "\u0000" + m.unit;
        let a = agg.get(k);
        if (!a) { a = { ...m, qty: 0, rooms: [] }; agg.set(k, a); }
        a.qty += q;
        if (!a.rooms.includes(ln.room)) a.rooms.push(ln.room);
      }
    }
    const out = [];
    for (const a of agg.values()) {
      if (a.pack) { a.packs = Math.ceil(a.qty / a.pack - 1e-9); a.buy = a.packs * a.pack; }
      else { a.packs = null; a.buy = a.unit === "db" ? Math.ceil(a.qty - 1e-9) : a.qty; }
      a.cost = a.buy * a.price;
      out.push(a);
    }
    return out;
  }

  // a helyiség neve alapján javasolt sablon (a gépi autoquote.py szabályai)
  const _BATH = /f[uü]rd|zuhany|\bwc\b|mosd[oó]|toalett/i, _KITCHEN = /konyha|f[oő]z[oő]|teakonyha|kitchen/i;
  const _SKIP = /terasz|erk[eé]ly|loggia|\bkert|akna|g[eé]ph[aá]z|j[aá]rda|udvar|parkol|gar[aá]zs|l[eé]pcs[oő]h[aá]z|\blift|padl[aá]s/i;
  function suggestTemplate(name) {
    const n = String(name || "");
    if (_SKIP.test(n)) return null;
    if (_BATH.test(n)) return "Fürdőszoba felújítás";
    if (_KITCHEN.test(n)) return "Konyha felújítás";
    return "Lakásfelújítás (szobák)";
  }

  return { GENERAL, num, fmtNum, fmtFt, roomMetrics, baseQty, newDoc, addLine, apply, removeLines, setQty, updateRooms,
           summary, materials, calcLine, suggestTemplate, today, getRoom };
})();
if (typeof module !== "undefined") module.exports = Q;
