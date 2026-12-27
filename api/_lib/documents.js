// Ubah balasan PioBot (Markdown) menjadi file PDF, DOCX, HTML, TXT, atau MD. Tidak memanggil model AI.
const fs = require("fs");
const path = require("path");

const FORMATS = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  html: "text/html; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8"
};
const LOGO_PATH = path.join(__dirname, "..", "..", "assets", "logo.png");
const BRAND = "ITPIO · www.itpio.id";
const TEAL = "#2E9393";
const INK = "#17252A";

const FORMAT_WORD = "(pdf|docx?|(?:microsoft\\s+|ms\\s+)?word|html|txt|md|markdown)";
const NOT_SOURCE = "(?!\\s+(?:ini|itu|tadi|tersebut|terlampir|yang|this|that))\\b";
// "jadikan pdf", "ke docx", "dalam bentuk word", "format html"
const TARGET = new RegExp(`\\b(?:jadi(?:kan|in)?|menjadi|ke|sebagai|dalam\\s+(?:bentuk|format)|format|versi|as|to|into)\\s+(?:(?:sebuah|file|dokumen|format|bentuk|a|an)\\s+)*\\.?${FORMAT_WORD}\\b`, "i");
// "buatkan proposal ... pdf", tetapi bukan "buat ringkasan dari pdf ini"
const CREATE = new RegExp(`\\b(?:buat(?:kan|in)?|bikin(?:kan|in)?|susun(?:kan)?|siapkan|tulis(?:kan)?|hasilkan|generate|create|make|write|ekspor|export|unduh|download)\\b((?:(?!\\b(?:dari|from)\\b)[\\s\\S]){0,160}?)\\b${FORMAT_WORD}${NOT_SOURCE}`, "i");
const QUESTION = /^(?:apa(?:kah)?|bagaimana|gimana|cara|kenapa|mengapa|jelaskan|how|what|why|explain)\b/i;
// Pesan yang hanya meminta balasan sebelumnya diubah menjadi file.
const CONVERT_PREVIOUS = new RegExp(`^(?:(?:tolong|coba|bisa|dong|oke|ok|ya|sekarang|please)[\\s,]+)*(?:jadi(?:kan|in)|ubah|simpan|ekspor|export|unduh|download|convert|konversi|buat(?:kan|in)?|bikin(?:kan|in)?)(?:\\s+(?:ini|itu|tadi|tersebut|jawaban|balasan|hasil|teks|yang|di|atas|nya|this|it|jadi|menjadi|ke|sebagai|dalam|bentuk|format|file|dokumen|versi|as|to|into))*\\s+\\.?${FORMAT_WORD}(?:nya)?(?:\\s+(?:ya|dong|juga|aja|saja|please|nya))*[\\s.!?]*$`, "i");

function normalizeFormat(word) {
  const value = String(word || "").toLowerCase().trim();
  if (value === "markdown") return "md";
  if (value === "doc" || value.endsWith("word")) return "docx";
  return Object.hasOwn(FORMATS, value) ? value : null;
}

// Format file yang diminta di pesan pengguna, atau null.
function requestedFormat(text) {
  const clean = String(text || "").trim();
  if (QUESTION.test(clean)) return null;
  const target = TARGET.exec(clean);
  if (target) return normalizeFormat(target[1]);
  const create = CREATE.exec(clean);
  return create ? normalizeFormat(create[2]) : null;
}

function convertPreviousFormat(text) {
  const match = CONVERT_PREVIOUS.exec(String(text || "").trim());
  return match ? normalizeFormat(match[1]) : null;
}

function documentGuidance(format) {
  return [
    `Pengguna meminta hasil berupa file ${format.toUpperCase()}. Sistem otomatis mengubah balasanmu menjadi file itu dan menampilkan tombol unduh, jadi jangan berkata kamu tidak bisa membuat file dan jangan memberi langkah menyimpan manual.`,
    "Bila datanya cukup, tulis HANYA isi dokumen lengkap dalam Markdown (heading, daftar, tabel bila perlu). Baris pertama wajib judul berbentuk \"# Judul\". Tanpa kalimat pembuka atau penutup untuk pengguna.",
    format === "html" ? "Bila yang diminta halaman web (misalnya landing page), tulis satu dokumen HTML lengkap mulai dari <!DOCTYPE html> dengan CSS di dalamnya, bukan Markdown." : "",
    "Bila data penting belum ada, ajukan pertanyaan singkat dan jangan mulai dengan tanda #."
  ].filter(Boolean).join(" ");
}

function rawHtml(content) {
  const text = String(content).trim().replace(/^```html?\s*\n/i, "").replace(/\n```\s*$/, "").trim();
  return /^(?:<!doctype html|<html[\s>])/i.test(text) ? text : null;
}

// Balasan dianggap dokumen hanya bila mengikuti kontrak di documentGuidance (judul # atau HTML utuh).
function isDocument(content) {
  return /^#{1,3}\s+\S/.test(String(content || "").trim()) || Boolean(rawHtml(content));
}

function documentTitle(content, fallback = "Dokumen PioBot") {
  const html = rawHtml(content);
  const found = html ? /<title[^>]*>([^<]+)</i.exec(html) : /^#{1,6}\s+(.+)$/m.exec(String(content || ""));
  const title = found ? found[1].replace(/[*_`#]/g, "").trim() : "";
  return (title || fallback).slice(0, 120);
}

function fileName(title, format) {
  const base = String(title || "").normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-").slice(0, 70).replace(/^-|-$/g, "");
  return `${base || "dokumen-piobot"}.${format}`;
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };
const decode = text => String(text || "").replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (all, name) => ENTITIES[name]);
const safeLink = href => /^(?:https?:|mailto:)/i.test(String(href || "").trim()) ? String(href).trim() : "";

// Token inline marked -> potongan teks bergaya.
function runs(tokens, style = {}) {
  const out = [];
  for (const token of tokens || []) {
    if (token.type === "strong") out.push(...runs(token.tokens, { ...style, bold: true }));
    else if (token.type === "em") out.push(...runs(token.tokens, { ...style, italic: true }));
    else if (token.type === "del") out.push(...runs(token.tokens, { ...style, strike: true }));
    else if (token.type === "link") out.push(...runs(token.tokens, { ...style, link: safeLink(token.href) }));
    else if (token.type === "codespan") out.push({ ...style, code: true, text: decode(token.text) });
    else if (token.type === "br") out.push({ ...style, text: "\n" });
    else if (token.type === "html") { if (/^<br\s*\/?>/i.test(token.raw)) out.push({ ...style, text: "\n" }); }
    else if (token.type === "image") out.push({ ...style, text: decode(token.text) });
    else if (token.type === "checkbox") out.push({ ...style, text: token.checked ? "[x] " : "[ ] " });
    else if (token.tokens) out.push(...runs(token.tokens, style));
    else out.push({ ...style, text: decode(token.text ?? token.raw) });
  }
  return out.filter(run => run.text);
}

const plain = list => list.map(run => run.text).join("");

// Token blok marked -> daftar blok datar yang sama untuk PDF, DOCX, dan TXT.
function blocks(tokens, depth = 0) {
  const out = [];
  for (const token of tokens || []) {
    if (token.type === "heading") out.push({ type: "heading", level: token.depth, runs: runs(token.tokens) });
    else if (token.type === "paragraph" || token.type === "text") out.push({ type: "paragraph", runs: token.tokens ? runs(token.tokens) : [{ text: decode(token.text) }] });
    else if (token.type === "code") out.push({ type: "code", text: token.text });
    else if (token.type === "hr") out.push({ type: "hr" });
    else if (token.type === "blockquote") out.push(...blocks(token.tokens, depth).map(block => block.type === "paragraph" ? { ...block, quote: true } : block));
    else if (token.type === "table") out.push({ type: "table", rows: [token.header, ...token.rows].map(row => row.map(cell => runs(cell.tokens))) });
    else if (token.type === "list") {
      token.items.forEach((item, index) => {
        const inner = blocks(item.tokens, depth + 1);
        const first = inner[0] && inner[0].type === "paragraph" ? inner.shift() : { runs: [] };
        const start = Number(token.start) || 1;
        out.push({ type: "item", depth, marker: token.ordered ? `${start + index}.` : "•", runs: first.runs }, ...inner);
      });
    } else if (token.type === "html") {
      const text = decode(token.text.replace(/<(style|script)[\s\S]*?<\/\1>/gi, "").replace(/<[^>]+>/g, " ").replace(/[ \t]+/g, " ")).trim();
      if (text) out.push({ type: "paragraph", runs: [{ text }] });
    }
  }
  return out;
}

function parse(content) {
  const { marked } = require("marked");
  return blocks(marked.lexer(rawHtml(content) || String(content)));
}

function toText(content) {
  return parse(content).map(block => {
    if (block.type === "heading") { const text = plain(block.runs); return `${block.level <= 2 ? text.toUpperCase() : text}\n`; }
    if (block.type === "item") return `${"  ".repeat(block.depth)}${block.marker === "•" ? "-" : block.marker} ${plain(block.runs)}`;
    if (block.type === "table") return block.rows.map(row => row.map(plain).join(" | ")).join("\n") + "\n";
    if (block.type === "code") return block.text + "\n";
    if (block.type === "hr") return "-".repeat(40) + "\n";
    return plain(block.runs) + "\n";
  }).join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

const escapeHtml = text => String(text).replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

function toHtml(content, title) {
  const raw = rawHtml(content);
  if (raw) return raw;
  const { Marked } = require("marked");
  const renderer = {
    html(token) { return /^<br\s*\/?>$/i.test(token.text.trim()) ? "<br>" : escapeHtml(token.text); },
    link(token) {
      const href = safeLink(token.href);
      const text = this.parser.parseInline(token.tokens);
      return href ? `<a href="${escapeHtml(href)}" rel="noopener noreferrer">${text}</a>` : text;
    },
    image(token) { return escapeHtml(token.text); }
  };
  const body = new Marked({ renderer }).parse(String(content));
  const logo = fs.readFileSync(LOGO_PATH).toString("base64");
  return `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
body{margin:0 auto;max-width:760px;padding:32px 20px 56px;color:${INK};font:16px/1.65 system-ui,"Segoe UI",sans-serif;overflow-wrap:break-word}
h1,h2,h3,h4{line-height:1.25;margin:1.5em 0 .5em}h1{font-size:1.9em;margin-top:.6em}a{color:${TEAL}}
.logo{height:72px;display:block}table{border-collapse:collapse;width:100%;margin:1em 0}th,td{border:1px solid #c9d6d8;padding:8px 10px;text-align:left;vertical-align:top}th{background:#e8f3f2}
pre{background:#f1f5f5;padding:14px;border-radius:8px;overflow:auto}code{font-family:Consolas,monospace;font-size:.92em}blockquote{margin:1em 0;padding-left:14px;border-left:3px solid ${TEAL}}
footer{margin-top:48px;padding-top:12px;border-top:1px solid #c9d6d8;font-size:13px;color:#5a6b70}
</style>
</head>
<body>
<img class="logo" src="data:image/png;base64,${logo}" alt="ITPIO">
${body}<footer>${BRAND}</footer>
</body>
</html>
`;
}

async function toPdf(content, title) {
  const PDFDocument = require("pdfkit");
  const fontDir = path.join(path.dirname(require.resolve("dejavu-fonts-ttf/package.json")), "ttf");
  const margins = { top: 56, bottom: 64, left: 56, right: 56 };
  const doc = new PDFDocument({ size: "A4", margins, bufferPages: true, info: { Title: title, Author: "ITPIO", Creator: "PioBot" } });
  const chunks = [];
  const done = new Promise((resolve, reject) => {
    doc.on("data", chunk => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  const fonts = { regular: "DejaVuSans", bold: "DejaVuSans-Bold", italic: "DejaVuSans-Oblique", boldItalic: "DejaVuSans-BoldOblique", mono: "DejaVuSansMono" };
  for (const [name, file] of Object.entries(fonts)) doc.registerFont(name, path.join(fontDir, file + ".ttf"));
  doc.font("regular");
  const face = doc._font.font;
  // Emoji tidak ada di font dokumen; dibuang supaya tidak menjadi kotak kosong.
  const clean = text => [...String(text).replace(/\t/g, "    ").replace(/\r/g, "")]
    .filter(char => char === "\n" || (face.hasGlyphForCodePoint(char.codePointAt(0)) && !/[\u200d\ufe0f]/.test(char))).join("");
  const width = doc.page.width - margins.left - margins.right;
  const bottom = () => doc.page.height - margins.bottom;
  const need = height => { if (doc.y + height > bottom()) doc.addPage(); };

  function write(list, x, size, options = {}) {
    const parts = list.map(run => ({ ...run, text: clean(run.text) })).filter(run => run.text);
    const base = { width: margins.left + width - x, lineGap: 3 };
    if (!parts.length) { doc.fontSize(size).text(" ", x, doc.y, base); return; }
    parts.forEach((run, index) => {
      const bold = run.bold || options.bold;
      doc.font(run.code ? "mono" : bold && run.italic ? "boldItalic" : bold ? "bold" : run.italic ? "italic" : "regular")
        .fontSize(run.code ? size - 0.5 : size).fillColor(run.link ? TEAL : options.color || INK);
      const settings = { ...base, continued: index < parts.length - 1, link: run.link || null, underline: Boolean(run.link), strike: Boolean(run.strike) };
      if (index) doc.text(run.text, settings); else doc.text(run.text, x, doc.y, settings);
    });
  }

  doc.image(LOGO_PATH, margins.left - 8, 34, { height: 64 });
  doc.y = 112;
  for (const block of parse(content)) {
    if (block.type === "heading") {
      const size = [20, 15, 12.5, 11][Math.min(block.level, 4) - 1];
      need(size * 3.5);
      doc.moveDown(0.4);
      write(block.runs, margins.left, size, { bold: true, color: block.level === 2 ? TEAL : INK });
      doc.moveDown(0.35);
    } else if (block.type === "item") {
      need(18);
      const x = margins.left + 6 + Math.min(block.depth, 5) * 18;
      const y = doc.y;
      doc.font("regular").fontSize(10.5).fillColor(INK).text(block.marker, x, y, { lineBreak: false });
      doc.y = y;
      write(block.runs, x + (block.marker === "•" ? 14 : 24), 10.5);
      doc.moveDown(0.2);
    } else if (block.type === "code") {
      doc.moveDown(0.2);
      doc.font("mono").fontSize(9).fillColor("#31474d").text(clean(block.text) || " ", margins.left + 10, doc.y, { width: width - 20, lineGap: 2 });
      doc.moveDown(0.6);
    } else if (block.type === "hr") {
      need(16);
      doc.moveTo(margins.left, doc.y + 6).lineTo(margins.left + width, doc.y + 6).lineWidth(0.7).strokeColor("#c9d6d8").stroke();
      doc.y += 16;
    } else if (block.type === "table") {
      need(48);
      doc.moveDown(0.3);
      doc.font("regular").fontSize(9.5).fillColor(INK);
      doc.x = margins.left;
      doc.table({
        maxWidth: width,
        defaultStyle: { border: 0.6, borderColor: "#c9d6d8", padding: 5 },
        rowStyles: index => index === 0 ? { backgroundColor: "#e8f3f2" } : {},
        data: block.rows.map((row, index) => row.map(cell => ({ text: clean(plain(cell)) || " ", ...(index === 0 ? { font: { src: "bold" } } : {}) })))
      });
      doc.x = margins.left;
      doc.moveDown(0.8);
    } else {
      write(block.runs, margins.left + (block.quote ? 14 : 0), 10.5, block.quote ? { color: "#4d6066" } : {});
      doc.moveDown(0.6);
    }
  }
  const pages = doc.bufferedPageRange();
  for (let index = 0; index < pages.count; index += 1) {
    doc.switchToPage(index);
    doc.page.margins.bottom = 0;
    doc.font("regular").fontSize(8.5).fillColor("#5a6b70");
    doc.text(BRAND, margins.left, doc.page.height - 40, { lineBreak: false });
    const label = `${index + 1} / ${pages.count}`;
    doc.text(label, margins.left + width - doc.widthOfString(label), doc.page.height - 40, { lineBreak: false });
  }
  doc.end();
  return done;
}

async function toDocx(content, title) {
  const d = require("docx");
  const textRuns = list => list.flatMap(run => {
    const parts = run.text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").split("\n");
    const made = parts.map((text, index) => new d.TextRun({
      text, bold: run.bold, italics: run.italic, strike: run.strike,
      ...(index ? { break: 1 } : {}), ...(run.code ? { font: "Consolas" } : {}), ...(run.link ? { style: "Hyperlink" } : {})
    }));
    return run.link ? [new d.ExternalHyperlink({ link: run.link, children: made })] : made;
  });
  const headings = [d.HeadingLevel.HEADING_1, d.HeadingLevel.HEADING_2, d.HeadingLevel.HEADING_3, d.HeadingLevel.HEADING_4];
  const children = [new d.Paragraph({ children: [new d.ImageRun({ type: "png", data: fs.readFileSync(LOGO_PATH), transformation: { width: 84, height: 84 }, altText: { name: "ITPIO", description: "Logo ITPIO", title: "ITPIO" } })] })];
  for (const block of parse(content)) {
    if (block.type === "heading") children.push(new d.Paragraph({ heading: headings[Math.min(block.level, 4) - 1], children: textRuns(block.runs) }));
    else if (block.type === "item") {
      // Nomor ditulis sebagai teks supaya urutannya sama persis dengan balasan PioBot.
      const left = 360 * (Math.min(block.depth, 5) + 1);
      children.push(new d.Paragraph({
        indent: { left, hanging: 360 }, tabStops: [{ type: d.TabStopType.LEFT, position: left }], spacing: { after: 60 },
        children: [new d.TextRun(block.marker + "\t"), ...textRuns(block.runs)]
      }));
    } else if (block.type === "code") children.push(...block.text.split("\n").map(line => new d.Paragraph({ spacing: { after: 0 }, shading: { type: d.ShadingType.CLEAR, fill: "F1F5F5" }, children: textRuns([{ text: line || " ", code: true }]) })), new d.Paragraph({}));
    else if (block.type === "hr") children.push(new d.Paragraph({ border: { bottom: { style: d.BorderStyle.SINGLE, size: 6, color: "C9D6D8", space: 1 } } }));
    else if (block.type === "table") {
      const columns = Math.max(1, block.rows[0].length);
      const cellWidth = Math.floor(9026 / columns);
      children.push(new d.Table({
        width: { size: cellWidth * columns, type: d.WidthType.DXA }, columnWidths: Array(columns).fill(cellWidth),
        rows: block.rows.map((row, index) => new d.TableRow({
          tableHeader: index === 0,
          children: row.map(cell => new d.TableCell({
            width: { size: cellWidth, type: d.WidthType.DXA }, margins: { top: 80, bottom: 80, left: 110, right: 110 },
            ...(index === 0 ? { shading: { type: d.ShadingType.CLEAR, fill: "E8F3F2" } } : {}),
            children: [new d.Paragraph({ children: textRuns(index === 0 ? cell.map(run => ({ ...run, bold: true })) : cell) })]
          }))
        }))
      }), new d.Paragraph({}));
    } else children.push(new d.Paragraph({ spacing: { after: 140 }, ...(block.quote ? { indent: { left: 360 } } : {}), children: textRuns(block.runs) }));
  }
  const headingStyle = (size, color) => ({ run: { font: "Calibri", size, bold: true, color }, paragraph: { spacing: { before: 240, after: 100 } } });
  const doc = new d.Document({
    title, creator: "ITPIO",
    styles: { default: { document: { run: { font: "Calibri", size: 22 } }, heading1: headingStyle(36, "17252A"), heading2: headingStyle(28, "2E9393"), heading3: headingStyle(24, "17252A"), heading4: headingStyle(22, "17252A") } },
    sections: [{
      properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1440, bottom: 1440, left: 1440, right: 1440 } } },
      footers: { default: new d.Footer({ children: [new d.Paragraph({ children: [new d.TextRun({ size: 17, color: "5A6B70", children: [BRAND + "  ·  ", d.PageNumber.CURRENT, " / ", d.PageNumber.TOTAL_PAGES] })] })] }) },
      children
    }]
  });
  return d.Packer.toBuffer(doc);
}

async function render(format, content, title) {
  if (format === "pdf") return toPdf(content, title);
  if (format === "docx") return toDocx(content, title);
  if (format === "html") return Buffer.from(toHtml(content, title), "utf8");
  if (format === "txt") return Buffer.from("\ufeff" + toText(content), "utf8");
  if (format === "md") return Buffer.from(String(content).trim() + "\n", "utf8");
  throw new Error("Format dokumen tidak dikenal.");
}

module.exports = { FORMATS, requestedFormat, convertPreviousFormat, documentGuidance, isDocument, documentTitle, fileName, render };
