import fs from 'node:fs';
import path from 'node:path';
import { uploadVideoToInbox } from '../lib/tiktok.mjs';

// Upload manual 1 file: npm run tiktok:upload -- publish/staging/fa-01.mp4
const videoArg = process.argv[2];
if (!videoArg) {
  console.error('❌ Pemakaian: npm run tiktok:upload -- ./path/ke/video.mp4');
  process.exit(1);
}

const videoPath = path.resolve(videoArg);
if (!fs.existsSync(videoPath)) {
  console.error('❌ File video tidak ditemukan:', videoPath);
  process.exit(1);
}

try {
  const { status } = await uploadVideoToInbox(videoPath);
  console.log(`✅ Selesai (status: ${status}).`);
  console.log('\nBuka aplikasi TikTok di HP -> Inbox -> Notifikasi sistem untuk melihat draft.');
} catch (err) {
  console.error('❌ Error:', err.message ?? err);
  if (err.details) console.error(typeof err.details === 'string' ? err.details : JSON.stringify(err.details, null, 2));
  process.exit(1);
}
