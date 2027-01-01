import { readToken, refreshToken } from '../lib/tiktok.mjs';

// Perbarui access token secara manual: npm run tiktok:refresh
try {
  const before = readToken();
  console.log('Access token lama berlaku sampai:', new Date(before.expires_at).toLocaleString());
  const token = await refreshToken(before);
  console.log('✅ Token diperbarui.');
  console.log('Access token berlaku sampai :', new Date(token.expires_at).toLocaleString());
  console.log('Refresh token berlaku sampai:', new Date(token.refresh_expires_at).toLocaleString());
} catch (err) {
  console.error('❌', err.message);
  if (err.details) console.error(JSON.stringify(err.details, null, 2));
  process.exit(1);
}
