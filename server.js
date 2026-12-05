const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const multer = require('multer');
const ffmpegPath = require('ffmpeg-static');

const app = express();
const port = Number(process.env.PORT || 3000);
const password = process.env.APP_PASSWORD;
const uploadDir = path.resolve(process.env.UPLOAD_DIR || './uploads');
const maxVideoSizeMb = Number(process.env.MAX_VIDEO_SIZE_MB || 2048);
const maxVideoSize = maxVideoSizeMb * 1024 * 1024;
const sessions = new Map();
const loginAttempts = new Map();
const sessionLifetimeMs = 8 * 60 * 60 * 1000;

if (!password) {
  throw new Error('APP_PASSWORD must be set before starting the app.');
}
if (!Number.isSafeInteger(maxVideoSize) || maxVideoSize < 1) {
  throw new Error('MAX_VIDEO_SIZE_MB must be a positive whole number.');
}

fs.mkdirSync(uploadDir, { recursive: true });
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

function getSessionToken(req) {
  const cookies = (req.headers.cookie || '').split(';');
  for (const cookie of cookies) {
    const [name, ...parts] = cookie.trim().split('=');
    if (name === 'medigo_session') return decodeURIComponent(parts.join('='));
  }
  return '';
}

function isAuthenticated(req) {
  const token = getSessionToken(req);
  const expiresAt = sessions.get(token);
  if (!expiresAt) return false;
  if (expiresAt <= Date.now()) {
    sessions.delete(token);
    return false;
  }
  return true;
}

function requireAuth(req, res, next) {
  if (!isAuthenticated(req)) return res.status(401).json({ error: 'ログインしてください。' });
  next();
}

function passwordMatches(candidate) {
  const expected = Buffer.from(password);
  const supplied = Buffer.from(typeof candidate === 'string' ? candidate : '');
  if (expected.length !== supplied.length) {
    crypto.timingSafeEqual(expected, Buffer.alloc(expected.length));
    return false;
  }
  return crypto.timingSafeEqual(expected, supplied);
}

app.post('/api/login', (req, res) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const recentAttempts = (loginAttempts.get(ip) || []).filter((time) => now - time < 60_000);
  if (recentAttempts.length >= 8) {
    loginAttempts.set(ip, recentAttempts);
    return res.status(429).json({ error: '試行回数が多すぎます。1分後にもう一度お試しください。' });
  }

  recentAttempts.push(now);
  loginAttempts.set(ip, recentAttempts);
  if (!passwordMatches(req.body && req.body.password)) {
    return res.status(401).json({ error: 'パスワードが違います。' });
  }

  loginAttempts.delete(ip);
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, now + sessionLifetimeMs);
  const secure = process.env.COOKIE_SECURE === 'true' ||
    (process.env.COOKIE_SECURE !== 'false' && process.env.NODE_ENV === 'production');
  res.cookie('medigo_session', token, {
    httpOnly: true,
    secure,
    sameSite: 'strict',
    path: '/',
    maxAge: sessionLifetimeMs,
  });
  res.json({ ok: true });
});

app.get('/api/session', (req, res) => {
  res.json({ authenticated: isAuthenticated(req) });
});

app.post('/api/annotations', requireAuth, (req, res) => {
  const payload = req.body;
  if (!payload || typeof payload !== 'object' || !payload.video || typeof payload.video.file_name !== 'string') {
    return res.status(400).json({ error: '動画情報がありません。' });
  }
  if (!Array.isArray(payload.events) || payload.events.length === 0 || payload.events.length > 5000) {
    return res.status(400).json({ error: 'フラグがありません、または件数が上限を超えています。' });
  }
  const duration = payload.video.duration_s;
  const validEvents = payload.events.every((entry) =>
    entry && Number.isSafeInteger(entry.stitch) && entry.stitch > 0 &&
    ['1', '2', '3', '4', '5', 'R', 'E'].includes(String(entry.event)) &&
    Number.isFinite(entry.time_s) && entry.time_s >= 0 &&
    (duration === null || duration === undefined || (Number.isFinite(duration) && entry.time_s <= duration + 0.1))
  );
  if (!validEvents) return res.status(400).json({ error: 'フラグの形式または時刻が正しくありません。' });
  const fps = Number(payload.frame_rate_fps);
  if (!Number.isFinite(fps) || fps < 1 || fps > 240) {
    return res.status(400).json({ error: 'fps は 1〜240 の範囲で指定してください。' });
  }

  const annotationsDir = path.join(uploadDir, 'annotations');
  fs.mkdirSync(annotationsDir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(annotationsDir, 0o700); } catch { /* Keep the process running if chmod is unsupported. */ }
  const filename = `${crypto.randomUUID()}.json`;
  const document = {
    schema_version: 1,
    created_at: typeof payload.created_at === 'string' ? payload.created_at : new Date().toISOString(),
    video: {
      file_name: path.basename(payload.video.file_name).slice(0, 255),
      size_bytes: Number.isSafeInteger(payload.video.size_bytes) && payload.video.size_bytes >= 0 ? payload.video.size_bytes : null,
      duration_s: Number.isFinite(duration) && duration >= 0 ? duration : null,
    },
    frame_rate_fps: fps,
    event_definitions: payload.event_definitions && typeof payload.event_definitions === 'object' ? payload.event_definitions : {},
    events: payload.events.map((entry) => ({
      video: path.basename(payload.video.file_name).slice(0, 255),
      stitch: entry.stitch,
      event: String(entry.event),
      time_s: Number(entry.time_s.toFixed(3)),
    })),
  };
  fs.writeFileSync(path.join(annotationsDir, filename), `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  res.status(201).json({ ok: true, filename, event_count: document.events.length });
});

app.post('/api/logout', (req, res) => {
  sessions.delete(getSessionToken(req));
  res.clearCookie('medigo_session', { httpOnly: true, sameSite: 'strict', path: '/' });
  res.json({ ok: true });
});

const storage = multer.diskStorage({
  destination: (_req, _file, callback) => callback(null, uploadDir),
  filename: (_req, file, callback) => {
    const extensionByMime = {
      'video/mp4': '.mp4',
      'video/quicktime': '.mov',
      'video/webm': '.webm',
      'video/x-matroska': '.mkv',
      'video/3gpp': '.3gp',
      'video/ogg': '.ogv',
    };
    const extension = extensionByMime[file.mimetype] || path.extname(file.originalname).slice(0, 10).toLowerCase();
    callback(null, `${crypto.randomUUID()}${extension}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: maxVideoSize, files: 1 },
  fileFilter: (_req, file, callback) => {
    if (!file.mimetype.startsWith('video/')) return callback(new Error('動画ファイルを選択してください。'));
    callback(null, true);
  },
});

app.post('/api/upload', requireAuth, upload.single('video'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: '動画ファイルがありません。' });
  res.status(201).json({
    ok: true,
    filename: req.file.filename,
    originalName: path.basename(req.file.originalname).slice(0, 255),
    size: req.file.size,
  });
});

function trimVideo(inputPath, outputPath, startSeconds, durationSeconds) {
  return new Promise((resolve, reject) => {
    if (!ffmpegPath) return reject(new Error('このサーバー向けの FFmpeg が見つかりません。'));
    const args = [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-ss', startSeconds.toFixed(3),
      '-i', inputPath,
      '-t', durationSeconds.toFixed(3),
      '-map', '0:v:0', '-map', '0:a?',
      '-sn', '-dn',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k',
      '-movflags', '+faststart', '-avoid_negative_ts', 'make_zero',
      outputPath,
    ];
    const child = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => { if (stderr.length < 6000) stderr += chunk; });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `FFmpeg exited with code ${code}.`));
    });
  });
}

function analyzeDeformation(videoPath, outputDir, settings) {
  return new Promise((resolve, reject) => {
    const virtualenvPython = path.join(__dirname, '.venv', 'bin', 'python');
    const pythonExecutable = process.env.PYTHON || (fs.existsSync(virtualenvPython) ? virtualenvPython : 'python3');
    const child = spawn(pythonExecutable, [
      path.join(__dirname, 'analyze_deformation.py'), videoPath, outputDir, JSON.stringify(settings),
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { if (stdout.length < 20_000_000) stdout += chunk; });
    child.stderr.on('data', (chunk) => { if (stderr.length < 8000) stderr += chunk; });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code !== 0) return reject(new Error(stderr.trim() || `Analysis exited with code ${code}.`));
      try { resolve(JSON.parse(stdout)); } catch { reject(new Error('Analysis returned invalid JSON.')); }
    });
  });
}

app.post('/api/records', requireAuth, upload.single('video'), async (req, res) => {
  const sourcePath = req.file?.path;
  let recordDirectory;
  let succeeded = false;
  try {
    if (!req.file) return res.status(400).json({ error: '動画ファイルがありません。' });
    let payload;
    try { payload = JSON.parse(req.body.annotations || ''); } catch {
      return res.status(400).json({ error: 'フラグ JSON を読み取れません。' });
    }
    if (!payload || !payload.video || !Array.isArray(payload.events)) {
      return res.status(400).json({ error: '動画またはフラグの情報がありません。' });
    }
    if (payload.events.length === 0 || payload.events.length > 5000) {
      return res.status(400).json({ error: 'フラグがありません、または件数が上限を超えています。' });
    }
    const start = Number(payload.trim?.start_s);
    const end = Number(payload.trim?.end_s);
    const sourceDuration = payload.video.duration_s;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start ||
      (Number.isFinite(sourceDuration) && end > sourceDuration + 0.02)) {
      return res.status(400).json({ error: '縫合開始・終了の時刻が正しくありません。' });
    }
    const fps = Number(payload.frame_rate_fps);
    if (!Number.isFinite(fps) || fps < 1 || fps > 240) {
      return res.status(400).json({ error: 'fps は 1〜240 の範囲で指定してください。' });
    }
    const roi = payload.analysis?.roi;
    const mmPerPx = Number(payload.analysis?.mm_per_px);
    const thresholdMm = Number(payload.analysis?.threshold_mm);
    if (!roi || !['x', 'y', 'w', 'h'].every((key) => Number.isFinite(Number(roi[key]))) ||
      Number(roi.x) < 0 || Number(roi.y) < 0 || Number(roi.w) <= 0 || Number(roi.h) <= 0 ||
      Number(roi.x) + Number(roi.w) > 1 || Number(roi.y) + Number(roi.h) > 1 ||
      !Number.isFinite(mmPerPx) || mmPerPx <= 0 || mmPerPx > 10 ||
      !Number.isFinite(thresholdMm) || thresholdMm < 0.05 || thresholdMm > 20) {
      return res.status(400).json({ error: '変形測定範囲または縮尺の設定が正しくありません。' });
    }
    const validEvents = payload.events.every((entry) =>
      entry && Number.isSafeInteger(entry.stitch) && entry.stitch > 0 &&
      ['1', '2', '3', '4', '5', 'R', 'E'].includes(String(entry.event)) &&
      Number.isFinite(entry.time_s) && entry.time_s >= 0 &&
      (!Number.isFinite(sourceDuration) || entry.time_s <= sourceDuration + 0.02)
    );
    if (!validEvents) return res.status(400).json({ error: 'フラグの形式または時刻が正しくありません。' });

    const includedEvents = payload.events.filter((entry) => entry.time_s >= start && entry.time_s <= end);
    if (includedEvents.length === 0) {
      return res.status(400).json({ error: '縫合区間内にフラグがありません。区間またはフラグを確認してください。' });
    }

    const recordId = crypto.randomUUID();
    const recordsRoot = path.join(uploadDir, 'records');
    fs.mkdirSync(recordsRoot, { recursive: true, mode: 0o700 });
    recordDirectory = path.join(recordsRoot, recordId);
    fs.mkdirSync(recordDirectory, { mode: 0o700 });
    const videoFilename = 'video.mp4';
    const jsonFilename = 'flags.json';
    const outputVideoPath = path.join(recordDirectory, videoFilename);
    const trimDuration = end - start;
    await trimVideo(sourcePath, outputVideoPath, start, trimDuration);
    fs.chmodSync(outputVideoPath, 0o600);

    const analysis = await analyzeDeformation(sourcePath, recordDirectory, {
      trim: { start_s: start, end_s: end },
      roi: { x: Number(roi.x), y: Number(roi.y), w: Number(roi.w), h: Number(roi.h) },
      mm_per_px: mmPerPx,
      threshold_mm: thresholdMm,
    });

    const safeSourceName = path.basename(String(payload.video.file_name || req.file.originalname)).slice(0, 255);
    const tagEvents = includedEvents
      .slice()
      .sort((a, b) => a.stitch - b.stitch || a.time_s - b.time_s)
      .map((entry) => ({
        video: videoFilename,
        stitch: entry.stitch,
        event: String(entry.event),
        time_s: Number((entry.time_s - start).toFixed(3)),
        source_time_s: Number(entry.time_s.toFixed(3)),
      }));
    const normalizedEvents = [
      { video: videoFilename, stitch: 0, event: 'STITCH_START', time_s: 0, source_time_s: Number(start.toFixed(3)) },
      ...tagEvents,
      { video: videoFilename, stitch: 0, event: 'STITCH_END', time_s: Number(trimDuration.toFixed(3)), source_time_s: Number(end.toFixed(3)) },
    ].sort((a, b) => a.time_s - b.time_s || a.stitch - b.stitch);
    const document = {
      schema_version: 2,
      created_at: typeof payload.created_at === 'string' ? payload.created_at : new Date().toISOString(),
      video: {
        file_name: videoFilename,
        size_bytes: fs.statSync(outputVideoPath).size,
        duration_s: Number(trimDuration.toFixed(3)),
      },
      source_video: {
        file_name: safeSourceName,
        size_bytes: req.file.size,
        duration_s: Number.isFinite(sourceDuration) ? sourceDuration : null,
        source: payload.video.source === 'recording' ? 'recording' : 'file',
      },
      trim: {
        stitch_start_source_s: Number(start.toFixed(3)),
        stitch_end_source_s: Number(end.toFixed(3)),
        offset_s: Number(start.toFixed(3)),
        duration_s: Number(trimDuration.toFixed(3)),
      },
      frame_rate_fps: fps,
      event_definitions: payload.event_definitions && typeof payload.event_definitions === 'object' ? payload.event_definitions : {},
      events: normalizedEvents,
      deformation_analysis: analysis,
    };
    fs.writeFileSync(path.join(recordDirectory, jsonFilename), `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    fs.chmodSync(path.join(recordDirectory, jsonFilename), 0o600);
    succeeded = true;
    res.status(201).json({
      ok: true,
      record_id: recordId,
      video_filename: `${recordId}/${videoFilename}`,
      json_filename: `${recordId}/${jsonFilename}`,
      event_count: normalizedEvents.length,
      tag_count: tagEvents.length,
      duration_s: document.trim.duration_s,
      analysis,
    });
  } catch (error) {
    console.error('Record upload failed:', error.message);
    if (!res.headersSent) res.status(500).json({ error: '動画の切り出しまたは保存に失敗しました。' });
  } finally {
    if (sourcePath && fs.existsSync(sourcePath)) fs.rmSync(sourcePath, { force: true });
    if (!succeeded && recordDirectory && fs.existsSync(recordDirectory)) fs.rmSync(recordDirectory, { recursive: true, force: true });
  }
});

app.get('/api/records/:recordId/heatmap', requireAuth, (req, res) => {
  if (!/^[0-9a-f-]{36}$/i.test(req.params.recordId)) return res.sendStatus(404);
  const filePath = path.join(uploadDir, 'records', req.params.recordId, 'heatmap_peak.jpg');
  if (!fs.existsSync(filePath)) return res.sendStatus(404);
  res.type('image/jpeg').sendFile(filePath);
});

function readSavedRecord(recordId) {
  if (!/^[0-9a-f-]{36}$/i.test(recordId)) return null;
  const directory = path.join(uploadDir, 'records', recordId);
  const jsonPath = path.join(directory, 'flags.json');
  if (!fs.existsSync(jsonPath) || !fs.existsSync(path.join(directory, 'video.mp4'))) return null;
  try {
    const document = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    if (!document.deformation_analysis?.metrics || !Array.isArray(document.deformation_analysis.timeseries)) return null;
    return { directory, document };
  } catch {
    return null;
  }
}

app.get('/api/records', requireAuth, (_req, res) => {
  const recordsRoot = path.join(uploadDir, 'records');
  if (!fs.existsSync(recordsRoot)) return res.json({ records: [] });
  const records = fs.readdirSync(recordsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const saved = readSavedRecord(entry.name);
      if (!saved) return null;
      const { document } = saved;
      return {
        id: entry.name,
        created_at: document.created_at,
        source_name: document.source_video?.file_name || document.video?.file_name || 'video.mp4',
        duration_s: document.video?.duration_s ?? null,
        metrics: document.deformation_analysis.metrics,
      };
    })
    .filter(Boolean)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    .slice(0, 100);
  res.json({ records });
});

app.get('/api/records/compare', requireAuth, (req, res) => {
  const ids = [String(req.query.left || ''), String(req.query.right || '')];
  if (ids[0] === ids[1]) return res.status(400).json({ error: '異なる2件の記録を選んでください。' });
  const records = ids.map((id) => readSavedRecord(id));
  if (records.some((record) => !record)) return res.status(404).json({ error: '比較する動画記録が見つかりません。' });
  res.json({ records: records.map((record, index) => ({
    id: ids[index],
    created_at: record.document.created_at,
    source_name: record.document.source_video?.file_name || record.document.video?.file_name || 'video.mp4',
    duration_s: record.document.video?.duration_s ?? null,
    metrics: record.document.deformation_analysis.metrics,
    timeseries: record.document.deformation_analysis.timeseries,
  })) });
});

app.get('/api/records/:recordId/video', requireAuth, (req, res) => {
  const saved = readSavedRecord(req.params.recordId);
  if (!saved) return res.sendStatus(404);
  res.type('video/mp4').sendFile(path.join(saved.directory, 'video.mp4'));
});

app.use(express.static(path.join(__dirname, 'public'), {
  etag: true,
  maxAge: '1h',
}));

app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: `動画の上限サイズ（${maxVideoSizeMb} MB）を超えています。` });
  }
  if (err) return res.status(400).json({ error: err.message || 'アップロードに失敗しました。' });
  res.status(500).json({ error: 'サーバーでエラーが発生しました。' });
});

app.listen(port, '0.0.0.0', () => {
  console.log(`Medigo video app listening on port ${port}`);
  console.log(`Saving videos to ${uploadDir}`);
});
