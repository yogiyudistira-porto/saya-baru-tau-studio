import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, "..");
export const ENV_PATH = path.join(ROOT_DIR, ".env");
export const TOKEN_PATH = path.join(ROOT_DIR, "config", "tiktok-token.json");
const TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/";

// Perbarui token jika sisa masa berlakunya kurang dari 5 menit
const EXPIRY_MARGIN_MS = 5 * 60 * 1000;

export function loadEnv() {
  if (!fs.existsSync(ENV_PATH)) return;
  for (const line of fs.readFileSync(ENV_PATH, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex === -1) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    const val = trimmed.slice(eqIndex + 1).trim().replace(/^["']|["']$/g, "");
    if (process.env[key] === undefined) process.env[key] = val;
  }
}

export function getClientCredentials() {
  loadEnv();
  const clientKey = process.env.TIKTOK_CLIENT_KEY;
  const clientSecret = process.env.TIKTOK_CLIENT_SECRET;
  if (!clientKey || !clientSecret) {
    throw new Error("TIKTOK_CLIENT_KEY atau TIKTOK_CLIENT_SECRET belum diisi di .env (lihat .env.example)");
  }
  return { clientKey, clientSecret };
}

/**
 * Simpan respons token TikTok + timestamp absolut kedaluwarsa.
 * `expires_in` dari TikTok bersifat relatif (detik), jadi kita catat waktu perolehannya.
 */
export function saveToken(data, obtainedAt = Date.now()) {
  const token = {
    ...data,
    obtained_at: new Date(obtainedAt).toISOString(),
    expires_at: new Date(obtainedAt + Number(data.expires_in ?? 0) * 1000).toISOString(),
    refresh_expires_at: new Date(obtainedAt + Number(data.refresh_expires_in ?? 0) * 1000).toISOString(),
  };
  fs.mkdirSync(path.dirname(TOKEN_PATH), { recursive: true });
  fs.writeFileSync(TOKEN_PATH, `${JSON.stringify(token, null, 2)}\n`, "utf8");
  return token;
}

export function readToken() {
  if (!fs.existsSync(TOKEN_PATH)) {
    throw new Error("Token belum ada. Jalankan dulu: npm run tiktok:auth");
  }
  const token = JSON.parse(fs.readFileSync(TOKEN_PATH, "utf8"));

  // Token lama (sebelum ada obtained_at): perkirakan dari waktu file terakhir ditulis
  if (!token.expires_at) {
    const mtime = fs.statSync(TOKEN_PATH).mtimeMs;
    token.obtained_at = new Date(mtime).toISOString();
    token.expires_at = new Date(mtime + Number(token.expires_in ?? 0) * 1000).toISOString();
    token.refresh_expires_at = new Date(mtime + Number(token.refresh_expires_in ?? 0) * 1000).toISOString();
  }
  return token;
}

export function isExpired(isoDate, marginMs = EXPIRY_MARGIN_MS) {
  return !isoDate || Date.parse(isoDate) - marginMs <= Date.now();
}

export async function exchangeToken(params) {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  const rawText = await res.text();
  let data;
  try {
    data = JSON.parse(rawText);
  } catch {
    data = { rawText };
  }
  if (!res.ok || data.error || !data.access_token) {
    const err = new Error(`Respons token TikTok gagal (HTTP ${res.status})`);
    err.details = data;
    throw err;
  }
  return data;
}

export async function refreshToken(token = readToken()) {
  if (!token.refresh_token) {
    throw new Error("refresh_token tidak ada di file token. Jalankan ulang: npm run tiktok:auth");
  }
  if (isExpired(token.refresh_expires_at, 0)) {
    throw new Error("Refresh token sudah kedaluwarsa. Jalankan ulang: npm run tiktok:auth");
  }
  const { clientKey, clientSecret } = getClientCredentials();
  const data = await exchangeToken({
    client_key: clientKey,
    client_secret: clientSecret,
    grant_type: "refresh_token",
    refresh_token: token.refresh_token,
  });
  return saveToken(data);
}

const API_BASE = "https://open.tiktokapis.com/v2/post/publish";
const FINAL_STATUSES = new Set(["SEND_TO_USER_INBOX", "PUBLISH_COMPLETE", "FAILED"]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function postJson(url, accessToken, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json; charset=UTF-8",
    },
    body: JSON.stringify(body),
  });
  let data;
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  return { res, data };
}

/**
 * Kirim 1 video MP4 sebagai draft ke Inbox TikTok (scope video.upload),
 * lalu cek status berkala sampai final atau timeout.
 * @returns {Promise<{publish_id: string, status: string, statusData: object}>}
 */
export async function uploadVideoToInbox(videoPath, { log = console.log, pollTimeoutMs = 60_000 } = {}) {
  const videoBuffer = fs.readFileSync(videoPath);
  const videoSize = videoBuffer.length;
  const initBody = {
    source_info: {
      source: "FILE_UPLOAD",
      video_size: videoSize,
      chunk_size: videoSize,
      total_chunk_count: 1,
    },
  };

  let accessToken = await getValidAccessToken();

  log(`1. Inisiasi upload draft ${path.basename(videoPath)} (${(videoSize / 1024 / 1024).toFixed(2)} MB)...`);
  let { res: initRes, data: initData } = await postJson(`${API_BASE}/inbox/video/init/`, accessToken, initBody);

  // Token bisa dicabut/kedaluwarsa lebih awal dari perkiraan: refresh sekali lalu coba lagi
  if (initData.error?.code === "access_token_invalid") {
    accessToken = await getValidAccessToken({ force: true });
    ({ res: initRes, data: initData } = await postJson(`${API_BASE}/inbox/video/init/`, accessToken, initBody));
  }

  if (!initRes.ok || initData.error?.code !== "ok") {
    const err = new Error(`Gagal init upload (${initData.error?.code ?? `HTTP ${initRes.status}`})`);
    err.details = initData;
    throw err;
  }

  const { publish_id, upload_url } = initData.data;
  log(`   publish_id: ${publish_id}`);

  log("2. Mengunggah file video...");
  const putRes = await fetch(upload_url, {
    method: "PUT",
    headers: {
      "Content-Type": "video/mp4",
      "Content-Range": `bytes 0-${videoSize - 1}/${videoSize}`,
    },
    body: videoBuffer,
  });
  if (!putRes.ok) {
    const err = new Error(`Gagal PUT file video (HTTP ${putRes.status})`);
    err.details = await putRes.text();
    throw err;
  }

  log("3. Menunggu TikTok memproses video...");
  const deadline = Date.now() + pollTimeoutMs;
  let status = "UNKNOWN";
  let statusData = {};
  while (Date.now() < deadline) {
    ({ data: statusData } = await postJson(`${API_BASE}/status/fetch/`, accessToken, { publish_id }));
    status = statusData.data?.status ?? status;
    if (FINAL_STATUSES.has(status)) break;
    await sleep(3000);
  }

  if (status === "FAILED") {
    const err = new Error(`TikTok gagal memproses video: ${statusData.data?.fail_reason ?? "tanpa alasan"}`);
    err.details = statusData;
    throw err;
  }

  log(`   status: ${status}`);
  return { publish_id, status, statusData };
}

/** Ambil access token yang masih berlaku; refresh otomatis bila hampir/sudah kedaluwarsa. */
export async function getValidAccessToken({ force = false } = {}) {
  let token = readToken();
  if (force || isExpired(token.expires_at)) {
    console.log("↻ Access token kedaluwarsa/hampir habis, memperbarui via refresh_token...");
    token = await refreshToken(token);
    console.log(`✓ Token diperbarui, berlaku sampai ${new Date(token.expires_at).toLocaleString()}`);
  }
  return token.access_token;
}
