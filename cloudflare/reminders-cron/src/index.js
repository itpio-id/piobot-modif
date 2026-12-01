// Pemicu pengingat PioBot tiap menit (pengganti cron-job.org).
// Worker ini hanya memanggil endpoint cron PioAssist; logika pengingat tetap di server PioAssist.
export default {
  async scheduled(controller, env, ctx) {
    if (!env.CRON_SECRET) {
      console.error("CRON_SECRET belum diset: jalankan `npx wrangler secret put CRON_SECRET`.");
      return;
    }
    const response = await fetch(env.TARGET_URL, {
      headers: { Authorization: `Bearer ${env.CRON_SECRET}`, "User-Agent": "piobot-reminders-cron" },
      signal: AbortSignal.timeout(25_000)
    });
    const body = (await response.text()).slice(0, 300);
    // Log tampil di dashboard Workers > piobot-reminders-cron > Logs.
    console.log(`reminders ${response.status} ${body}`);
    if (response.status === 401) throw new Error("CRON_SECRET di Worker tidak cocok dengan server PioAssist.");
  }
};
