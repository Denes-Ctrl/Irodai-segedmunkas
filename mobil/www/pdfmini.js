// Irodai Segédmunkás mobil – PDF készítése a telefonon: a lapokat vászonra (canvas) rajzoljuk, és JPEG-képként kerülnek
// egy A4-es PDF-be. Így minden magyar ékezet (ő, ű) hibátlan, és nem kell betűkészletet letölteni.
"use strict";
const PDF = (() => {
  const A4W = 595.28, A4H = 841.89;          // pont
  const PXW = 1240, PXH = 1754;              // 150 dpi

  function bytesOf(s) {
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 255;
    return out;
  }

  // pages: [{jpeg: Uint8Array, w, h}] -> Uint8Array (PDF)
  function build(pages, title) {
    const parts = [];
    let len = 0;
    const offs = [];
    const push = (u8) => { parts.push(u8); len += u8.length; };
    const pushS = (s) => push(bytesOf(s));
    pushS("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
    const n = pages.length;
    // 1: katalógus, 2: lapok, 3: info, majd lapokként 3 objektum (lap, tartalom, kép)
    const obj = (id, body) => { offs[id] = len; pushS(`${id} 0 obj\n${body}\nendobj\n`); };
    obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
    const kids = [];
    for (let i = 0; i < n; i++) kids.push(`${4 + i * 3} 0 R`);
    obj(2, `<< /Type /Pages /Count ${n} /Kids [${kids.join(" ")}] >>`);
    const t = (title || "").replace(/[()\\]/g, "").replace(/[^\x20-\x7e]/g, (c) => ({ "á": "a", "é": "e", "í": "i", "ó": "o", "ö": "o",
      "ő": "o", "ú": "u", "ü": "u", "ű": "u", "Á": "A", "É": "E", "Í": "I", "Ó": "O", "Ö": "O", "Ő": "O", "Ú": "U", "Ü": "U", "Ű": "U" }[c] || "-"));
    obj(3, `<< /Title (${t}) /Producer (Irodai Segedmunkas mobil) >>`);
    pages.forEach((p, i) => {
      const pid = 4 + i * 3, cid = pid + 1, iid = pid + 2;
      obj(pid, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4W} ${A4H}] /Resources << /XObject << /Im${i} ${iid} 0 R >> >> /Contents ${cid} 0 R >>`);
      const cs = `q ${A4W} 0 0 ${A4H} 0 0 cm /Im${i} Do Q`;
      obj(cid, `<< /Length ${cs.length} >>\nstream\n${cs}\nendstream`);
      offs[iid] = len;
      pushS(`${iid} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`);
      push(p.jpeg);
      pushS("\nendstream\nendobj\n");
    });
    const total = 4 + n * 3;
    const xref = len;
    let x = `xref\n0 ${total}\n0000000000 65535 f \n`;
    for (let i = 1; i < total; i++) x += String(offs[i]).padStart(10, "0") + " 00000 n \n";
    pushS(x + `trailer\n<< /Size ${total} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    const out = new Uint8Array(len);
    let o = 0;
    for (const u of parts) { out.set(u, o); o += u.length; }
    return out;
  }

  // ---------------------------------------------------------------- lapok rajzolása (egyszerű tördelővel)
  class Doc {
    constructor(opts) {
      this.o = Object.assign({ margin: 90, font: "Roboto, 'Segoe UI', Arial, sans-serif", footer: "" }, opts || {});
      this.pages = [];
      this.newPage();
    }
    newPage() {
      const c = document.createElement("canvas");
      c.width = PXW; c.height = PXH;
      const g = c.getContext("2d");
      g.fillStyle = "#fff"; g.fillRect(0, 0, PXW, PXH);
      g.textBaseline = "top";
      this.c = c; this.g = g; this.y = this.o.margin;
      this.pages.push(c);
      if (this.onPage) this.onPage(this);
    }
    get W() { return PXW - 2 * this.o.margin; }
    get x0() { return this.o.margin; }
    bottom() { return PXH - this.o.margin - 30; }
    font(size, bold) { this.g.font = `${bold ? "bold " : ""}${size}px ${this.o.font}`; }
    ensure(h) { if (this.y + h > this.bottom()) { this.newPage(); return true; } return false; }
    wrap(text, width, size, bold) {
      this.font(size, bold);
      const out = [];
      for (const para of String(text == null ? "" : text).split("\n")) {
        const words = para.split(/\s+/);
        let line = "";
        for (const w of words) {
          const t = line ? line + " " + w : w;
          if (this.g.measureText(t).width <= width || !line) line = t;
          else { out.push(line); line = w; }
          while (this.g.measureText(line).width > width && line.length > 1) {      // nagyon hosszú szó
            let k = line.length - 1;
            while (k > 1 && this.g.measureText(line.slice(0, k)).width > width) k--;
            out.push(line.slice(0, k)); line = line.slice(k);
          }
        }
        out.push(line);
      }
      return out;
    }
    text(text, o = {}) {
      const size = o.size || 24, lh = Math.round(size * (o.lh || 1.3)), x = o.x ?? this.x0, w = o.w ?? this.W;
      const lines = this.wrap(text, w, size, o.bold);
      for (const ln of lines) {
        if (!o.noBreak) this.ensure(lh);
        this.font(size, o.bold);
        this.g.fillStyle = o.color || "#202124";
        this.g.textAlign = o.align || "left";
        const xx = o.align === "right" ? x + w : o.align === "center" ? x + w / 2 : x;
        this.g.fillText(ln, xx, this.y);
        this.y += lh;
      }
      this.g.textAlign = "left";
      return lines.length * lh;
    }
    gap(h) { this.y += h; }
    line(color = "#dadce0", w = 2) {
      this.g.strokeStyle = color; this.g.lineWidth = w;
      this.g.beginPath(); this.g.moveTo(this.x0, this.y); this.g.lineTo(this.x0 + this.W, this.y); this.g.stroke();
    }
    // táblázatsor: cols = [{t, w (arány), align, bold, color}], visszaad: a sor magassága
    row(cols, o = {}) {
      const size = o.size || 22, lh = Math.round(size * 1.3), pad = o.pad ?? 8;
      const total = cols.reduce((s, c) => s + c.w, 0);
      let x = this.x0;
      const cells = cols.map((c) => {
        const w = (this.W * c.w) / total;
        const r = { c, x, w, lines: this.wrap(c.t, w - 2 * pad, size, c.bold || o.bold) };
        x += w;
        return r;
      });
      const h = Math.max(...cells.map((r) => r.lines.length)) * lh + 2 * pad;
      if (this.ensure(h) && o.onBreak) o.onBreak();
      if (o.fill) { this.g.fillStyle = o.fill; this.g.fillRect(this.x0, this.y, this.W, h); }
      for (const r of cells) {
        this.font(size, r.c.bold || o.bold);
        this.g.fillStyle = r.c.color || o.color || "#202124";
        this.g.textAlign = r.c.align || "left";
        const xx = r.c.align === "right" ? r.x + r.w - pad : r.c.align === "center" ? r.x + r.w / 2 : r.x + pad;
        r.lines.forEach((ln, i) => this.g.fillText(ln, xx, this.y + pad + i * lh));
      }
      this.g.textAlign = "left";
      this.y += h;
      if (o.rule !== false) { this.g.strokeStyle = "#e8eaed"; this.g.lineWidth = 1; this.g.beginPath();
        this.g.moveTo(this.x0, this.y); this.g.lineTo(this.x0 + this.W, this.y); this.g.stroke(); }
      return h;
    }
    image(img, x, y, w, h) { this.g.drawImage(img, x, y, w, h); }
    async toPdf(title) {
      const n = this.pages.length;
      const out = [];
      for (let i = 0; i < n; i++) {
        const c = this.pages[i], g = c.getContext("2d");
        g.font = `20px ${this.o.font}`; g.fillStyle = "#80868b"; g.textAlign = "center"; g.textBaseline = "top";
        g.fillText(`${this.o.footer ? this.o.footer + "   ·   " : ""}${i + 1} / ${n}. oldal`, PXW / 2, PXH - this.o.margin + 10);
        const blob = await new Promise((res) => c.toBlob(res, "image/jpeg", 0.88));
        out.push({ jpeg: new Uint8Array(await blob.arrayBuffer()), w: PXW, h: PXH });
      }
      return new Blob([build(out, title)], { type: "application/pdf" });
    }
  }
  return { build, Doc, PXW, PXH };
})();
if (typeof module !== "undefined") module.exports = PDF;
