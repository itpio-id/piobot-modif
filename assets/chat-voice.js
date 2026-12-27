// Perintah suara chat PioBot memakai pengenal suara bawaan browser (Web Speech API), tanpa server dan tanpa biaya API.
// Browser (mis. Chrome) bisa mengirim audio ke layanan suara pembuat browser untuk diubah menjadi teks.
window.PioVoice = (function () {
  "use strict";
  const SILENCE_MS = 2200;
  const ERRORS = {
    "not-allowed": "Izin mikrofon ditolak. Izinkan mikrofon untuk situs ini di pengaturan browser.",
    "service-not-allowed": "Layanan suara browser dimatikan. Aktifkan di pengaturan browser atau perangkat.",
    "audio-capture": "Mikrofon tidak ditemukan. Periksa sambungannya.",
    "no-speech": "Suara tidak terdengar. Coba lagi lebih dekat ke mikrofon.",
    network: "Layanan suara browser tidak terjangkau. Periksa internet lalu coba lagi.",
    "language-not-supported": "Browser ini belum mendukung suara bahasa Indonesia."
  };

  // handlers: onText(teks sementara), onEnd({ text, error, manual }). manual = pengguna menghentikan sendiri.
  function create(handlers) {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) return null;
    let session = null;

    function start() {
      if (session) return;
      const current = { recognition: new Recognition(), text: "", error: "", manual: false, cancelled: false, timer: 0 };
      const recognition = current.recognition;
      session = current;
      recognition.lang = "id-ID";
      recognition.interimResults = true;
      // Chrome Android mengulang kata bila continuous aktif; di sana satu kalimat per ketukan.
      recognition.continuous = !/Android/i.test(navigator.userAgent);
      recognition.onresult = event => {
        if (current.cancelled) return;
        current.text = Array.from(event.results, result => result[0].transcript.trim()).filter(Boolean).join(" ");
        handlers.onText(current.text);
        clearTimeout(current.timer);
        current.timer = setTimeout(() => recognition.stop(), SILENCE_MS);
      };
      recognition.onerror = event => { if (event.error !== "aborted") current.error = ERRORS[event.error] || "Suara gagal dikenali. Coba lagi."; };
      recognition.onend = () => {
        clearTimeout(current.timer);
        if (session === current) session = null;
        if (current.cancelled) return;
        handlers.onEnd({ text: current.text, manual: current.manual, error: current.error || (current.text ? "" : ERRORS["no-speech"]) });
      };
      try { recognition.start(); } catch (error) { session = null; throw error; }
    }

    return {
      get listening() { return Boolean(session); },
      start,
      stop() { if (session) { session.manual = true; session.recognition.stop(); } },
      cancel() { if (session) { session.cancelled = true; clearTimeout(session.timer); session.recognition.abort(); session = null; } }
    };
  }

  return { create };
})();
