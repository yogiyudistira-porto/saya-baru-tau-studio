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
