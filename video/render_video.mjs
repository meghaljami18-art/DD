import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { chromium } from '/usr/local/share/bun-global/node_modules/playwright/index.mjs';

const ROOT = process.cwd();
const VIDEO_DIR = path.join(ROOT, 'video');
const ASSETS_DIR = '/tmp/video_assets';
const TIMELINE_PATH = path.join(VIDEO_DIR, 'Dukaan_Dost_Timeline.json');
const AUDIO_PATH = path.join(ASSETS_DIR, 'audio', 'master_audio.wav');
const SEG_DIR = '/tmp/video_segs';
const TEMP_MP4 = '/tmp/Dukaan_Dost_Product_Explainer.mp4';
const OUTPUT_MP4 = path.join(ROOT, 'Dukaan_Dost_Product_Explainer.mp4');
const OUTPUT_THUMB = path.join(ROOT, 'Dukaan_Dost_Thumbnail.png');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.css': 'text/css; charset=utf-8',
};

function startAssetServer() {
  const server = http.createServer((req, res) => {
    const reqPath = decodeURIComponent((req.url || '/').split('?')[0]);
    let filePath;
    if (reqPath.startsWith('/assets/')) {
      const rel = reqPath.slice('/assets/'.length);
      filePath = path.resolve(ASSETS_DIR, rel);
      if (!filePath.startsWith(ASSETS_DIR)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
    } else {
      const rel = reqPath === '/' ? 'composer.html' : reqPath.replace(/^\/+/, '');
      filePath = path.resolve(VIDEO_DIR, rel);
      if (!filePath.startsWith(VIDEO_DIR)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
    }

    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'public, max-age=86400',
    });
    fs.createReadStream(filePath).pipe(res);
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

async function renderSegment({ browser, port, timeline, width, height, fps, startFrame, endFrame, segPath, workerId }) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);

  await page.goto(`http://127.0.0.1:${port}/composer.html`, { waitUntil: 'networkidle' });
  await page.evaluate(async (tl) => {
    window.setTimeline(tl);
    return await window.preloadAssets();
  }, timeline);

  const ffmpegArgs = [
    '-y',
    '-f', 'image2pipe',
    '-vcodec', 'mjpeg',
    '-framerate', String(fps),
    '-i', 'pipe:0',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-preset', 'fast',
    '-crf', '22',
    '-maxrate', '950k',
    '-bufsize', '1900k',
    '-g', String(fps),
    '-r', String(fps),
    '-an',
    segPath,
  ];

  const ffmpeg = spawn('ffmpeg', ffmpegArgs, { stdio: ['pipe', 'ignore', 'pipe'] });
  let ffmpegStderr = '';
  ffmpeg.stderr.on('data', (chunk) => {
    ffmpegStderr += chunk.toString();
  });
  const ffmpegDone = new Promise((resolve, reject) => {
    ffmpeg.on('error', reject);
    ffmpeg.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg seg ${workerId} exited ${code}\n${ffmpegStderr.slice(-1000)}`));
    });
  });

  const t0 = Date.now();
  const count = endFrame - startFrame;
  for (let f = startFrame; f < endFrame; f++) {
    const t = f / fps;
    await page.evaluate(async (timeSec) => {
      window.renderFrame(timeSec);
      const imgs = Array.from(document.querySelectorAll('#stage img'));
      for (const img of imgs) {
        if (!img.complete) await img.decode().catch(() => {});
      }
    }, t);

    const { data } = await cdp.send('Page.captureScreenshot', {
      format: 'jpeg',
      quality: 86,
      optimizeForSpeed: true,
    });
    const jpegBuf = Buffer.from(data, 'base64');
    const ok = ffmpeg.stdin.write(jpegBuf);
    if (!ok) {
      await new Promise((resolve) => ffmpeg.stdin.once('drain', resolve));
    }

    const done = f - startFrame + 1;
    if (done % 300 === 0 || done === count) {
      const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
      console.log(`[worker ${workerId}] ${done}/${count} frames (${elapsed}s)`);
    }
  }

  ffmpeg.stdin.end();
  await ffmpegDone;
  await context.close();
}

async function main() {
  if (!fs.existsSync(TIMELINE_PATH)) {
    throw new Error(`Missing timeline file: ${TIMELINE_PATH}`);
  }
  if (!fs.existsSync(AUDIO_PATH)) {
    throw new Error(`Missing master audio file: ${AUDIO_PATH}`);
  }

  fs.rmSync(SEG_DIR, { recursive: true, force: true });
  fs.mkdirSync(SEG_DIR, { recursive: true });

  const timeline = JSON.parse(fs.readFileSync(TIMELINE_PATH, 'utf8'));
  const fps = timeline.fps || 30;
  const width = timeline.width || 1920;
  const height = timeline.height || 1080;
  const totalFrames = Math.round(timeline.totalDuration * fps);

  const { server, port } = await startAssetServer();
  console.log(`Asset server listening on http://127.0.0.1:${port}`);

  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  const startAll = Date.now();
  try {
    // Save thumbnail first using a quick page
    const thumbCtx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
    const thumbPage = await thumbCtx.newPage();
    await thumbPage.goto(`http://127.0.0.1:${port}/composer.html`, { waitUntil: 'networkidle' });
    await thumbPage.evaluate(async (tl) => {
      window.setTimeline(tl);
      await window.preloadAssets();
      window.renderThumbnail();
      const imgs = Array.from(document.querySelectorAll('#stage img'));
      await Promise.all(imgs.map((img) => (img.complete ? Promise.resolve() : img.decode().catch(() => {}))));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }, timeline);
    await thumbPage.screenshot({ path: OUTPUT_THUMB, type: 'png' });
    await thumbCtx.close();
    console.log(`Saved thumbnail: ${OUTPUT_THUMB}`);

    // Split 4710 frames across 3 parallel worker pages
    const WORKERS = 3;
    const chunk = Math.ceil(totalFrames / WORKERS);
    const jobs = [];
    const segPaths = [];
    for (let w = 0; w < WORKERS; w++) {
      const startFrame = w * chunk;
      const endFrame = Math.min(totalFrames, (w + 1) * chunk);
      const segPath = path.join(SEG_DIR, `seg_${w}.mp4`);
      segPaths.push(segPath);
      jobs.push(
        renderSegment({
          browser,
          port,
          timeline,
          width,
          height,
          fps,
          startFrame,
          endFrame,
          segPath,
          workerId: w,
        }),
      );
    }

    console.log(`Rendering ${totalFrames} frames across ${WORKERS} parallel Chromium workers...`);
    await Promise.all(jobs);

    // Concatenate segments + mux master_audio.wav cleanly to TEMP_MP4, then copy atomically
    const concatList = path.join(SEG_DIR, 'concat.txt');
    fs.writeFileSync(concatList, segPaths.map((p) => `file '${p}'`).join('\n'));

    execFileSync('ffmpeg', [
      '-y',
      '-f', 'concat',
      '-safe', '0',
      '-i', concatList,
      '-i', AUDIO_PATH,
      '-c:v', 'copy',
      '-c:a', 'aac',
      '-b:a', '128k',
      '-shortest',
      '-movflags', '+faststart',
      TEMP_MP4,
    ]);

    fs.copyFileSync(TEMP_MP4, OUTPUT_MP4);
    fs.unlinkSync(TEMP_MP4);
    fs.rmSync(SEG_DIR, { recursive: true, force: true });

    const elapsed = ((Date.now() - startAll) / 1000).toFixed(1);
    const sizeMb = (fs.statSync(OUTPUT_MP4).size / (1024 * 1024)).toFixed(2);
    console.log(`Rendered ${OUTPUT_MP4} (${sizeMb} MB) in ${elapsed}s`);
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
