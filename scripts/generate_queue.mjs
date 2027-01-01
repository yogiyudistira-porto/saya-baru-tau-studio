import fs from "node:fs";
import path from "node:path";
import { ROOT_DIR, loadEnv } from "../lib/tiktok.mjs";

/**
 * Generate 1 batch (6 item: 1 per kategori) konten baru memakai Gemini API (gratis)
 * dan menambahkannya ke data/content_queue.json.
 *
 *   npm run queue:generate                  -> selalu generate 6 item baru (-02, -03, ...)
 *   npm run queue:generate -- --min-draft=1 -> hanya generate jika sisa draft < 1
 */

const PATHS = {
  palettes: path.join(ROOT_DIR, "config", "palettes.json"),
  queue: path.join(ROOT_DIR, "data", "content_queue.json"),
};

const CATEGORY_ORDER = [
  { key: "sejarah-budaya", prefixId: "sb" },
  { key: "musik", prefixId: "mk" },
  { key: "fashion", prefixId: "fa" },
  { key: "umum", prefixId: "um" },
  { key: "filsafat", prefixId: "fi" },
  { key: "sastra", prefixId: "sa" },
];

function parseArgs(argv) {
  const options = { minDraft: null, dryRun: false };
  for (const arg of argv) {
    const [key, raw] = arg.split("=");
    if (key === "--min-draft") {
      const val = Number.parseInt(raw, 10);
      if (!Number.isNaN(val) && val >= 0) options.minDraft = val;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    }
  }
  return options;
}

function nextIdForCategory(queue, prefixId) {
  let maxNum = 0;
  const re = new RegExp(`^${prefixId}-(\\d+)$`, "i");
  for (const item of queue) {
    const m = re.exec(String(item.id ?? ""));
    if (m) maxNum = Math.max(maxNum, Number.parseInt(m[1], 10));
  }
  return `${prefixId}-${String(maxNum + 1).padStart(2, "0")}`;
}

function cleanText(text) {
  return String(text ?? "")
    .replace(/\s*[—–]\s*/g, ", ")
    .replace(/\s+/g, " ")
    .trim();
}

function buildPrompt(targets, existingHooks) {
  const targetList = targets.map((t) => `- id: "${t.id}", category: "${t.category}"`).join("\n");
  const avoidList = existingHooks.slice(-30).map((h) => `- ${h}`).join("\n");

  return `Kamu adalah penulis naskah konten video pendek edukatif & komedi "Saya Baru Tau Studio" berbahasa Indonesia.

Buatkan tepat ${targets.length} item konten BARU dalam format JSON array dengan urutan id dan category persis berikut:
${targetList}

Aturan WAJIB untuk setiap item:
1. Bahasa Indonesia yang natural, singkat, padat, mudah dibaca di layar HP (video 10-16 detik).
2. DILARANG memakai tanda em-dash (—) atau en-dash (–). Gunakan koma atau titik.
3. Tanpa CTA sama sekali (isi field "cta" selalu "").
4. Fakta harus akurat, menarik, dan umum diketahui/terverifikasi (bukan hoaks atau terlalu teknis).
5. Untuk kategori "musik": fokus ke fakta umum tokoh, band, lagu ikonik, atau festival musik (BUKAN teknis audio/mixing).
6. Untuk 5 kategori fakta ("sejarah-budaya", "musik", "fashion", "umum", "filsafat"):
   - "prefix": selalu "Saya baru tau"
   - "hook": lanjutan langsung kalimat "Saya baru tau ..." (diawali huruf kecil kecuali nama orang/tempat, 1 kalimat singkat 12-22 kata, diakhiri titik).
   - "points": array berisi tepat 3 kalimat penjelasan singkat (masing-masing 12-22 kata).
7. Untuk kategori "sastra" (format komedi 2 slide):
   - "prefix": selalu "Versi Pujangga"
   - "hook": 1 kalimat sehari-hari yang sangat sederhana & singkat (3-6 kata, TANPA tanda kutip, contoh: "Saya mau tidur." atau "Saya lupa bawa dompet.").
   - "points": array berisi tepat 3 variasi terjemahan kalimat hook tersebut dalam bahasa sastra Indonesia yang sangat dramatis, puitis, dan lucu (masing-masing 16-26 kata).
8. "hashtags": array berisi 4-5 hashtag relevan huruf kecil diawali "#".
9. JANGAN mengulang topik yang sudah pernah dipakai berikut:
${avoidList || "- (belum ada)"}

Kembalikan HANYA JSON array valid tanpa markdown atau teks lain, dengan skema tiap objek:
{
  "id": "...",
  "category": "...",
  "prefix": "...",
  "hook": "...",
  "points": ["...", "...", "..."],
  "hashtags": ["#...", "#...", "#...", "#..."]
}`;
}

async function callGemini(apiKey, model, prompt) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.9,
        responseMimeType: "application/json",
      },
    }),
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(`Gemini API gagal (HTTP ${res.status}): ${data.error?.message ?? JSON.stringify(data)}`);
  }

  const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) {
    throw new Error("Respons Gemini kosong.");
  }

  const cleaned = text.replace(/^```(?:json)?\s*|\s*```$/g, "").trim();
  return JSON.parse(cleaned);
}

function normalizeItems(rawItems, targets, palettes) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new Error("Output Gemini bukan array JSON yang valid.");
  }

  const byCategory = new Map(rawItems.map((it) => [it.category, it]));
  const result = [];

  for (const target of targets) {
    const src = byCategory.get(target.category);
    if (!src) throw new Error(`Kategori "${target.category}" tidak ada di hasil Gemini.`);
    if (!palettes[target.category]) throw new Error(`Kategori tidak dikenal: "${target.category}"`);

    const isSastra = target.category === "sastra";
    let hook = cleanText(src.hook);
    if (isSastra) hook = hook.replace(/^["'“”]+|["'“”]+$/g, "").trim();

    const points = Array.isArray(src.points) ? src.points.map(cleanText).filter(Boolean).slice(0, 3) : [];
    if (!hook || points.length < 3) {
      throw new Error(`Item "${target.id}" kurang lengkap (hook/3 points wajib ada).`);
    }

    const hashtags = (Array.isArray(src.hashtags) ? src.hashtags : [])
      .map((tag) => String(tag).trim().toLowerCase().replace(/^#*/, "#"))
      .filter((tag) => tag.length > 1)
      .slice(0, 5);
    if (hashtags.length === 0) hashtags.push("#sayabarutau", `#${target.category.replace(/-/g, "")}`);

    result.push({
      id: target.id,
      category: target.category,
      platforms: ["tiktok", "instagram_reels"],
      prefix: isSastra ? "Versi Pujangga" : "Saya baru tau",
      hook,
      points,
      cta: "",
      hashtags,
      status: "draft",
    });
  }

  return result;
}

async function main() {
  loadEnv();
  const options = parseArgs(process.argv.slice(2));
  const palettes = JSON.parse(fs.readFileSync(PATHS.palettes, "utf8"));
  const queue = JSON.parse(fs.readFileSync(PATHS.queue, "utf8"));

  const draftCount = queue.filter((item) => (item.status ?? "draft") === "draft").length;
  if (options.minDraft !== null && draftCount >= options.minDraft) {
    console.log(`✓ Masih ada ${draftCount} item draft (batas minimal: ${options.minDraft}). Tidak perlu generate.`);
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    if (options.minDraft !== null) {
      console.warn("⚠ Antrean draft habis, tapi GEMINI_API_KEY belum diisi. Lewati auto-generate.");
      return;
    }
    throw new Error("GEMINI_API_KEY belum diisi di .env atau GitHub Secrets.");
  }

  const targets = CATEGORY_ORDER.map(({ key, prefixId }) => ({
    id: nextIdForCategory(queue, prefixId),
    category: key,
  }));
  const existingHooks = queue.map((item) => `[${item.category}] ${item.hook}`);
  const model = process.env.GEMINI_MODEL || "gemini-2.5-flash";

  console.log(`✨ Membuat ${targets.length} konten baru via Gemini (${model}): ${targets.map((t) => t.id).join(", ")}...`);
  if (options.dryRun) {
    console.log("🧪 [dry-run] Tidak memanggil API dan tidak mengubah content_queue.json.");
    return;
  }

  const rawItems = await callGemini(apiKey, model, buildPrompt(targets, existingHooks));
  const newItems = normalizeItems(rawItems, targets, palettes);

  const updated = [...queue, ...newItems];
  fs.writeFileSync(PATHS.queue, `${JSON.stringify(updated, null, 2)}\n`, "utf8");

  for (const item of newItems) {
    console.log(`✓ ${item.id} (${item.category}): ${item.hook}`);
  }
  console.log(`\n✅ ${newItems.length} konten baru ditambahkan ke data/content_queue.json.`);
}

main().catch((err) => {
  console.error("✗ Gagal generate konten:", err.message);
  process.exitCode = 1;
});
