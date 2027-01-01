import http from 'node:http';
import crypto from 'node:crypto';
import { getClientCredentials, exchangeToken, saveToken, TOKEN_PATH } from '../lib/tiktok.mjs';

let CLIENT_KEY, CLIENT_SECRET;
try {
  ({ clientKey: CLIENT_KEY, clientSecret: CLIENT_SECRET } = getClientCredentials());
} catch (err) {
  console.error('❌', err.message);
  process.exit(1);
}

const REDIRECT_URI = process.env.TIKTOK_REDIRECT_URI || 'http://localhost:3000/callback';
const SCOPE = 'user.info.basic,video.upload';

const state = crypto.randomBytes(16).toString('hex');

// PKCE untuk TikTok v2: code_verifier random string, code_challenge SHA-256 hex
const codeVerifier = crypto.randomBytes(32).toString('hex');
const codeChallenge = crypto
  .createHash('sha256')
  .update(codeVerifier)
  .digest('hex');

const authUrl = new URL('https://www.tiktok.com/v2/auth/authorize/');
authUrl.searchParams.set('client_key', CLIENT_KEY);
authUrl.searchParams.set('scope', SCOPE);
authUrl.searchParams.set('response_type', 'code');
authUrl.searchParams.set('redirect_uri', REDIRECT_URI);
authUrl.searchParams.set('state', state);
authUrl.searchParams.set('code_challenge', codeChallenge);
authUrl.searchParams.set('code_challenge_method', 'S256');

const redirectUrlObj = new URL(REDIRECT_URI);
const port = Number(redirectUrlObj.port || 3000);
const callbackPath = redirectUrlObj.pathname || '/callback';

console.log('\n1. Buka URL ini di browser (login pakai akun Sandbox target user):');
console.log(authUrl.toString());
console.log('\nMenunggu callback di', REDIRECT_URI, '...');

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  if (url.pathname !== callbackPath) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }

  const code = url.searchParams.get('code');
  const returnedState = url.searchParams.get('state');
  const error = url.searchParams.get('error');
  const errorDescription = url.searchParams.get('error_description');

  if (error || !code || returnedState !== state) {
    console.error('❌ Callback error:', { error, errorDescription, stateMatch: returnedState === state });
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`Gagal OAuth: ${errorDescription || error || 'state tidak cocok atau code kosong'}`);
    server.close();
    return;
  }

  try {
    const data = await exchangeToken({
      client_key: CLIENT_KEY,
      client_secret: CLIENT_SECRET,
      code,
      grant_type: 'authorization_code',
      redirect_uri: REDIRECT_URI,
      code_verifier: codeVerifier,
    });

    const token = saveToken(data);

    console.log(`\n✅ Token berhasil disimpan ke ${TOKEN_PATH}`);
    console.log('Scope yang didapat:', token.scope);
    console.log('Access token berlaku sampai :', new Date(token.expires_at).toLocaleString());
    console.log('Refresh token berlaku sampai:', new Date(token.refresh_expires_at).toLocaleString());

    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Otorisasi berhasil! Silakan tutup tab ini dan kembali ke terminal.');
  } catch (err) {
    console.error('\n❌ Gagal menukar token:', err.message);
    if (err.details) console.error(JSON.stringify(err.details, null, 2));
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Gagal menukar token. Cek terminal.');
  } finally {
    server.close();
  }
});

server.listen(port);
