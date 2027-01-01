import fs from 'node:fs';
import path from 'node:path';
import { getValidAccessToken } from '../lib/tiktok.mjs';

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

const videoBuffer = fs.readFileSync(videoPath);
const videoSize = videoBuffer.length;

async function initUpload(accessToken) {
  const res = await fetch('https://open.tiktokapis.com/v2/post/publish/inbox/video/init/', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
    },
    body: JSON.stringify({
      source_info: {
        source: 'FILE_UPLOAD',
        video_size: videoSize,
        chunk_size: videoSize,
        total_chunk_count: 1,
      },
    }),
  });
  return { res, data: await res.json() };
}

async function uploadToInbox() {
  let accessToken = await getValidAccessToken();

  console.log(`1. Inisiasi upload draft (${(videoSize / 1024 / 1024).toFixed(2)} MB)...`);
  let { res: initRes, data: initData } = await initUpload(accessToken);

  // Token bisa dicabut/kedaluwarsa lebih awal dari perkiraan: refresh sekali lalu coba lagi
  if (initData.error?.code === 'access_token_invalid') {
    accessToken = await getValidAccessToken({ force: true });
    ({ res: initRes, data: initData } = await initUpload(accessToken));
  }

  if (!initRes.ok || initData.error?.code !== 'ok') {
    console.error('❌ Gagal init upload:', JSON.stringify(initData, null, 2));
    process.exit(1);
  }

  const { publish_id, upload_url } = initData.data;
  console.log('   publish_id:', publish_id);

  console.log('2. Mengunggah file video...');
  const putRes = await fetch(upload_url, {
    method: 'PUT',
    headers: {
      'Content-Type': 'video/mp4',
      'Content-Range': `bytes 0-${videoSize - 1}/${videoSize}`,
    },
    body: videoBuffer,
  });

  if (!putRes.ok) {
    console.error('❌ Gagal PUT file video. Status:', putRes.status, await putRes.text());
    process.exit(1);
  }

  console.log('3. Cek status upload...');
  const statusRes = await fetch('https://open.tiktokapis.com/v2/post/publish/status/fetch/', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
    },
    body: JSON.stringify({ publish_id }),
  });

  const statusData = await statusRes.json();
  console.log('✅ Respons status:', JSON.stringify(statusData, null, 2));
  console.log('\nBuka aplikasi TikTok di HP (akun Sandbox) -> Inbox -> Notifikasi sistem untuk melihat draft.');
}

uploadToInbox().catch((err) => {
  console.error('❌ Error:', err.message ?? err);
  if (err.details) console.error(JSON.stringify(err.details, null, 2));
  process.exit(1);
});
