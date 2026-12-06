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
const eventSettingsFile = path.join(uploadDir, 'event-settings.json');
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

const defaultEventSettings = {
  events: [
    { code: '1', name: '① 準備', detail: '持針器で針をつかんだ瞬間' },
    { code: '2', name: '② 運針', detail: '針先が組織に触れた瞬間' },
    { code: '3', name: '③ 引き抜き', detail: '反対側から針先が出た瞬間' },
    { code: '4', name: '④ 結紮', detail: '糸を器具に巻き始めた瞬間' },
    { code: '5', name: '1針終了', detail: '最後の結び目を締め、糸から手を離した瞬間' },
    { code: 'R', name: '持ち直し', detail: '針をつかみ直した' },
    { code: 'E', name: '刺し直し', detail: '針を抜いて刺し直した' },
  ],
  stitch_start_name: '縫合開始',
  stitch_end_name: '縫合終了',
};
let eventSettings = structuredClone(defaultEventSettings);
function isValidEventSettings(settings) {
  return Boolean(settings && Array.isArray(settings.events) && settings.events.length >= 1 && settings.events.length <= 20 &&
    settings.events.every((event, index) => event && event.code === eventCodeForIndex(index) &&
      typeof event.name === 'string' && event.name.trim().length >= 1 && event.name.length <= 40 &&
      typeof event.detail === 'string' && event.detail.length <= 120) &&
    typeof settings.stitch_start_name === 'string' && settings.stitch_start_name.trim().length >= 1 && settings.stitch_start_name.length <= 40 &&
    typeof settings.stitch_end_name === 'string' && settings.stitch_end_name.trim().length >= 1 && settings.stitch_end_name.length <= 40);
}
function eventCodeForIndex(index) {
  if (index < 5) return String(index + 1);
  if (index === 5) return 'R';
  if (index === 6) return 'E';
  return `C${index + 1}`;
}
if (fs.existsSync(eventSettingsFile)) {
  try {
    const storedSettings = JSON.parse(fs.readFileSync(eventSettingsFile, 'utf8'));
    if (isValidEventSettings(storedSettings)) eventSettings = storedSettings;
    else console.error(`Invalid event settings in ${eventSettingsFile}; using defaults.`);
  } catch (error) {
    console.error(`Could not read event settings ${eventSettingsFile}: ${error.message}`);
  }
}

function saveEventSettings(settings) {
  const temporaryFile = `${eventSettingsFile}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporaryFile, `${JSON.stringify(settings, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.renameSync(temporaryFile, eventSettingsFile);
    try { fs.chmodSync(eventSettingsFile, 0o600); } catch { /* Keep running on filesystems without chmod support. */ }
  } finally {
    if (fs.existsSync(temporaryFile)) fs.rmSync(temporaryFile, { force: true });
  }
}

function getEventSettingsRevision(settings = eventSettings) {
  return crypto.createHash('sha256').update(JSON.stringify(settings)).digest('hex');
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

app.get('/api/event-settings', requireAuth, (_req, res) => {
  res.json({ ...eventSettings, revision: getEventSettingsRevision() });
});

app.put('/api/admin/event-settings', requireAuth, requireAdmin, (req, res) => {
  const input = req.body;
  if (!input || !Array.isArray(input.events) || input.events.length < 1 || input.events.length > 20) {
    return res.status(400).json({ error: 'イベント数は1〜20件で指定してください。' });
  }
  const events = input.events.map((event, index) => ({
    code: eventCodeForIndex(index),
    name: typeof event?.name === 'string' ? event.name.trim() : '',
    detail: typeof event?.detail === 'string' ? event.detail.trim() : '',
  }));
  if (events.some((event) => !event.name || event.name.length > 40 || event.detail.length > 120)) {
    return res.status(400).json({ error: 'イベント名は1〜40文字、説明は120文字以内で入力してください。' });
  }
  const stitchStartName = typeof input.stitch_start_name === 'string' ? input.stitch_start_name.trim() : '';
  const stitchEndName = typeof input.stitch_end_name === 'string' ? input.stitch_end_name.trim() : '';
  if (!stitchStartName || stitchStartName.length > 40 || !stitchEndName || stitchEndName.length > 40) {
    return res.status(400).json({ error: '区間開始・終了の名前は1〜40文字で入力してください。' });
  }
  const nextSettings = { events, stitch_start_name: stitchStartName, stitch_end_name: stitchEndName };
  try {
    saveEventSettings(nextSettings);
    eventSettings = nextSettings;
    res.json({ ok: true, ...nextSettings, revision: getEventSettingsRevision(nextSettings) });
  } catch (error) {
    console.error('Event settings save failed:', error.message);
    res.status(500).json({ error: 'イベント設定を保存できませんでした。' });
  }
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

const trainableEventCodes = new Set(['1', '2', '3', '4', '5', 'R', 'E']);

function saveRecordDocument(recordId, document) {
  const jsonPath = path.join(uploadDir, 'records', recordId, 'flags.json');
  const temporaryFile = `${jsonPath}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporaryFile, `${JSON.stringify(document, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.renameSync(temporaryFile, jsonPath);
    fs.chmodSync(jsonPath, 0o600);
  } finally {
    if (fs.existsSync(temporaryFile)) fs.rmSync(temporaryFile, { force: true });
  }
}

app.get('/api/admin/training-reviews', requireAuth, requireAdmin, (req, res) => {
  const recordsRoot = path.join(uploadDir, 'records');
  if (!fs.existsSync(recordsRoot)) return res.json({ records: [] });
  const records = fs.readdirSync(recordsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const saved = readSavedRecord(entry.name);
      if (!saved) return null;
      const { document } = saved;
      if (document.user_id === req.user.id || document.training_consent?.opted_in !== true ||
        document.annotation_review?.status !== 'complete') return null;
      const owner = users.find((user) => user.id === document.user_id);
      return {
        id: entry.name,
        title: document.title || '動画記録',
        owner_label: owner?.display_name || 'ユーザー',
        duration_s: Number(document.video?.duration_s) || 0,
        events: (Array.isArray(document.events) ? document.events : [])
          .filter((event) => trainableEventCodes.has(String(event.event)))
          .map((event) => ({ event: String(event.event), time_s: Number(event.time_s) })),
        independent_event_review: document.independent_event_review ? {
          verified_positive_events: document.independent_event_review.verified_positive_events === true,
          verified_absent_events: Array.isArray(document.independent_event_review.verified_absent_events)
            ? document.independent_event_review.verified_absent_events : [],
          reviewed_at: document.independent_event_review.reviewed_at || null,
        } : null,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.title.localeCompare(b.title));
  res.json({ records });
});

app.post('/api/admin/training-reviews/:recordId', requireAuth, requireAdmin, (req, res) => {
  const saved = readSavedRecord(req.params.recordId);
  if (!saved || saved.document.user_id === req.user.id) return res.status(404).json({ error: 'レビュー対象が見つかりません。' });
  const { document } = saved;
  if (document.training_consent?.opted_in !== true || document.annotation_review?.status !== 'complete') {
    return res.status(409).json({ error: '本人の学習同意と全編レビューがある記録だけレビューできます。' });
  }
  if (req.body?.reviewed_full_clip !== true || req.body?.verified_positive_events !== true ||
    !Array.isArray(req.body.confirmed_absent_events) || req.body.confirmed_absent_events.length > trainableEventCodes.size) {
    return res.status(400).json({ error: '動画全体の確認結果がありません。' });
  }
  const absentEvents = [...new Set(req.body.confirmed_absent_events.map(String))];
  if (absentEvents.some((event) => !trainableEventCodes.has(event))) {
    return res.status(400).json({ error: 'イベント種別が正しくありません。' });
  }
  const positiveEvents = new Set((document.events || []).map((event) => String(event.event)));
  if (absentEvents.some((event) => positiveEvents.has(event))) {
    return res.status(400).json({ error: '動画内に記録されたイベントを「発生なし」には指定できません。' });
  }
  document.independent_event_review = {
    schema_version: 1,
    reviewer_user_id: req.user.id,
    reviewed_at: new Date().toISOString(),
    scope_start_s: 0,
    scope_end_s: Number(document.video?.duration_s) || 0,
    verified_positive_events: true,
    verified_absent_events: absentEvents,
  };
  try {
    saveRecordDocument(req.params.recordId, document);
    res.json({ ok: true, reviewed_absent_count: absentEvents.length });
  } catch (error) {
    console.error('Training review save failed:', error.message);
    res.status(500).json({ error: 'レビューを保存できませんでした。' });
  }
});

app.post('/api/records/:recordId/training-consent/withdraw', requireAuth, (req, res) => {
  const saved = readSavedRecord(req.params.recordId);
  if (!saved || saved.document.user_id !== req.user.id) return res.status(404).json({ error: '記録が見つかりません。' });
  const { document } = saved;
  const consent = document.training_consent;
  if (consent?.opted_in !== true) return res.status(409).json({ error: 'この記録は現在、学習利用に同意されていません。' });
  const withdrawnAt = new Date().toISOString();
  document.training_consent = {
    ...consent,
    opted_in: false,
    withdrawn_at: withdrawnAt,
    history: [...(Array.isArray(consent.history) ? consent.history : []), { action: 'withdrawn', at: withdrawnAt }],
  };
  try {
    saveRecordDocument(req.params.recordId, document);
    res.json({ ok: true, opted_in: false });
  } catch (error) {
    console.error('Training consent withdrawal failed:', error.message);
    res.status(500).json({ error: '同意を撤回できませんでした。' });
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
    eventSettings.events.some((event) => event.code === String(entry.event)) &&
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
    event_name_definitions: payload.event_name_definitions && typeof payload.event_name_definitions === 'object' ? payload.event_name_definitions : {},
    boundary_definitions: payload.boundary_definitions && typeof payload.boundary_definitions === 'object' ? payload.boundary_definitions : {},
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

const embeddedEventNames = {
  '1': '① 準備',
  '2': '② 運針',
  '3': '③ 引き抜き',
  '4': '④ 結紮',
  '5': '1針終了',
  R: '持ち直し',
  E: '刺し直し',
};

function formatAssTime(seconds) {
  const centiseconds = Math.max(0, Math.round((Number(seconds) || 0) * 100));
  const hours = Math.floor(centiseconds / 360000);
  const minutes = Math.floor((centiseconds % 360000) / 6000);
  const wholeSeconds = Math.floor((centiseconds % 6000) / 100);
  const fractional = centiseconds % 100;
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(wholeSeconds).padStart(2, '0')}.${String(fractional).padStart(2, '0')}`;
}

function escapeAssText(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/\{/g, '\\{').replace(/\}/g, '\\}').replace(/[\r\n]+/g, ' ');
}

function createEventSubtitle(events, durationSeconds, eventNames = {}) {
  const sorted = events
    .map((event) => ({ ...event, time_s: Math.round(event.time_s * 100) / 100 }))
    .sort((a, b) => a.time_s - b.time_s || a.stitch - b.stitch);
  const eventGroups = [];
  for (const event of sorted) {
    const start = Math.max(0, Math.min(durationSeconds, event.time_s));
    const group = eventGroups.at(-1);
    if (group && group.start === start) group.events.push(event);
    else eventGroups.push({ start, events: [event] });
  }
  const dialogues = eventGroups.map((group, index) => {
    const nextGroup = eventGroups[index + 1];
    const end = Math.max(group.start, Math.min(durationSeconds, nextGroup?.start ?? durationSeconds, group.start + 2));
    if (end <= group.start) return '';
    const captions = group.events.map((event) =>
      `区間 ${event.stitch}  ${eventNames[String(event.event)] || embeddedEventNames[String(event.event)] || `イベント ${event.event}`}  ${formatAssTime(group.start)}`);
    return `Dialogue: 0,${formatAssTime(group.start)},${formatAssTime(end)},Event,,0,0,0,,${captions.map(escapeAssText).join('\\N')}`;
  }).filter(Boolean);
  const ass = [
    '[Script Info]',
    'ScriptType: v4.00+',
    'PlayResX: 1280',
    'PlayResY: 720',
    'ScaledBorderAndShadow: yes',
    'WrapStyle: 2',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Event,sans-serif,36,&H00FFFFFF,&H000000FF,&H80000000,&H80000000,-1,0,0,0,100,100,0,0,3,1.5,0.5,2,28,28,32,1',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...dialogues,
    '',
  ].join('\n');
  return `\uFEFF${ass}`;
}

function escapeFilterPath(filePath) {
  return filePath.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'")
    .replace(/,/g, '\\,').replace(/\[/g, '\\[').replace(/\]/g, '\\]');
}

function trimVideo(inputPath, outputPath, startSeconds, durationSeconds, subtitlePath) {
  return new Promise((resolve, reject) => {
    if (!ffmpegPath) return reject(new Error('このサーバー向けの FFmpeg が見つかりません。'));
    const args = [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-ss', startSeconds.toFixed(3),
      '-i', inputPath,
      '-t', durationSeconds.toFixed(3),
      '-vf', `subtitles=filename='${escapeFilterPath(subtitlePath)}'`,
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
    const recordEventSettings = structuredClone(eventSettings);
    const recordEventSettingsRevision = getEventSettingsRevision(recordEventSettings);
    if (payload.event_settings_revision !== recordEventSettingsRevision) {
      return res.status(409).json({ error: 'イベント設定が更新されました。画面を再読み込みし、設定を確認してから記録してください。' });
    }
    if (payload.title !== undefined && (typeof payload.title !== 'string' || payload.title.length > 100)) {
      return res.status(400).json({ error: '記録タイトルは100文字以内で入力してください。' });
    }
    if (payload.events.length === 0 || payload.events.length > 5000) {
      return res.status(400).json({ error: 'フラグがありません、または件数が上限を超えています。' });
    }
    const start = Number(payload.trim?.start_s);
    const end = Number(payload.trim?.end_s);
    const sourceDuration = payload.video.duration_s;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start ||
      (Number.isFinite(sourceDuration) && end > sourceDuration + 0.02)) {
      return res.status(400).json({ error: '区間開始・終了の時刻が正しくありません。' });
    }
    const fps = Number(payload.frame_rate_fps);
    if (!Number.isFinite(fps) || fps < 1 || fps > 240) {
      return res.status(400).json({ error: 'fps は 1〜240 の範囲で指定してください。' });
    }
    const validEvents = payload.events.every((entry) =>
      entry && Number.isSafeInteger(entry.stitch) && entry.stitch > 0 &&
      recordEventSettings.events.some((event) => event.code === String(entry.event)) &&
      Number.isFinite(entry.time_s) && entry.time_s >= 0 &&
      (!Number.isFinite(sourceDuration) || entry.time_s <= sourceDuration + 0.02)
    );
    if (!validEvents) return res.status(400).json({ error: 'フラグの形式または時刻が正しくありません。' });

    const includedEvents = payload.events.filter((entry) => entry.time_s >= start && entry.time_s <= end);
    if (includedEvents.length === 0) {
      return res.status(400).json({ error: '指定した記録範囲内にイベントがありません。範囲とイベントを確認してください。' });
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
    const subtitlePath = path.join(recordDirectory, 'events.ass');
    const eventNamesAtUpload = Object.fromEntries(recordEventSettings.events.map((event) => [event.code, event.name]));
    const eventDetailsAtUpload = Object.fromEntries(recordEventSettings.events.map((event) => [event.code, event.detail]));
    fs.writeFileSync(subtitlePath, createEventSubtitle(tagEvents, trimDuration, eventNamesAtUpload), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    try {
      await trimVideo(sourcePath, outputVideoPath, start, trimDuration, subtitlePath);
    } finally {
      if (fs.existsSync(subtitlePath)) fs.rmSync(subtitlePath, { force: true });
    }
    fs.chmodSync(outputVideoPath, 0o600);

    const normalizedEvents = [
      { video: videoFilename, stitch: 0, event: 'STITCH_START', time_s: 0, source_time_s: Number(start.toFixed(3)) },
      ...tagEvents,
      { video: videoFilename, stitch: 0, event: 'STITCH_END', time_s: Number(trimDuration.toFixed(3)), source_time_s: Number(end.toFixed(3)) },
    ].sort((a, b) => a.time_s - b.time_s || a.stitch - b.stitch);
    const document = {
      schema_version: 3,
      created_at: typeof payload.created_at === 'string' ? payload.created_at : new Date().toISOString(),
      user_id: req.user.id,
      training_consent: {
        opted_in: payload.training_consent === true,
        consent_version: 'event-training-v1',
        consented_at: payload.training_consent === true ? new Date().toISOString() : null,
      },
      annotation_review: {
        status: payload.annotation_review_complete === true ? 'complete' : 'unknown',
        reviewer_user_id: payload.annotation_review_complete === true ? req.user.id : null,
        reviewed_at: payload.annotation_review_complete === true ? new Date().toISOString() : null,
        scope_start_s: 0,
        scope_end_s: Number(trimDuration.toFixed(3)),
        checked_event_codes: payload.annotation_review_complete === true ? [...trainableEventCodes] : [],
      },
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
      event_definitions: eventDetailsAtUpload,
      event_name_definitions: eventNamesAtUpload,
      boundary_definitions: { STITCH_START: recordEventSettings.stitch_start_name, STITCH_END: recordEventSettings.stitch_end_name },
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
    event_name_definitions: record.document.event_name_definitions || {},
    boundary_definitions: record.document.boundary_definitions || {},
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
    event_name_definitions: document.event_name_definitions || {},
    boundary_definitions: document.boundary_definitions || {},
    training_consent: {
      opted_in: document.training_consent?.opted_in === true,
      can_withdraw: document.user_id === req.user.id && document.training_consent?.opted_in === true,
    },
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
