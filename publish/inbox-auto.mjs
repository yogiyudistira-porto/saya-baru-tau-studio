import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ROOT_DIR, uploadVideoToInbox } from "../lib/tiktok.mjs";

/**
 * Autopilot: kirim 1 video draft ke Inbox TikTok setiap N jam (default 4 jam, jam aktif 07:00-23:00).
 * Posting final tetap dilakukan manual dari aplikasi TikTok di HP.
 *
 *   npm run inbox:auto                 -> jalan terus, kirim tiap 4 jam
 *   npm run inbox:auto -- --once       -> kirim 1 video (jika sudah waktunya) lalu keluar
 *   npm run inbox:auto -- --dry-run    -> simulasi tanpa upload / tanpa mengubah file
 */

const PATHS = {
  queue: path.join(ROOT_DIR, "data", "content_queue.json"),
  stagingDir: path.join(ROOT_DIR, "publish", "staging"),
  log: path.join(ROOT_DIR, "publish", "inbox_log.json"),
  lock: path.join(ROOT_DIR, "publish", ".inbox-auto.lock"),
};

const SENT_STATUS = "sent_to_inbox";
const RETRY_MS = 15 * 60 * 1000; // coba lagi 15 menit jika gagal / belum ada video siap
const TICK_MS = 30 * 1000;

function parseArgs(argv) {
  const options = {
    intervalHours: 4,
    activeStart: 7,
    activeEnd: 23,
    once: false,
    dryRun: false,
    force: false,
    allowNight: false,
    renderIfMissing: false,
  };
  for (const arg of argv) {
    const [key, raw] = arg.split("=");
    if (key === "--interval-hours") {
      const val = Number.parseFloat(raw);
      if (val > 0) options.intervalHours = val;
    } else if (key === "--active-start") {
      const val = Number.parseInt(raw, 10);
      if (val >= 0 && val <= 23) options.activeStart = val;
    } else if (key === "--active-end") {
      const val = Number.parseInt(raw, 10);
      if (val >= 0 && val <= 23) options.activeEnd = val;
    } else if (key === "--once") {
      options.once = true;
    } else if (key === "--dry-run") {
      options.dryRun = true;
    } else if (key === "--force") {
      options.force = true;
    } else if (key === "--allow-night") {
      options.allowNight = true;
    } else if (key === "--render-if-missing") {
      options.renderIfMissing = true;
    }
  }
  return options;
}

const options = parseArgs(process.argv.slice(2));
const intervalMs = options.intervalHours * 3600 * 1000;

function stamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
const log = (...args) => console.log(`[${stamp()}]`, ...args);
const fmt = (ms) => new Date(ms).toLocaleString();

function readLog() {
  if (!fs.existsSync(PATHS.log)) return [];
  return JSON.parse(fs.readFileSync(PATHS.log, "utf8"));
}

function appendLog(entry) {
  const entries = readLog();
  entries.push(entry);
  fs.writeFileSync(PATHS.log, `${JSON.stringify(entries, null, 2)}\n`, "utf8");
}

function lastSentMs() {
  const times = readLog()
    .filter((e) => e.ok)
    .map((e) => Date.parse(e.sent_at))
    .filter((t) => !Number.isNaN(t));
  return times.length ? Math.max(...times) : null;
}

/** Geser waktu ke dalam jam aktif (mis. 07:00-23:59 untuk activeStart=7, activeEnd=23). */
function snapToActiveWindow(ms) {
  const d = new Date(ms);
  const hour = d.getHours();
  if (hour < options.activeStart) {
    d.setHours(options.activeStart, 0, 0, 0);
  } else if (hour > options.activeEnd) {
    d.setDate(d.getDate() + 1);
    d.setHours(options.activeStart, 0, 0, 0);
  }
  return d.getTime();
}

/** Jadwal kirim berikutnya: minimal `interval` setelah kiriman terakhir, di dalam jam aktif. */
function computeNextRun(fromMs = Date.now()) {
  const last = lastSentMs();
  const earliest = last ? Math.max(last + intervalMs, fromMs) : fromMs;
  return options.allowNight ? earliest : snapToActiveWindow(earliest);
}

function pickNextItem() {
  const queue = JSON.parse(fs.readFileSync(PATHS.queue, "utf8"));
  const sentIds = new Set(readLog().filter((e) => e.ok).map((e) => e.id));
  const pending = queue.filter((item) => (item.status ?? "draft") === "draft" && !sentIds.has(item.id));
  for (const item of pending) {
    const mp4 = path.join(PATHS.stagingDir, `${item.id}.mp4`);
    if (fs.existsSync(mp4)) return { item, mp4, needsRender: false, remaining: pending.length };
    if (options.renderIfMissing) return { item, mp4, needsRender: true, remaining: pending.length };
  }
  return { item: null, needsRender: false, remaining: pending.length };
}

function renderSingleItem(id) {
  log(`🎬 MP4 untuk ${id} belum ada, me-render dulu...`);
  const script = path.join(ROOT_DIR, "renderer", "render_queue.mjs");
  const res = spawnSync(process.execPath, [script, `--id=${id}`, "--format=mp4"], {
    cwd: ROOT_DIR,
    stdio: "inherit",
  });
  return res.status === 0;
}

/** Ubah hanya nilai `status` milik item tertentu, tanpa mengubah format file lainnya. */
function markQueueStatus(id, newStatus) {
  const raw = fs.readFileSync(PATHS.queue, "utf8");
  const idMatch = new RegExp(`"id"\\s*:\\s*"${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`).exec(raw);
  if (!idMatch) throw new Error(`ID ${id} tidak ditemukan di content_queue.json`);
  const statusRe = /"status"\s*:\s*"[^"]*"/g;
  statusRe.lastIndex = idMatch.index;
  const statusMatch = statusRe.exec(raw);
  if (!statusMatch) throw new Error(`Field status untuk ${id} tidak ditemukan`);
  const updated = raw.slice(0, statusMatch.index) + `"status": "${newStatus}"` + raw.slice(statusMatch.index + statusMatch[0].length);

  const check = JSON.parse(updated).find((item) => item.id === id);
  if (check?.status !== newStatus) throw new Error(`Gagal memperbarui status ${id} (struktur JSON tidak terduga)`);
  fs.writeFileSync(PATHS.queue, updated, "utf8");
}

/** @returns {Promise<number>} waktu (ms) percobaan berikutnya */
async function sendNext() {
  const { item, mp4, needsRender, remaining } = pickNextItem();
  if (!item) {
    log(remaining > 0
      ? `⏸ ${remaining} item draft belum punya MP4. Jalankan: npm run render:staging`
      : "⏸ Semua item sudah dikirim. Tambahkan konten baru di data/content_queue.json lalu render.");
    return Date.now() + RETRY_MS;
  }

  const rel = path.relative(ROOT_DIR, mp4).replaceAll("\\", "/");
  if (options.dryRun) {
    const action = needsRender ? "render lalu kirim" : "kirim";
    log(`🧪 [dry-run] Akan ${action} ${item.id} (${rel}). Tidak ada upload / perubahan file.`);
    return computeNextRun(Date.now() + intervalMs);
  }

  if (needsRender) {
    const ok = renderSingleItem(item.id);
    if (!ok || !fs.existsSync(mp4)) {
      log(`❌ Gagal me-render ${item.id}.`);
      if (options.once) process.exitCode = 1;
      return Date.now() + RETRY_MS;
    }
  }

  log(`📤 Mengirim ${item.id} (${rel}) ke Inbox TikTok...`);
  try {
    const { publish_id, status } = await uploadVideoToInbox(mp4, { log: (msg) => log(`   ${msg.trim()}`) });
    appendLog({ id: item.id, file: rel, publish_id, status, ok: true, sent_at: new Date().toISOString() });
    markQueueStatus(item.id, SENT_STATUS);
    log(`✅ ${item.id} terkirim sebagai draft (status: ${status}). Sisa antrean: ${remaining - 1}`);
    return computeNextRun();
  } catch (err) {
    const code = err.details?.error?.code;
    appendLog({ id: item.id, file: rel, ok: false, error: code ?? err.message, sent_at: new Date().toISOString() });
    log(`❌ Gagal mengirim ${item.id}: ${err.message}`);
    if (code === "spam_risk_too_many_pending_share") {
      log("   Terlalu banyak draft menunggu di Inbox (batas TikTok 5 per 24 jam). Posting/hapus draft di HP.");
      return computeNextRun(Date.now() + intervalMs);
    }
    if (/refresh token|tiktok:auth|\.env/i.test(err.message)) {
      log("   Perlu tindakan manual. Autopilot berhenti.");
      process.exitCode = 1;
      return null;
    }
    if (options.once) process.exitCode = 1;
    return Date.now() + RETRY_MS;
  }
}

function acquireLock() {
  if (fs.existsSync(PATHS.lock)) {
    const pid = Number(fs.readFileSync(PATHS.lock, "utf8"));
    try {
      process.kill(pid, 0);
      console.error(`❌ Autopilot lain sedang berjalan (PID ${pid}). Hentikan dulu atau hapus ${PATHS.lock}`);
      process.exit(1);
    } catch {
      // proses lama sudah mati, lock basi
    }
  }
  fs.writeFileSync(PATHS.lock, String(process.pid));
  const release = () => {
    try {
      if (Number(fs.readFileSync(PATHS.lock, "utf8")) === process.pid) fs.unlinkSync(PATHS.lock);
    } catch {
      // abaikan
    }
  };
  process.on("exit", release);
  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
      log("👋 Autopilot dihentikan.");
      process.exit(0);
    });
  }
}

async function main() {
  const activeLabel = options.allowNight
    ? "24 jam"
    : `${String(options.activeStart).padStart(2, "0")}:00-${String(options.activeEnd).padStart(2, "0")}:00`;
  log(`🚀 Autopilot Inbox TikTok | interval ${options.intervalHours} jam | jam aktif ${activeLabel}${options.dryRun ? " | DRY-RUN" : ""}`);

  if (!options.dryRun) acquireLock();

  let nextRun = options.force ? Date.now() : computeNextRun();

  if (options.once) {
    if (nextRun > Date.now()) {
      log(`⏳ Belum waktunya. Jadwal kirim berikutnya: ${fmt(nextRun)} (pakai --force untuk kirim sekarang).`);
      return;
    }
    await sendNext();
    return;
  }

  log(nextRun <= Date.now() ? "▶ Waktunya mengirim sekarang." : `⏳ Kiriman berikutnya: ${fmt(nextRun)}`);
  log("   Biarkan jendela ini terbuka. Tekan Ctrl+C untuk berhenti.");

  let busy = false;
  const tick = async () => {
    if (busy || Date.now() < nextRun) return;
    busy = true;
    try {
      const next = await sendNext();
      if (next === null) {
        clearInterval(timer);
        return;
      }
      nextRun = next;
      log(`⏳ Kiriman berikutnya: ${fmt(nextRun)}`);
    } finally {
      busy = false;
    }
  };
  // Cek tiap 30 detik (tetap akurat walau laptop sempat sleep)
  const timer = setInterval(tick, TICK_MS);
  await tick();
}

main().catch((err) => {
  log("❌ Autopilot error:", err.message);
  process.exitCode = 1;
});
