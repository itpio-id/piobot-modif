// Lampiran chat PioBot. File asli (maks. 100 MB) tidak diunggah: browser mengambil teks atau gambar kecil dari file,
// lalu hanya itu yang dikirim ke /api/chat. Batas teks dan jumlah gambar harus sama dengan api/chat.js.
window.PioFiles = (function () {
  "use strict";
  const MAX_FILE_BYTES = 100 * 1024 * 1024;
  const MAX_TEXT_CHARS = 60000;
  const MAX_IMAGES = 8;
  const IMAGE_BUDGET = 1.7 * 1024 * 1024;
  const MAX_DOCX_XML = 30 * 1024 * 1024;
  const PDFJS = "/assets/vendor/pdfjs/";
  const TEXT_TYPES = {
    txt: "text/plain", md: "text/markdown", markdown: "text/markdown", csv: "text/csv", tsv: "text/plain", log: "text/plain",
    json: "application/json", html: "text/html", htm: "text/html", xml: "application/xml", yml: "text/plain", yaml: "text/plain",
    srt: "text/plain", vtt: "text/plain"
  };
  const IMAGES = ["jpg", "jpeg", "png", "webp", "gif", "bmp", "avif", "heic", "heif"];
  const VIDEOS = ["mp4", "webm", "mov", "m4v", "mkv", "ogv", "3gp"];
  const ACCEPT = [...Object.keys(TEXT_TYPES), "pdf", "docx", ...IMAGES, ...VIDEOS].map(ext => "." + ext).concat("image/*", "video/*", "text/*").join(",");

  function kindOf(file) {
    const ext = (/\.([^.]+)$/.exec(file.name || "") || [])[1]?.toLowerCase() || "";
    if (ext === "pdf" || file.type === "application/pdf") return "pdf";
    if (ext === "docx" || /wordprocessingml/.test(file.type)) return "docx";
    if (Object.hasOwn(TEXT_TYPES, ext)) return "text";
    if (IMAGES.includes(ext) || /^image\/(?!svg)/.test(file.type)) return "image";
    if (VIDEOS.includes(ext) || file.type.startsWith("video/")) return "video";
    if (file.type.startsWith("text/")) return "text";
    return "";
  }

  const clock = seconds => {
    const total = Math.max(0, Math.floor(seconds));
    return String(Math.floor(total / 60)).padStart(2, "0") + ":" + String(total % 60).padStart(2, "0");
  };

  function canvasOf(source, width, height, maxSide) {
    const scale = Math.min(1, maxSide / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    if (source) context.drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  // JPEG terbaik yang masih muat di jatah byte.
  async function toJpeg(canvas, budget) {
    let current = canvas;
    for (let round = 0; round < 8; round += 1) {
      for (const quality of [0.85, 0.7, 0.55]) {
        const blob = await new Promise(resolve => current.toBlob(resolve, "image/jpeg", quality));
        if (!blob) throw new Error("Gambar gagal diproses di browser ini.");
        if (blob.size <= budget) {
          const url = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(new Error("Gambar gagal dibaca."));
            reader.readAsDataURL(blob);
          });
          return { mimeType: "image/jpeg", base64: url.slice(url.indexOf(",") + 1) };
        }
      }
      current = canvasOf(current, current.width, current.height, Math.max(current.width, current.height) * 0.75);
    }
    throw new Error("Gambar terlalu besar untuk dikirim.");
  }

  function textResult(file, mimeType, text, truncated, note) {
    const clean = text.replace(/^\ufeff/, "");
    if (!clean.trim()) throw new Error("Tidak ada teks yang bisa dibaca di file ini.");
    const cut = truncated || clean.length > MAX_TEXT_CHARS;
    return { name: file.name, mimeType, text: clean.slice(0, MAX_TEXT_CHARS), truncated: cut,
      note: cut ? "File panjang: hanya bagian awal (sekitar 60.000 karakter) yang dibaca PioBot." : note };
  }

  async function readText(file) {
    const ext = (/\.([^.]+)$/.exec(file.name || "") || [])[1]?.toLowerCase();
    const slice = file.slice(0, MAX_TEXT_CHARS * 4);
    const text = await slice.text();
    if (text.includes("\u0000")) throw new Error("File ini bukan teks biasa. Simpan ulang sebagai TXT dengan encoding UTF-8.");
    return textResult(file, TEXT_TYPES[ext] || "text/plain", text, file.size > slice.size, "File siap dikirim ke PioBot.");
  }

  async function readImage(file) {
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      try { await image.decode(); } catch { throw new Error("Gambar tidak bisa dibuka browser ini. Ubah ke JPG atau PNG lalu coba lagi."); }
      const picture = await toJpeg(canvasOf(image, image.naturalWidth, image.naturalHeight, 1800), IMAGE_BUDGET);
      return { name: file.name, mimeType: "image/jpeg", images: [picture], note: "Gambar siap dikirim ke PioBot." };
    } finally { URL.revokeObjectURL(url); }
  }

  function once(target, event, start, seconds, message) {
    return new Promise((resolve, reject) => {
      const finish = action => { clearTimeout(timer); target.removeEventListener(event, ok); target.removeEventListener("error", bad); action(); };
      const ok = () => finish(resolve);
      const bad = () => finish(() => reject(new Error(message)));
      const timer = setTimeout(bad, seconds * 1000);
      target.addEventListener(event, ok);
      target.addEventListener("error", bad);
      start();
    });
  }

  async function readVideo(file, report) {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    const failure = "Video tidak bisa dibuka browser ini. Ubah ke MP4 (H.264) lalu coba lagi.";
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    try {
      await once(video, "loadeddata", () => { video.src = url; video.load(); }, 30, failure);
      // Rekaman layar atau webcam sering tidak menyimpan durasi; lompat ke ujung supaya browser menghitungnya.
      if (!Number.isFinite(video.duration)) await once(video, "seeked", () => { video.currentTime = 1e7; }, 30, failure);
      const duration = Number.isFinite(video.duration) ? video.duration : video.currentTime;
      if (!video.videoWidth) throw new Error("File ini tidak berisi gambar video.");
      const count = Math.min(MAX_IMAGES, Math.max(3, Math.ceil(duration)));
      const images = [];
      for (let index = 0; index < count; index += 1) {
        report("Mengambil cuplikan video " + (index + 1) + " dari " + count + "…");
        const time = duration * (index + 0.5) / count;
        await once(video, "seeked", () => { video.currentTime = time; }, 30, failure);
        const picture = await toJpeg(canvasOf(video, video.videoWidth, video.videoHeight, 960), IMAGE_BUDGET / count);
        images.push({ ...picture, label: "Cuplikan menit " + clock(time) });
      }
      return { name: file.name, mimeType: "image/jpeg", images,
        note: "Video berdurasi " + clock(duration) + ", dibaca lewat " + count + " cuplikan gambar. Suara video tidak ikut terbaca." };
    } finally {
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(url);
    }
  }

  async function readPdf(file, report) {
    const pdfjs = await import(PDFJS + "pdf.min.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = PDFJS + "pdf.worker.min.mjs";
    const url = URL.createObjectURL(file);
    const task = pdfjs.getDocument({ url, isEvalSupported: false });
    try {
      let pdf;
      try { pdf = await task.promise; } catch (error) {
        throw new Error(error && error.name === "PasswordException" ? "PDF ini memakai kata sandi. Buka kuncinya dulu lalu lampirkan lagi." : "PDF tidak bisa dibuka. Filenya mungkin rusak.");
      }
      let text = "";
      let letters = 0;
      let read = 0;
      while (read < pdf.numPages && text.length < MAX_TEXT_CHARS) {
        // PDF tanpa teks di 20 halaman pertama dianggap hasil scan.
        if (read === 20 && letters < 200) break;
        read += 1;
        if (read % 5 === 1) report("Membaca PDF halaman " + read + " dari " + pdf.numPages + "…");
        const page = await pdf.getPage(read);
        const content = await page.getTextContent();
        const pageText = content.items.map(item => (item.str || "") + (item.hasEOL ? "\n" : "")).join("");
        letters += pageText.replace(/\s/g, "").length;
        text += "[Halaman " + read + "]\n" + pageText.trim() + "\n\n";
        page.cleanup();
      }
      if (letters >= 40 * Math.min(read, 5)) return textResult(file, "text/plain", text, read < pdf.numPages, "PDF " + pdf.numPages + " halaman siap dikirim ke PioBot.");
      const count = Math.min(6, pdf.numPages);
      const images = [];
      for (let number = 1; number <= count; number += 1) {
        report("Memotret halaman scan " + number + " dari " + count + "…");
        const page = await pdf.getPage(number);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: 1500 / Math.max(base.width, base.height) });
        const canvas = canvasOf(null, viewport.width, viewport.height, 1500);
        await page.render({ canvas, viewport }).promise;
        images.push({ ...await toJpeg(canvas, IMAGE_BUDGET / count), label: "Halaman " + number });
        page.cleanup();
      }
      return { name: file.name, mimeType: "image/jpeg", images,
        note: "PDF hasil scan, dibaca sebagai gambar: " + count + " dari " + pdf.numPages + " halaman." };
    } finally {
      await task.destroy();
      URL.revokeObjectURL(url);
    }
  }

  // DOCX adalah ZIP; cukup ambil word/document.xml tanpa membuka gambar di dalamnya.
  async function docxXml(file) {
    const broken = new Error("DOCX tidak bisa dibuka. Simpan ulang dari Word atau Google Docs lalu coba lagi.");
    const tailStart = Math.max(0, file.size - 66000);
    const tail = new DataView(await file.slice(tailStart).arrayBuffer());
    let end = tail.byteLength - 22;
    while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end -= 1;
    if (end < 0) throw broken;
    const size = tail.getUint32(end + 12, true);
    const start = tail.getUint32(end + 16, true);
    const directory = new DataView(await file.slice(start, start + size).arrayBuffer());
    const decoder = new TextDecoder();
    for (let at = 0; at + 46 <= directory.byteLength && directory.getUint32(at, true) === 0x02014b50;) {
      const nameLength = directory.getUint16(at + 28, true);
      const name = decoder.decode(new Uint8Array(directory.buffer, at + 46, nameLength));
      if (name === "word/document.xml") {
        const method = directory.getUint16(at + 10, true);
        const packed = directory.getUint32(at + 20, true);
        const offset = directory.getUint32(at + 42, true);
        const local = new DataView(await file.slice(offset, offset + 30).arrayBuffer());
        const dataStart = offset + 30 + local.getUint16(26, true) + local.getUint16(28, true);
        const data = file.slice(dataStart, dataStart + packed);
        if (method === 0) return data.text();
        if (method !== 8) throw broken;
        const reader = data.stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
        const parts = [];
        let total = 0;
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          total += value.length;
          if (total > MAX_DOCX_XML) { await reader.cancel(); throw new Error("Isi DOCX terlalu besar untuk dibaca. Pecah menjadi beberapa file."); }
          parts.push(value);
        }
        return new Blob(parts).text();
      }
      at += 46 + nameLength + directory.getUint16(at + 30, true) + directory.getUint16(at + 32, true);
    }
    throw broken;
  }

  async function readDocx(file) {
    const xml = new DOMParser().parseFromString(await docxXml(file), "application/xml");
    const word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    const lines = [];
    let length = 0;
    for (const paragraph of xml.getElementsByTagNameNS(word, "p")) {
      let line = "";
      for (const node of paragraph.getElementsByTagNameNS(word, "*")) {
        if (node.localName === "t") line += node.textContent;
        else if (node.localName === "tab" && node.parentNode.localName === "r") line += "\t";
        else if (node.localName === "br") line += "\n";
      }
      lines.push(line);
      length += line.length + 1;
      if (length > MAX_TEXT_CHARS) break;
    }
    return textResult(file, "text/plain", lines.join("\n"), false, "Dokumen Word siap dikirim ke PioBot.");
  }

  async function prepare(file, report) {
    const say = report || function () {};
    if (file.size > MAX_FILE_BYTES) throw new Error("Ukuran file maksimal 100 MB. File ini " + (file.size / 1048576).toFixed(1) + " MB.");
    if (!file.size) throw new Error("File ini kosong.");
    const kind = kindOf(file);
    if (!kind) throw new Error("Format belum didukung. Pilih gambar, video, PDF, DOCX, atau file teks (TXT, MD, CSV, JSON, HTML).");
    say("Membaca file…");
    return { text: readText, image: readImage, video: readVideo, pdf: readPdf, docx: readDocx }[kind](file, say);
  }

  // Lampiran Google Drive datang sebagai base64; olah dengan jalur yang sama supaya PDF scan dan teksnya terbaca.
  async function fromServer(attachment, report) {
    if (!attachment || !attachment.base64) return attachment;
    const bytes = Uint8Array.from(atob(attachment.base64), char => char.charCodeAt(0));
    return prepare(new File([bytes], attachment.name || "File Drive", { type: attachment.mimeType }), report);
  }

  // Unduh teks balasan sebagai PDF, DOCX, HTML, TXT, atau MD.
  async function download(content, format) {
    let response;
    try {
      response = await fetch("/api/docs/export", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ format, content }) });
    } catch { throw new Error("Koneksi ke PioBot terputus. Coba unduh lagi."); }
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || "File gagal dibuat. Coba lagi.");
    }
    const name = (/filename="([^"]+)"/.exec(response.headers.get("content-disposition") || "") || [])[1] || "dokumen-piobot." + format;
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return name;
  }

  return { MAX_FILE_BYTES, ACCEPT, prepare, fromServer, download };
})();
