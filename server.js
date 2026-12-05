const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const multer = require('multer');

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
