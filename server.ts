import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import type { Pool } from 'pg';
import { createApiRouter } from './src/server/apiRouter.ts';
import {
  createDatabasePool,
  getDatabaseUrl,
  runMigrations,
  type MigrationState,
} from './src/server/db.ts';
import { attachGeminiLiveWebSocket, isGeminiConfigured } from './src/server/geminiLiveBridge.ts';

dotenv.config({ quiet: true });

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT || 3000);
const isProd = process.env.NODE_ENV === 'production';

app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), microphone=(self)');
  next();
});
app.use(express.json({ limit: '1mb' }));
app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (err instanceof SyntaxError && (err as { status?: number }).status === 400 && 'body' in err) {
    res.status(400).json({
      error: {
        code: 'INVALID_REQUEST',
        message: 'Invalid JSON request body.',
      },
    });
    return;
  }
  next(err);
});

let dbPool: Pool | null = null;
let migrationInFlight: Promise<void> | null = null;
const migrationState: MigrationState = {
  configured: Boolean(getDatabaseUrl()),
  migrated: false,
  appliedVersions: [],
  error: null,
};

async function ensureDatabaseReady(): Promise<void> {
  const dbUrl = getDatabaseUrl();
  migrationState.configured = Boolean(dbUrl);
  if (!dbUrl) {
    migrationState.migrated = false;
    migrationState.error = null;
    return;
  }
  if (migrationState.migrated && dbPool) {
    return;
  }
  if (migrationInFlight) {
    return migrationInFlight;
  }

  migrationInFlight = (async () => {
    try {
      if (!dbPool) {
        dbPool = createDatabasePool(dbUrl);
      }
      if (!dbPool) return;
      const migrationsDir = path.resolve(__dirname, 'migrations');
      const res = await runMigrations(dbPool, migrationsDir);
      migrationState.migrated = true;
      migrationState.appliedVersions = res.allApplied;
      migrationState.error = null;
    } catch (err) {
      migrationState.migrated = false;
      migrationState.error =
        err instanceof Error
          ? `Database initialization failed: ${err.message.replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted]')}`
          : 'Database initialization failed.';
    } finally {
      migrationInFlight = null;
    }
  })();

  return migrationInFlight;
}

app.get('/api/gemini/status', (_req, res) => {
  res.json({
    configured: isGeminiConfigured(),
    model: 'gemini-3.8-live',
  });
});

app.use(
  '/api',
  createApiRouter({
    getPool: () => dbPool,
    getMigrationState: () => migrationState,
    ensureReady: ensureDatabaseReady,
  }),
);


app.get('/explainer/video.mp4', (req, res) => {
  const filePath = path.resolve(__dirname, 'Dukaan_Dost_Product_Explainer.mp4');
  if (!fs.existsSync(filePath)) {
    res.status(404).send('Explainer video file not found.');
    return;
  }
  if (req.query.download === '1') {
    res.setHeader('Content-Disposition', 'attachment; filename="Dukaan_Dost_Product_Explainer.mp4"');
  }
  res.sendFile(filePath);
});

app.get('/explainer/thumbnail.png', (req, res) => {
  const filePath = path.resolve(__dirname, 'Dukaan_Dost_Thumbnail.png');
  if (!fs.existsSync(filePath)) {
    res.status(404).send('Thumbnail not found.');
    return;
  }
  if (req.query.download === '1') {
    res.setHeader('Content-Disposition', 'attachment; filename="Dukaan_Dost_Thumbnail.png"');
  }
  res.sendFile(filePath);
});

app.get('/explainer/subtitles.srt', (req, res) => {
  const filePath = path.resolve(__dirname, 'Dukaan_Dost_Subtitles.srt');
  if (!fs.existsSync(filePath)) {
    res.status(404).send('Subtitles not found.');
    return;
  }
  if (req.query.download === '1') {
    res.setHeader('Content-Disposition', 'attachment; filename="Dukaan_Dost_Subtitles.srt"');
  }
  res.type('text/plain; charset=utf-8').sendFile(filePath);
});

app.get('/explainer/subtitles.vtt', (_req, res) => {
  const filePath = path.resolve(__dirname, 'Dukaan_Dost_Subtitles.srt');
  if (!fs.existsSync(filePath)) {
    res.status(404).send('Subtitles not found.');
    return;
  }
  const srt = fs.readFileSync(filePath, 'utf8');
  const vtt =
    'WEBVTT\n\n' +
    srt
      .replace(/\r\n/g, '\n')
      .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  res.type('text/vtt; charset=utf-8').send(vtt);
});

app.get('/explainer', (_req, res) => {
  const hasVideo = fs.existsSync(path.resolve(__dirname, 'Dukaan_Dost_Product_Explainer.mp4'));
  res.type('text/html; charset=utf-8').send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Dukaan Dost — Product Explainer Video</title>
    <style>
      body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #FFF5EA; color: #141217; }
      .wrap { max-width: 1080px; margin: 0 auto; padding: 32px 20px 56px; }
      .top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 14px; margin-bottom: 20px; }
      .badge { display: inline-block; background: #FFE15A; border: 2.5px solid #141217; border-radius: 999px; padding: 6px 16px; font-weight: 800; font-size: 13px; text-transform: uppercase; letter-spacing: 0.06em; }
      h1 { margin: 10px 0 6px; font-size: 32px; line-height: 1.1; }
      p { margin: 0; opacity: 0.8; font-size: 16px; }
      .card { background: #141217; border: 3px solid #141217; border-radius: 22px; overflow: hidden; box-shadow: 6px 8px 0 #141217; }
      video { display: block; width: 100%; aspect-ratio: 16 / 9; background: #141217; }
      .actions { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 22px; }
      .btn { display: inline-flex; align-items: center; gap: 8px; padding: 12px 20px; border-radius: 999px; border: 2.5px solid #141217; font-weight: 800; text-decoration: none; color: #141217; background: #FFFFFF; box-shadow: 0 4px 0 #141217; }
      .btn.primary { background: #FF6A13; }
      .btn.mint { background: #93EDC3; }
      .btn.butter { background: #FFE15A; }
    </style>
  </head>
  <body>
    <div class="wrap">
      <div class="top">
        <div>
          <span class="badge">Dukaan Dost · Product Explainer (1920×1080 · 30 FPS)</span>
          <h1>Voice In. Quiet Visual Out.</h1>
          <p>Speak it. Verify it. Save it. — Full product walkthrough with voice-over &amp; captions.</p>
        </div>
        <a class="btn" href="/">← Back to Dukaan Dost App</a>
      </div>
      ${
        hasVideo
          ? `<div class="card">
              <video controls preload="metadata" poster="/explainer/thumbnail.png">
                <source src="/explainer/video.mp4" type="video/mp4" />
                <track kind="subtitles" srclang="en" label="English" src="/explainer/subtitles.vtt" default />
              </video>
            </div>
            <div class="actions">
              <a class="btn primary" href="/explainer/video.mp4?download=1" download="Dukaan_Dost_Product_Explainer.mp4">Download Video (MP4)</a>
              <a class="btn butter" href="/explainer/thumbnail.png?download=1" download="Dukaan_Dost_Thumbnail.png">Download Thumbnail (PNG)</a>
              <a class="btn mint" href="/explainer/subtitles.srt?download=1" download="Dukaan_Dost_Subtitles.srt">Download Subtitles (SRT)</a>
            </div>`
          : `<p>Video asset is currently not present in this environment.</p>`
      }
    </div>
  </body>
</html>`);
});

async function start() {
  await ensureDatabaseReady();

  const httpServer = http.createServer(app);
  attachGeminiLiveWebSocket(httpServer);

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Dukaan Dost running at http://0.0.0.0:${PORT}`);
  });
}

start();
