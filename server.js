const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const multer = require('multer');
const ffmpegPath = require('ffmpeg-static');

const app = express();
const port = Number(process.env.PORT || 3000);
const registrationCode = process.env.APP_PASSWORD;
const uploadDir = path.resolve(process.env.UPLOAD_DIR || './uploads');
const usersFile = path.join(uploadDir, 'users.json');
const maxVideoSizeMb = Number(process.env.MAX_VIDEO_SIZE_MB || 2048);
const maxVideoSize = maxVideoSizeMb * 1024 * 1024;
const sessions = new Map();
const loginAttempts = new Map();
const sessionLifetimeMs = 8 * 60 * 60 * 1000;
let users = [];

if (!Number.isSafeInteger(maxVideoSize) || maxVideoSize < 1) {
  throw new Error('MAX_VIDEO_SIZE_MB must be a positive whole number.');
}

fs.mkdirSync(uploadDir, { recursive: true });
if (fs.existsSync(usersFile)) {
  try {
    const storedUsers = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
    if (!storedUsers || storedUsers.schema_version !== 1 || !Array.isArray(storedUsers.users)) {
      throw new Error('unsupported user store format');
    }
    users = storedUsers.users;
  } catch (error) {
    throw new Error(`Could not read account store ${usersFile}: ${error.message}`);
  }
} else {
  if (!registrationCode) throw new Error('APP_PASSWORD must be set to create the initial admin account.');
  const salt = crypto.randomBytes(16).toString('hex');
  users = [{
    id: crypto.randomUUID(),
    username: 'admin',
    display_name: '管理者',
    role: 'admin',
    password_salt: salt,
    password_hash: crypto.scryptSync(registrationCode, salt, 64).toString('hex'),
    created_at: new Date().toISOString(),
  }];
  saveUsers();
}
if (users.filter((entry) => entry.role === 'admin').length !== 1) {
  throw new Error(`The account store ${usersFile} must contain exactly one admin account.`);
}
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

function getSessionToken(req) {
  const cookies = (req.headers.cookie || '').split(';');
  for (const cookie of cookies) {
    const [name, ...parts] = cookie.trim().split('=');
    if (name === 'medigo_session') return decodeURIComponent(parts.join('='));
  }
  return '';
}

function authenticatedUser(req) {
  const token = getSessionToken(req);
  const session = sessions.get(token);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    sessions.delete(token);
    return null;
  }
  const user = users.find((entry) => entry.id === session.userId);
  if (!user) {
    sessions.delete(token);
    return null;
  }
  return { id: user.id, username: user.username, display_name: user.display_name, role: user.role };
}

function requireAuth(req, res, next) {
  req.user = authenticatedUser(req);
  if (!req.user) return res.status(401).json({ error: 'ログインしてください。' });
  next();
}

function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: '管理者権限が必要です。' });
  next();
}

function saveUsers() {
  const temporaryFile = `${usersFile}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporaryFile, `${JSON.stringify({ schema_version: 1, users }, null, 2)}\n`, {
      encoding: 'utf8', mode: 0o600, flag: 'wx',
    });
    fs.renameSync(temporaryFile, usersFile);
    try { fs.chmodSync(usersFile, 0o600); } catch { /* Keep the app running on filesystems without chmod support. */ }
  } finally {
    if (fs.existsSync(temporaryFile)) fs.rmSync(temporaryFile, { force: true });
  }
}

function derivePasswordHash(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (error, key) => error ? reject(error) : resolve(key));
  });
}

function normalizeUsername(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function makeSession(res, user) {
  const now = Date.now();
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { userId: user.id, expiresAt: now + sessionLifetimeMs });
  const secure = process.env.COOKIE_SECURE === 'true' ||
    (process.env.COOKIE_SECURE !== 'false' && process.env.NODE_ENV === 'production');
  res.cookie('medigo_session', token, {
    httpOnly: true,
    secure,
    sameSite: 'strict',
    path: '/',
    maxAge: sessionLifetimeMs,
  });
  return { id: user.id, username: user.username, display_name: user.display_name, role: user.role };
}

function rateLimitMap(map, ip) {
  const now = Date.now();
  const recentAttempts = (map.get(ip) || []).filter((time) => now - time < 60_000);
  if (recentAttempts.length >= 8) {
    map.set(ip, recentAttempts);
    return false;
  }
  recentAttempts.push(now);
  map.set(ip, recentAttempts);
  return true;
}

app.get('/api/admin/users', requireAuth, requireAdmin, (_req, res) => {
  res.json({ users: users.map(({ id, username, display_name, role, created_at }) => ({
    id, username, display_name, role, created_at,
  })) });
});

app.post('/api/admin/users', requireAuth, requireAdmin, async (req, res) => {
  const username = normalizeUsername(req.body?.username);
  const displayName = typeof req.body?.display_name === 'string' ? req.body.display_name.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!/^[a-z0-9_.-]{3,32}$/.test(username)) {
    return res.status(400).json({ error: 'ユーザー名は英数字と . _ - を使った3〜32文字で入力してください。' });
  }
  if (displayName.length > 60) return res.status(400).json({ error: '表示名は60文字以内で入力してください。' });
  if (password.length < 8 || password.length > 256) {
    return res.status(400).json({ error: 'パスワードは8〜256文字で入力してください。' });
  }
  if (users.some((entry) => entry.username === username)) {
    return res.status(409).json({ error: 'このユーザー名はすでに使われています。' });
  }

  try {
    const salt = crypto.randomBytes(16).toString('hex');
    const passwordHash = (await derivePasswordHash(password, salt)).toString('hex');
    if (users.some((entry) => entry.username === username)) {
      return res.status(409).json({ error: 'このユーザー名はすでに使われています。' });
    }
    const user = {
      id: crypto.randomUUID(),
      username,
      display_name: displayName || username,
      role: 'user',
      password_salt: salt,
      password_hash: passwordHash,
      created_at: new Date().toISOString(),
    };
    users.push(user);
    saveUsers();
    res.status(201).json({ ok: true, user: { id: user.id, username, display_name: user.display_name, role: user.role } });
  } catch (error) {
    console.error('Admin user creation failed:', error.message);
    res.status(500).json({ error: 'ユーザーを作成できませんでした。' });
  }
});

app.post('/api/login', async (req, res) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (!rateLimitMap(loginAttempts, ip)) {
    return res.status(429).json({ error: '試行回数が多すぎます。1分後にもう一度お試しください。' });
  }
  const username = normalizeUsername(req.body?.username);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const user = users.find((entry) => entry.username === username);
  if (!user || password.length > 256) {
    return res.status(401).json({ error: 'ユーザー名またはパスワードが違います。' });
  }
  try {
    const suppliedHash = await derivePasswordHash(password, user.password_salt);
    const expectedHash = Buffer.from(user.password_hash, 'hex');
    if (suppliedHash.length !== expectedHash.length || !crypto.timingSafeEqual(suppliedHash, expectedHash)) {
      return res.status(401).json({ error: 'ユーザー名またはパスワードが違います。' });
    }
    loginAttempts.delete(ip);
    res.json({ ok: true, user: makeSession(res, user) });
  } catch (error) {
    console.error('Login failed:', error.message);
    res.status(500).json({ error: 'ログインできませんでした。' });
  }
});

app.get('/api/session', (req, res) => {
  const user = authenticatedUser(req);
  res.json({ authenticated: Boolean(user), user });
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
    user_id: req.user.id,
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
    if (payload.title !== undefined && (typeof payload.title !== 'string' || payload.title.length > 100)) {
      return res.status(400).json({ error: '縫合タイトルは100文字以内で入力してください。' });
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
      user_id: req.user.id,
      title: (typeof payload.title === 'string' ? payload.title.trim() : '') || safeSourceName,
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
    };
    fs.writeFileSync(path.join(recordDirectory, jsonFilename), `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    fs.chmodSync(path.join(recordDirectory, jsonFilename), 0o600);
    succeeded = true;
    res.status(201).json({
      ok: true,
      record_id: recordId,
      video_filename: `${recordId}/${videoFilename}`,
      json_filename: `${recordId}/${jsonFilename}`,
      title: document.title,
      event_count: normalizedEvents.length,
      tag_count: tagEvents.length,
      duration_s: document.trim.duration_s,
    });
  } catch (error) {
    console.error('Record upload failed:', error.message);
    if (!res.headersSent) res.status(500).json({ error: '動画の切り出しまたは保存に失敗しました。' });
  } finally {
    if (sourcePath && fs.existsSync(sourcePath)) fs.rmSync(sourcePath, { force: true });
    if (!succeeded && recordDirectory && fs.existsSync(recordDirectory)) fs.rmSync(recordDirectory, { recursive: true, force: true });
  }
});

function readSavedRecord(recordId) {
  if (!/^[0-9a-f-]{36}$/i.test(recordId)) return null;
  const directory = path.join(uploadDir, 'records', recordId);
  const jsonPath = path.join(directory, 'flags.json');
  if (!fs.existsSync(jsonPath) || !fs.existsSync(path.join(directory, 'video.mp4'))) return null;
  try {
    const document = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    return { directory, document };
  } catch {
    return null;
  }
}

app.get('/api/records', requireAuth, (req, res) => {
  const recordsRoot = path.join(uploadDir, 'records');
  if (!fs.existsSync(recordsRoot)) return res.json({ records: [] });
  const records = fs.readdirSync(recordsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const saved = readSavedRecord(entry.name);
      if (!saved) return null;
      const { document } = saved;
      if (document.user_id !== req.user.id && req.user.role !== 'admin') return null;
      return {
        id: entry.name,
        title: document.title || document.source_video?.file_name || document.video?.file_name || 'video.mp4',
        created_at: document.created_at,
        source_name: document.source_video?.file_name || document.video?.file_name || 'video.mp4',
        duration_s: document.video?.duration_s ?? null,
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
  if (records.some((record) => !record ||
    (record.document.user_id !== req.user.id && req.user.role !== 'admin'))) {
    return res.status(404).json({ error: '比較する動画記録が見つかりません。' });
  }
  res.json({ records: records.map((record, index) => ({
    id: ids[index],
    created_at: record.document.created_at,
    title: record.document.title || record.document.source_video?.file_name || record.document.video?.file_name || 'video.mp4',
    source_name: record.document.source_video?.file_name || record.document.video?.file_name || 'video.mp4',
    duration_s: record.document.video?.duration_s ?? null,
    events: Array.isArray(record.document.events) ? record.document.events : [],
    event_definitions: record.document.event_definitions || {},
  })) });
});

app.get('/api/records/:recordId', requireAuth, (req, res) => {
  const saved = readSavedRecord(req.params.recordId);
  if (!saved || (saved.document.user_id !== req.user.id && req.user.role !== 'admin')) {
    return res.status(404).json({ error: '記録が見つかりません。' });
  }
  const { document } = saved;
  res.json({
    id: req.params.recordId,
    title: document.title || document.source_video?.file_name || document.video?.file_name || 'video.mp4',
    created_at: document.created_at,
    source_name: document.source_video?.file_name || document.video?.file_name || 'video.mp4',
    duration_s: document.trim?.duration_s ?? document.video?.duration_s ?? 0,
    events: Array.isArray(document.events) ? document.events : [],
    event_definitions: document.event_definitions || {},
  });
});

app.get('/api/records/:recordId/video', requireAuth, (req, res) => {
  const saved = readSavedRecord(req.params.recordId);
  if (!saved || (saved.document.user_id !== req.user.id && req.user.role !== 'admin')) return res.sendStatus(404);
  res.type('video/mp4').sendFile(path.join(saved.directory, 'video.mp4'));
});

app.use(express.static(path.join(__dirname, 'public'), {
  etag: true,
  maxAge: 0,
  setHeaders(res, filePath) {
    if (/\.(?:html|js|css)$/i.test(filePath)) res.setHeader('Cache-Control', 'no-cache');
  },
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
