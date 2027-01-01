import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn, spawnSync } from "node:child_process";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

const PATHS = {
  palettes: path.join(ROOT_DIR, "config", "palettes.json"),
  queue: path.join(ROOT_DIR, "data", "content_queue.json"),
  template: path.join(ROOT_DIR, "renderer", "template.html"),
  captionsDir: path.join(ROOT_DIR, "publish", "captions"),
  stagingDir: path.join(ROOT_DIR, "publish", "staging"),
  audioDir: path.join(ROOT_DIR, "assets", "audio"),
};

const CANVAS = { width: 1080, height: 1920 };
const INTRO_SLIDE_SEC = 2.2;
const CROSSFADE_SEC = 0.4;
const SASTRA_SLIDE1_SEC = 3;

function countWords(text) {
  return String(text ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function computeDurations(item) {
  if (item.category === "sastra") {
    const pointsText = Array.isArray(item.points) ? item.points.join(" ") : "";
    const slide1 = item.slide1_sec ?? SASTRA_SLIDE1_SEC;
    const slide2 = item.slide2_sec ?? clamp(Math.round(countWords(pointsText) / 4.2 + 2.5), 10, 15);
    return { slide1, slide2, total: slide1 + slide2 };
  }

  const allText = [
    item.prefix ?? "",
    item.hook ?? "",
    ...(Array.isArray(item.points) ? item.points : []),
  ].join(" ");
  const intro = item.intro_sec ?? INTRO_SLIDE_SEC;
  const content = typeof item.duration_sec === "number" && item.duration_sec > 0
    ? item.duration_sec
    : clamp(Math.round(countWords(allText) / 4.5 + 2.5), 11, 16);
  const total = Math.round((intro + content - CROSSFADE_SEC) * 10) / 10;
  return { intro, content, fade: CROSSFADE_SEC, total };
}

function parseArgs(argv) {
  const options = {
    format: "both", // png | mp4 | both
    category: null,
    id: null,
    limit: null,
    captionsOnly: false,
  };

  for (const arg of argv) {
    if (arg.startsWith("--format=")) {
      options.format = arg.split("=")[1].toLowerCase();
    } else if (arg.startsWith("--category=")) {
      options.category = arg.split("=")[1].toLowerCase();
    } else if (arg.startsWith("--id=")) {
      options.id = arg.split("=")[1].toLowerCase();
    } else if (arg.startsWith("--limit=")) {
      const value = Number.parseInt(arg.split("=")[1], 10);
      if (!Number.isNaN(value) && value > 0) options.limit = value;
    } else if (arg === "--captions-only") {
      options.captionsOnly = true;
    }
  }

  if (!["png", "mp4", "both"].includes(options.format)) {
    throw new Error(`Format tidak valid: "${options.format}". Gunakan png, mp4, atau both.`);
  }
  return options;
}

function resolveFfmpeg() {
  const probe = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" });
  if (probe.status === 0) return "ffmpeg";

  // Fallback lokasi WinGet di Windows (agar langsung jalan walau terminal belum di-restart)
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    const candidates = [
      path.join(localAppData, "Microsoft", "WinGet", "Links", "ffmpeg.exe"),
    ];
    const pkgRoot = path.join(localAppData, "Microsoft", "WinGet", "Packages");
    if (fsSync.existsSync(pkgRoot)) {
      for (const entry of fsSync.readdirSync(pkgRoot)) {
        if (!entry.toLowerCase().includes("ffmpeg")) continue;
        const entryDir = path.join(pkgRoot, entry);
        for (const sub of fsSync.readdirSync(entryDir)) {
          candidates.push(path.join(entryDir, sub, "bin", "ffmpeg.exe"));
        }
      }
    }
    for (const candidate of candidates) {
      if (fsSync.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function resolveAudioTrack(category) {
  if (!fsSync.existsSync(PATHS.audioDir)) return null;
  const exts = [".mp3", ".m4a", ".wav"];
  const names = [category, "default"].filter(Boolean);
  for (const name of names) {
    for (const ext of exts) {
      const candidate = path.join(PATHS.audioDir, `${name}${ext}`);
      if (fsSync.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function runFfmpeg(ffmpegBin, args, label) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegBin, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${label} gagal (exit ${code}): ${stderr.slice(-400)}`));
      }
    });
  });
}

function buildAudioSpec(audioPath, totalSec) {
  if (audioPath) {
    const fadeStart = Math.max(0, totalSec - 1).toFixed(2);
    return {
      inputArgs: ["-stream_loop", "-1", "-i", audioPath],
      filter: `;[2:a]atrim=0:${totalSec},asetpts=N/SR/TB,volume=0.18,afade=t=out:st=${fadeStart}:d=1[a]`,
      outputArgs: ["-map", "[a]", "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2"],
    };
  }
  // Track audio hening AAC agar editor TikTok/Reels memuat video lebih lancar
  return {
    inputArgs: ["-f", "lavfi", "-t", String(totalSec), "-i", "anullsrc=channel_layout=stereo:sample_rate=44100"],
    filter: "",
    outputArgs: ["-map", "2:a", "-c:a", "aac", "-b:a", "64k", "-shortest"],
  };
}

function encodeMp4WithCrossfade(ffmpegBin, slide1Path, slide2Path, mp4Path, d1, d2, fadeSec = CROSSFADE_SEC, audioPath = null) {
  const offset = Math.max(0.1, d1 - fadeSec).toFixed(2);
  const totalSec = Math.round((d1 + d2 - fadeSec) * 100) / 100;
  const audio = buildAudioSpec(audioPath, totalSec);
  const args = [
    "-y",
    "-loop", "1", "-t", String(d1), "-i", slide1Path,
    "-loop", "1", "-t", String(d2), "-i", slide2Path,
    ...audio.inputArgs,
    "-filter_complex",
    `[0:v]fps=30,setsar=1,format=yuv420p[v0];[1:v]fps=30,setsar=1,format=yuv420p[v1];[v0][v1]xfade=transition=fade:duration=${fadeSec}:offset=${offset},format=yuv420p[v]${audio.filter}`,
    "-map", "[v]",
    "-c:v", "libx264",
    "-preset", "medium",
    "-crf", "20",
    ...audio.outputArgs,
    "-movflags", "+faststart",
    mp4Path,
  ];
  return runFfmpeg(ffmpegBin, args, "FFmpeg crossfade");
}

function encodeMp4FromTwoSlides(ffmpegBin, slide1Path, slide2Path, mp4Path, d1 = 2.5, d2 = 7.5, audioPath = null) {
  const totalSec = Math.round((d1 + d2) * 100) / 100;
  const audio = buildAudioSpec(audioPath, totalSec);
  const args = [
    "-y",
    "-loop", "1", "-t", String(d1), "-i", slide1Path,
    "-loop", "1", "-t", String(d2), "-i", slide2Path,
    ...audio.inputArgs,
    "-filter_complex",
    `[0:v]fps=30,setsar=1[v0];[1:v]fps=30,setsar=1[v1];[v0][v1]concat=n=2:v=1:a=0,format=yuv420p[v]${audio.filter}`,
    "-map", "[v]",
    "-c:v", "libx264",
    "-preset", "medium",
    "-crf", "20",
    ...audio.outputArgs,
    "-movflags", "+faststart",
    mp4Path,
  ];
  return runFfmpeg(ffmpegBin, args, "FFmpeg 2-slide");
}

function formatCaptionFile(item, categoryMeta) {
  const tags = Array.isArray(item.hashtags) ? item.hashtags.join(" ") : "";
  const platforms = Array.isArray(item.platforms) ? item.platforms.join(", ") : "-";
  const headline = item.category === "sastra"
    ? [item.hook, item.prefix].filter(Boolean).join("\n\n").trim()
    : [item.prefix, item.hook].filter(Boolean).join(" ").trim();
  const points = Array.isArray(item.points) ? item.points.map((p) => `- ${p}`).join("\n") : "";

  const blocks = [
    [
      `ID        : ${item.id}`,
      `Kategori  : ${categoryMeta?.label ?? item.category}`,
      `Platform  : ${platforms}`,
      `Status    : ${item.status ?? "draft"}`,
    ].join("\n"),
    headline,
  ];
  if (points) blocks.push(points);
  if (item.cta && item.cta.trim()) blocks.push(item.cta.trim());
  if (tags) blocks.push(tags);

  return `${blocks.join("\n\n")}\n`;
}

async function readJson(filePath) {
  const raw = await fs.readFile(filePath, "utf8");
  return JSON.parse(raw);
}

async function launchBrowser(chromium) {
  // Prioritaskan Chrome/Edge lokal (ringan, tanpa perlu unduh Chromium tambahan)
  for (const channel of ["msedge", "chrome"]) {
    try {
      return await chromium.launch({ headless: true, channel });
    } catch {
      // lanjut coba opsi berikutnya
    }
  }
  return await chromium.launch({ headless: true });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const palettes = await readJson(PATHS.palettes);
  const queue = await readJson(PATHS.queue);

  await fs.mkdir(PATHS.captionsDir, { recursive: true });
  await fs.mkdir(PATHS.stagingDir, { recursive: true });

  let items = Array.isArray(queue) ? queue : [];
  if (options.category) {
    items = items.filter((item) => item.category.toLowerCase() === options.category);
  }
  if (options.id) {
    items = items.filter((item) => item.id.toLowerCase() === options.id);
  }
  if (options.limit) {
    items = items.slice(0, options.limit);
  }

  if (items.length === 0) {
    console.log("Tidak ada item yang cocok dengan filter yang diberikan.");
    return;
  }

  for (const item of items) {
    const captionPath = path.join(PATHS.captionsDir, `${item.id}.txt`);
    await fs.writeFile(captionPath, formatCaptionFile(item, palettes[item.category]), "utf8");
  }
  console.log(`✓ ${items.length} file caption ditulis ke publish/captions/`);

  if (options.captionsOnly) {
    return;
  }

  const wantsMp4 = options.format === "mp4" || options.format === "both";
  const ffmpegBin = wantsMp4 ? resolveFfmpeg() : null;
  if (wantsMp4 && !ffmpegBin) {
    console.warn("⚠ FFmpeg tidak ditemukan di PATH. Render MP4 dilewati; hanya menghasilkan PNG.");
  }

  let chromium;
  try {
    ({ chromium } = await import("playwright-core"));
  } catch {
    try {
      ({ chromium } = await import("playwright"));
    } catch {
      console.error("✗ Paket 'playwright-core' belum terpasang.");
      console.error("  Jalankan: npm install");
      process.exitCode = 1;
      return;
    }
  }

  const browser = await launchBrowser(chromium);
  const page = await browser.newPage({
    viewport: CANVAS,
    deviceScaleFactor: 1,
  });

  await page.goto(pathToFileURL(PATHS.template).href, { waitUntil: "load" });

  let renderedPng = 0;
  let renderedMp4 = 0;

  try {
    for (const item of items) {
      const palette = palettes[item.category];
      if (!palette) {
        console.warn(`⚠ Lewati ${item.id}: kategori "${item.category}" tidak ada di config/palettes.json`);
        continue;
      }

      await page.evaluate(({ item, palette, slide }) => {
        const root = document.documentElement;
        root.style.setProperty("--bg", palette.bg);
        root.style.setProperty("--accent", palette.accent);
        root.style.setProperty("--text", palette.text);

        document.body.dataset.category = item.category;
        if (slide) {
          document.body.dataset.slide = String(slide);
        } else {
          delete document.body.dataset.slide;
        }
        document.getElementById("category-label").textContent = palette.label ?? item.category;
        document.getElementById("prefix").textContent = item.prefix ?? "Saya baru tau";
        document.getElementById("hook").textContent = item.hook ?? "";
        const ctaEl = document.getElementById("cta");
        if (ctaEl) ctaEl.textContent = item.cta ?? "";

        const pointsEl = document.getElementById("points");
        pointsEl.innerHTML = "";
        for (const point of item.points ?? []) {
          const li = document.createElement("li");
          li.textContent = point;
          pointsEl.appendChild(li);
        }
      }, { item, palette, slide: item.category === "sastra" ? 1 : null });

      const durations = computeDurations(item);
      const audioPath = resolveAudioTrack(item.category);
      const audioLabel = audioPath ? `BGM: ${path.basename(audioPath)}` : "audio hening";

      if (item.category === "sastra") {
        const slide1Path = path.join(PATHS.stagingDir, `${item.id}-slide1.png`);
        const slide2Path = path.join(PATHS.stagingDir, `${item.id}-slide2.png`);
        await page.screenshot({ path: slide1Path, fullPage: false, type: "png" });
        renderedPng += 1;

        await page.evaluate(() => {
          document.body.dataset.slide = "2";
        });
        await page.screenshot({ path: slide2Path, fullPage: false, type: "png" });
        renderedPng += 1;

        if (wantsMp4 && ffmpegBin) {
          const mp4Path = path.join(PATHS.stagingDir, `${item.id}.mp4`);
          await encodeMp4FromTwoSlides(
            ffmpegBin,
            slide1Path,
            slide2Path,
            mp4Path,
            durations.slide1,
            durations.slide2,
            audioPath
          );
          renderedMp4 += 1;

          if (options.format === "mp4") {
            await fs.unlink(slide1Path);
            await fs.unlink(slide2Path);
          }
        }
        console.log(`✓ ${item.id} (${item.category}, 2 slide: ${durations.slide1}d + ${durations.slide2}d = ${durations.total}d, ${audioLabel}) → publish/staging/`);
      } else {
        const introPath = path.join(PATHS.stagingDir, `${item.id}-intro.png`);
        const pngPath = path.join(PATHS.stagingDir, `${item.id}.png`);

        await page.evaluate(() => {
          document.body.dataset.slide = "intro";
        });
        await page.screenshot({ path: introPath, fullPage: false, type: "png" });
        renderedPng += 1;

        await page.evaluate(() => {
          delete document.body.dataset.slide;
        });
        await page.screenshot({ path: pngPath, fullPage: false, type: "png" });
        renderedPng += 1;

        if (wantsMp4 && ffmpegBin) {
          const mp4Path = path.join(PATHS.stagingDir, `${item.id}.mp4`);
          await encodeMp4WithCrossfade(
            ffmpegBin,
            introPath,
            pngPath,
            mp4Path,
            durations.intro,
            durations.content,
            durations.fade,
            audioPath
          );
          renderedMp4 += 1;

          if (options.format === "mp4") {
            await fs.unlink(introPath);
            await fs.unlink(pngPath);
          }
        }

        console.log(`✓ ${item.id} (${item.category}, intro ${durations.intro}d → fade → ${durations.content}d = ${durations.total}d, ${audioLabel}) → publish/staging/`);
      }
    }
  } finally {
    await browser.close();
  }

  console.log(`\nSelesai! PNG: ${renderedPng} | MP4: ${renderedMp4} | Caption: ${items.length}`);
}

main().catch((error) => {
  console.error("✗ Render gagal:", error.message);
  process.exitCode = 1;
});
