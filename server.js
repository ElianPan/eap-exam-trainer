import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeProficiency, buildBankIndex } from './lib/proficiency.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distDir = path.join(__dirname, 'dist');

function loadBankCatalog() {
  const indexPath = path.join(__dirname, 'lib', 'bank_index.json');
  if (fs.existsSync(indexPath)) {
    return JSON.parse(fs.readFileSync(indexPath, 'utf-8'));
  }
  const bankPath = path.join(__dirname, 'src', 'data', 'objective_bank.json');
  const memoPath = path.join(__dirname, 'src', 'data', 'memorization_list.json');
  if (fs.existsSync(bankPath) && fs.existsSync(memoPath)) {
    return buildBankIndex(
      JSON.parse(fs.readFileSync(bankPath, 'utf-8')),
      JSON.parse(fs.readFileSync(memoPath, 'utf-8'))
    );
  }
  return { p1: [], p2: [], p3: [], p4: [], memoSections: {} };
}

const BANK_CATALOG = loadBankCatalog();

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '128kb' }));

app.use((err, _req, res, next) => {
  if (err && (err.type === 'entity.too.large' || err.status === 413)) {
    return res.status(413).json({ error: 'Payload too large' });
  }
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON payload' });
  }
  return next(err);
});

app.get('/healthz', (_req, res) => {
  res.status(200).json({ status: 'ok' });
});

app.post('/api/proficiency/analyze', (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const safeMistakeTs = {};
    if (body.mistakeTimestamps && typeof body.mistakeTimestamps === 'object' && !Array.isArray(body.mistakeTimestamps)) {
      let n = 0;
      for (const [k, v] of Object.entries(body.mistakeTimestamps)) {
        if (n >= 1000) break;
        const num = Number(v);
        if (typeof k === 'string' && k.length <= 64 && Number.isFinite(num) && num > 0) {
          safeMistakeTs[k] = Math.trunc(num);
          n += 1;
        }
      }
    }
    const safeInput = {
      progress:
        body.progress && typeof body.progress === 'object' && !Array.isArray(body.progress) ? body.progress : {},
      drillMasteredIds: Array.isArray(body.drillMasteredIds) ? body.drillMasteredIds.slice(0, 2000) : [],
      drillUncertainIds: Array.isArray(body.drillUncertainIds) ? body.drillUncertainIds.slice(0, 2000) : [],
      memoMasteredIds: Array.isArray(body.memoMasteredIds) ? body.memoMasteredIds.slice(0, 2000) : [],
      memoStarredIds: Array.isArray(body.memoStarredIds) ? body.memoStarredIds.slice(0, 2000) : [],
      mistakes: Array.isArray(body.mistakes)
        ? body.mistakes.filter((m) => m && typeof m === 'object' && !Array.isArray(m)).slice(0, 1000)
        : [],
      examAttempts: Array.isArray(body.examAttempts)
        ? body.examAttempts.filter((a) => a && typeof a === 'object' && !Array.isArray(a)).slice(0, 50)
        : [],
      memoDailyCount: Number.isFinite(Number(body.memoDailyCount)) ? Number(body.memoDailyCount) : 0,
      drillSrsDueCount: Math.max(0, Math.min(2000, Math.trunc(Number(body.drillSrsDueCount) || 0))),
      p5ActiveIds: Array.isArray(body.p5ActiveIds) ? body.p5ActiveIds.slice(0, 500) : [],
      p6ActiveIds: Array.isArray(body.p6ActiveIds) ? body.p6ActiveIds.slice(0, 200) : [],
      daysToExam:
        body.daysToExam !== undefined && body.daysToExam !== null && Number.isFinite(Number(body.daysToExam))
          ? Math.max(0, Math.min(365, Math.trunc(Number(body.daysToExam))))
          : undefined,
      todayDoneCount: Math.max(0, Math.min(5000, Math.trunc(Number(body.todayDoneCount) || 0))),
      mistakeTimestamps: safeMistakeTs,
      examAttemptTimestamps: Array.isArray(body.examAttemptTimestamps)
        ? body.examAttemptTimestamps.slice(0, 50).map((x) => (Number.isFinite(Number(x)) ? Number(x) : 0))
        : [],
    };
    const report = analyzeProficiency(safeInput, BANK_CATALOG);
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ ...report, engine: 'server' });
  } catch (err) {
    console.error('[api/proficiency/analyze] error:', err);
    res.setHeader('Cache-Control', 'no-store');
    res.status(500).json({ error: 'Failed to analyze proficiency' });
  }
});

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

app.use(
  express.static(distDir, {
    etag: true,
    maxAge: '7d',
    setHeaders(res, filePath) {
      if (filePath.endsWith('index.html') || filePath.endsWith('sw.js')) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        if (filePath.endsWith('sw.js')) {
          res.setHeader('Service-Worker-Allowed', '/');
        }
      } else if (filePath.endsWith('.webmanifest')) {
        res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
      } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    },
  })
);

// Prevent stale hashed asset or icon requests from falling through to SPA index.html (which would poison SW cache)
app.use(['/assets', '/icons'], (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(404).type('text/plain').send('Not found');
});

app.get('*', (_req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(distDir, 'index.html'));
});

const port = Number(process.env.PORT) || 8080;
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

app.listen(port, host, () => {
  console.log(`Server listening at http://localhost:${port}`);
});
