import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

const PATHS = {
  palettes: path.join(ROOT_DIR, "config", "palettes.json"),
  queue: path.join(ROOT_DIR, "data", "content_queue.json"),
  planJson: path.join(ROOT_DIR, "publish", "schedule_plan.json"),
  planTxt: path.join(ROOT_DIR, "publish", "schedule_plan.txt"),
};

function parseArgs(argv) {
  const options = {
    intervalHours: 4,
    activeStart: 7,  // 07:00
    activeEnd: 23,   // 23:00
    allowNight: false,
    maxItems: null,  // default: seluruh antrean belum published
    start: null,
  };

  for (const arg of argv) {
    if (arg.startsWith("--interval-hours=")) {
      const val = Number.parseFloat(arg.split("=")[1]);
      if (!Number.isNaN(val) && val > 0) options.intervalHours = val;
    } else if (arg.startsWith("--active-start=")) {
      const val = Number.parseInt(arg.split("=")[1], 10);
      if (!Number.isNaN(val) && val >= 0 && val <= 23) options.activeStart = val;
    } else if (arg.startsWith("--active-end=")) {
      const val = Number.parseInt(arg.split("=")[1], 10);
      if (!Number.isNaN(val) && val >= 0 && val <= 23) options.activeEnd = val;
    } else if (arg === "--allow-night") {
      options.allowNight = true;
    } else if (arg.startsWith("--limit=")) {
      const val = Number.parseInt(arg.split("=")[1], 10);
      if (!Number.isNaN(val) && val > 0) options.maxItems = val;
    } else if (arg.startsWith("--start=")) {
      options.start = arg.slice("--start=".length);
    }
  }

  return options;
}

function roundUpToFiveMinutes(date) {
  const result = new Date(date.getTime());
  result.setSeconds(0, 0);
  const remainder = result.getMinutes() % 5;
  if (remainder !== 0) {
    result.setMinutes(result.getMinutes() + (5 - remainder));
  }
  return result;
}

function snapToActiveWindow(date, activeStart, activeEnd) {
  const result = new Date(date.getTime());
  const hourDecimal = result.getHours() + result.getMinutes() / 60;

  if (hourDecimal < activeStart) {
    result.setHours(activeStart, 0, 0, 0);
  } else if (hourDecimal > activeEnd) {
    result.setDate(result.getDate() + 1);
    result.setHours(activeStart, 0, 0, 0);
  }
  return result;
}

function formatLocal(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function countWords(text) {
  return String(text ?? "").trim().split(/\s+/).filter(Boolean).length;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function estimateDurationSec(item) {
  if (item.category === "sastra") {
    const pointsText = Array.isArray(item.points) ? item.points.join(" ") : "";
    const slide1 = item.slide1_sec ?? 3;
    const slide2 = item.slide2_sec ?? clamp(Math.round(countWords(pointsText) / 4.2 + 2.5), 10, 15);
    return slide1 + slide2;
  }
  const intro = item.intro_sec ?? 2.2;
  const fade = 0.4;
  const allText = [item.prefix ?? "", item.hook ?? "", ...(item.points ?? [])].join(" ");
  const content = typeof item.duration_sec === "number" && item.duration_sec > 0
    ? item.duration_sec
    : clamp(Math.round(countWords(allText) / 4.5 + 2.5), 11, 16);
  return Math.round((intro + content - fade) * 10) / 10;
}

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readJson(filePath) {
  const raw = await fs.readFile(filePath, "utf8");
  return JSON.parse(raw);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const palettes = await readJson(PATHS.palettes);
  const queue = await readJson(PATHS.queue);

  if (!Array.isArray(queue)) {
    throw new Error("data/content_queue.json harus berupa array JSON.");
  }

  let cursor = options.start ? new Date(options.start) : roundUpToFiveMinutes(new Date());
  if (Number.isNaN(cursor.getTime())) {
    throw new Error(`Format --start tidak valid: "${options.start}"`);
  }

  // Lewati item yang sudah diposting atau sudah dikirim ke Inbox TikTok oleh autopilot
  let candidates = queue.filter((item) => !["published", "sent_to_inbox"].includes(item.status));
  if (options.maxItems) {
    candidates = candidates.slice(0, options.maxItems);
  }

  const slots = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const item = candidates[i];
    if (i > 0) {
      cursor = new Date(cursor.getTime() + options.intervalHours * 3600 * 1000);
    }
    if (!options.allowNight) {
      cursor = snapToActiveWindow(cursor, options.activeStart, options.activeEnd);
    }

    const mp4Rel = path.posix.join("publish", "staging", `${item.id}.mp4`);
    const capRel = path.posix.join("publish", "captions", `${item.id}.txt`);
    const pngAssets = item.category === "sastra"
      ? [
          path.posix.join("publish", "staging", `${item.id}-slide1.png`),
          path.posix.join("publish", "staging", `${item.id}-slide2.png`),
        ]
      : [
          path.posix.join("publish", "staging", `${item.id}-intro.png`),
          path.posix.join("publish", "staging", `${item.id}.png`),
        ];

    const [mp4Ready, captionReady, pngStates] = await Promise.all([
      fileExists(path.join(ROOT_DIR, mp4Rel)),
      fileExists(path.join(ROOT_DIR, capRel)),
      Promise.all(pngAssets.map((rel) => fileExists(path.join(ROOT_DIR, rel)))),
    ]);

    const durationSec = estimateDurationSec(item);

    slots.push({
      slot: i + 1,
      scheduled_at_local: formatLocal(cursor),
      scheduled_at_iso: cursor.toISOString(),
      id: item.id,
      category: item.category,
      category_label: palettes[item.category]?.label ?? item.category,
      duration_sec: durationSec,
      platforms: item.platforms ?? ["tiktok", "instagram_reels"],
      status: item.status ?? "draft",
      publish_mode: "manual_schedule_tiktok_studio",
      assets: {
        mp4: mp4Rel,
        mp4_ready: mp4Ready,
        png: pngAssets,
        png_ready: pngStates.every(Boolean),
        caption: capRel,
        caption_ready: captionReady,
      },
      preview_hook: item.category === "sastra"
        ? `${item.hook ?? ""} (${item.prefix ?? ""})`.trim()
        : `${item.prefix ?? ""} ${item.hook ?? ""}`.trim(),
    });
  }

  const activeLabel = options.allowNight
    ? "24 jam penuh"
    : `${String(options.activeStart).padStart(2, "0")}:00-${String(options.activeEnd).padStart(2, "0")}:00`;

  const plan = {
    generated_at_local: formatLocal(new Date()),
    interval_hours: options.intervalHours,
    active_hours: activeLabel,
    scheduled_count: slots.length,
    note: "Rencana lokal siap dijadwalkan manual di TikTok Studio / Instagram. Belum diposting ke platform.",
    slots,
  };

  await fs.mkdir(path.dirname(PATHS.planJson), { recursive: true });
  await fs.writeFile(PATHS.planJson, `${JSON.stringify(plan, null, 2)}\n`, "utf8");

  const lines = [
    "RENCANA JADWAL POSTING LOKAL - SAYA BARU TAU STUDIO",
    `Interval  : setiap ${options.intervalHours} jam | Jam aktif: ${activeLabel}`,
    "Status    : Belum terkirim ke TikTok/Instagram (jadwalkan di TikTok Studio)",
    "=".repeat(68),
    "",
  ];

  for (const slot of slots) {
    const mediaStatus = slot.assets.mp4_ready
      ? `MP4 siap (${slot.assets.mp4}, ${slot.duration_sec} detik)`
      : slot.assets.png_ready
        ? `PNG siap, MP4 belum ada (${slot.assets.png.join(", ")})`
        : "Asset belum dirender";
    lines.push(
      `[Slot ${slot.slot}] ${slot.scheduled_at_local}`,
      `  ID      : ${slot.id} (${slot.category_label})`,
      `  Hook    : ${slot.preview_hook}`,
      `  Media   : ${mediaStatus}`,
      `  Caption : ${slot.assets.caption} (${slot.assets.caption_ready ? "siap" : "belum ada"})`,
      ""
    );
  }

  await fs.writeFile(PATHS.planTxt, `${lines.join("\n")}\n`, "utf8");

  console.log(`✓ Rencana jadwal dibuat (${slots.length} slot | jam aktif: ${activeLabel}):`);
  console.log("  - publish/schedule_plan.json");
  console.log("  - publish/schedule_plan.txt");
  for (const slot of slots) {
    console.log(`  Slot ${slot.slot} | ${slot.scheduled_at_local} → ${slot.id} (${slot.duration_sec}d, ${slot.assets.mp4_ready ? "MP4 OK" : "PNG only"})`);
  }
}

main().catch((error) => {
  console.error("✗ Gagal membuat rencana jadwal:", error.message);
  process.exitCode = 1;
});
