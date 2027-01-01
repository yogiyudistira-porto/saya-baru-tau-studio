import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

const PATHS = {
  palettes: path.join(ROOT_DIR, "config", "palettes.json"),
  queue: path.join(ROOT_DIR, "data", "content_queue.json"),
  captionsDir: path.join(ROOT_DIR, "publish", "captions"),
};

async function readJson(filePath) {
  const raw = await fs.readFile(filePath, "utf8");
  return JSON.parse(raw);
}

function validateItem(item, palettes) {
  const required = ["id", "category", "prefix", "hook", "points", "hashtags"];
  const missing = required.filter((field) => {
    const value = item[field];
    if (Array.isArray(value)) return value.length === 0;
    return !value;
  });

  if (missing.length > 0) {
    throw new Error(`Item "${item.id ?? "(tanpa id)"}" kekurangan field: ${missing.join(", ")}`);
  }
  if (!palettes[item.category]) {
    throw new Error(`Item "${item.id}" memakai kategori tidak dikenal: "${item.category}"`);
  }
}

function formatCaption(item, palette) {
  const platforms = Array.isArray(item.platforms) ? item.platforms.join(", ") : "-";
  const headline = item.category === "sastra"
    ? [item.hook, item.prefix].filter(Boolean).join("\n\n").trim()
    : [item.prefix, item.hook].filter(Boolean).join(" ").trim();
  const points = item.points.map((point) => `- ${point}`).join("\n");
  const hashtags = item.hashtags.join(" ");

  const blocks = [
    [
      `ID        : ${item.id}`,
      `Kategori  : ${palette.label}`,
      `Platform  : ${platforms}`,
      `Status    : ${item.status ?? "draft"}`,
    ].join("\n"),
    headline,
    points,
  ];
  if (item.cta && item.cta.trim()) {
    blocks.push(item.cta.trim());
  }
  if (hashtags) {
    blocks.push(hashtags);
  }
  return `${blocks.join("\n\n")}\n`;
}

async function main() {
  const palettes = await readJson(PATHS.palettes);
  const queue = await readJson(PATHS.queue);

  if (!Array.isArray(queue)) {
    throw new Error("data/content_queue.json harus berupa array JSON.");
  }

  await fs.mkdir(PATHS.captionsDir, { recursive: true });

  const ids = new Set();
  for (const item of queue) {
    validateItem(item, palettes);
    if (ids.has(item.id)) {
      throw new Error(`ID duplikat ditemukan: "${item.id}"`);
    }
    ids.add(item.id);

    const outPath = path.join(PATHS.captionsDir, `${item.id}.txt`);
    await fs.writeFile(outPath, formatCaption(item, palettes[item.category]), "utf8");
    console.log(`✓ ${item.id} (${item.category}) → publish/captions/${item.id}.txt`);
  }

  console.log(`\nSelesai! ${queue.length} caption ditulis ke publish/captions/.`);
}

main().catch((error) => {
  console.error("✗ Gagal membangun caption:", error.message);
  process.exitCode = 1;
});
