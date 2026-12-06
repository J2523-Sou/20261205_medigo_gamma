const loginPanel = document.querySelector('#login-panel');
const appPanel = document.querySelector('#app-panel');
const loginForm = document.querySelector('#login-form');
const loginMessage = document.querySelector('#login-message');
const userForm = document.querySelector('#user-form');
const adminPanel = document.querySelector('#admin-panel');
const adminUserList = document.querySelector('#admin-user-list');
const adminMessage = document.querySelector('#admin-message');
const eventSettingsForm = document.querySelector('#event-settings-form');
const eventCountInput = document.querySelector('#event-count');
const eventNameFields = document.querySelector('#event-name-fields');
const eventSettingsMessage = document.querySelector('#event-settings-message');
const stitchStartButtonName = document.querySelector('#stitch-start-button-name');
const stitchEndButtonName = document.querySelector('#stitch-end-button-name');
const accountLabel = document.querySelector('#account-label');
const sessionControls = document.querySelector('#session-controls');
const submissionSummary = document.querySelector('#submission-summary');
const cameraMessage = document.querySelector('#camera-message');
const preview = document.querySelector('#preview');
const cameraPlaceholder = document.querySelector('#camera-placeholder');
const recordingBadge = document.querySelector('#recording-badge');
const startCameraButton = document.querySelector('#start-camera');
const startRecordingButton = document.querySelector('#start-recording');
const stopRecordingButton = document.querySelector('#stop-recording');
const videoFileInput = document.querySelector('#video-file');
const changeVideoButton = document.querySelector('#change-video-button');
const deleteLocalDraftsButton = document.querySelector('#delete-local-drafts');
const localDraftMessage = document.querySelector('#local-draft-message');
const fileLabel = document.querySelector('#file-label');
const fileInfo = document.querySelector('#file-info');
const uploadStatus = document.querySelector('#upload-status');
const statusTitle = document.querySelector('#status-title');
const statusMessage = document.querySelector('#status-message');
const uploadProgress = document.querySelector('#upload-progress');
const progressLabel = document.querySelector('#progress-label');
const uploadResultLink = document.querySelector('#upload-result-link');
const recordTitleInput = document.querySelector('#record-title');
const annotationPanel = document.querySelector('#annotation-panel');
const annotationVideo = document.querySelector('#annotation-video');
const annotationDuration = document.querySelector('#annotation-duration');
const frameRateInput = document.querySelector('#frame-rate');
const stitchNumberInput = document.querySelector('#stitch-number');
const nextEventLabel = document.querySelector('#next-event');
const recordNextEventButton = document.querySelector('#record-next-event');
const undoLastEventButton = document.querySelector('#undo-last-event');
const eventListSummary = document.querySelector('#event-list-summary');
const currentEventFeedback = document.querySelector('#current-event-feedback');
const manualEventCode = document.querySelector('#manual-event-code');
const recordSelectedEventButton = document.querySelector('#record-selected-event');
const eventsTableBody = document.querySelector('#events-table-body');
const emptyEvents = document.querySelector('#empty-events');
const uploadRecordButton = document.querySelector('#upload-annotations');
const clearAnnotationsButton = document.querySelector('#clear-annotations');
const annotationMessage = document.querySelector('#annotation-message');
const stitchStartTimeLabel = document.querySelector('#stitch-start-time');
const stitchEndTimeLabel = document.querySelector('#stitch-end-time');
const trimDurationLabel = document.querySelector('#trim-duration');
const comparisonLeftSelect = document.querySelector('#comparison-left');
const comparisonRightSelect = document.querySelector('#comparison-right');
const compareRecordsButton = document.querySelector('#compare-records-button');
const savedResultSelect = document.querySelector('#saved-result-select');
const openSavedResultButton = document.querySelector('#open-saved-result');
const comparisonMessage = document.querySelector('#comparison-message');
let savedComparisonRecords = [];

let cameraStream;
let recorder;
let recordedChunks = [];
let recordedBlob;
let selectedFile;
let selectedVideoSource;
let annotationUrl;
let annotationEvents = [];
let annotationUndoStack = [];
let nextEventId = 1;
let stitchStartTime = null;
let stitchEndTime = null;
let uploadComplete = false;
let uploadInProgress = false;
let annotationMetadataReady = false;
let draftRestorePending = false;
let annotationLoadGeneration = 0;
let currentUserId = '';
const annotationDraftTtlMs = 7 * 24 * 60 * 60 * 1000;

let eventDescriptions = {
  '1': { short: '① 準備', detail: '持針器で針をつかんだ瞬間' },
  '2': { short: '② 運針', detail: '針先が組織に触れた瞬間' },
  '3': { short: '③ 引き抜き', detail: '反対側から針先が出た瞬間' },
  '4': { short: '④ 結紮', detail: '糸を器具に巻き始めた瞬間' },
  '5': { short: '1針終了', detail: '最後の結び目を締め、糸から手を離した瞬間' },
  R: { short: '持ち直し', detail: '針をつかみ直した' },
  E: { short: '刺し直し', detail: '針を抜いて刺し直した' },
  STITCH_START: { short: '縫合開始', detail: 'トリミング後の動画の開始点' },
  STITCH_END: { short: '縫合終了', detail: 'トリミング後の動画の終了点' },
};
let configuredEventCodes = ['1', '2', '3', '4', '5', 'R', 'E'];
let stitchStartName = '縫合開始';
let stitchEndName = '縫合終了';
let eventSettingsRevision = '';

function setMessage(element, text, tone = '') {
  element.textContent = text;
  element.className = `message${tone ? ` ${tone}` : ''}`;
}

async function sha256Text(value) {
  if (!window.crypto?.subtle) throw new Error('このブラウザでは端末内下書きを利用できません。');
  const digest = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function annotationDraftPrefix() {
  if (!currentUserId) return '';
  return `medigo-annotation-v2:${await sha256Text(currentUserId)}:`;
}

async function annotationDraftKey(file = selectedFile) {
  if (!file || !currentUserId) return '';
  return `${await annotationDraftPrefix()}${await sha256Text(`${file.name}\u0000${file.size}\u0000${file.lastModified}`)}`;
}

async function persistAnnotationDraft() {
  if (!selectedFile || !annotationMetadataReady || draftRestorePending) return;
  const file = selectedFile;
  const generation = annotationLoadGeneration;
  const draft = {
    title: recordTitleInput.value,
    events: annotationEvents.map((entry) => ({ ...entry })),
    stitch_number: stitchNumberInput.value,
    stitch_start_s: stitchStartTime,
    stitch_end_s: stitchEndTime,
    saved_at: new Date().toISOString(),
  };
  try {
    const key = await annotationDraftKey(file);
    if (!key) return;
    if (generation !== annotationLoadGeneration || file !== selectedFile) return;
    localStorage.setItem(key, JSON.stringify(draft));
  } catch {
    setMessage(annotationMessage, 'この端末に下書きを保存できませんでした。ブラウザの保存領域を確認してください。', 'error');
  }
}

async function restoreAnnotationDraft(file, generation) {
  try {
    const key = await annotationDraftKey(file);
    if (generation !== annotationLoadGeneration) return false;
    if (!key) return false;
    const saved = JSON.parse(localStorage.getItem(key) || 'null');
    if (!saved || !Array.isArray(saved.events)) return false;
    const savedAt = Date.parse(saved.saved_at || '');
    if (!Number.isFinite(savedAt) || Date.now() - savedAt > annotationDraftTtlMs || savedAt > Date.now() + 60_000) {
      localStorage.removeItem(key);
      return false;
    }
    annotationEvents = saved.events.filter((entry) => entry && Number.isSafeInteger(entry.stitch) && entry.stitch > 0 &&
      eventDescriptions[entry.event] && Number.isFinite(entry.time_s) && entry.time_s >= 0);
    nextEventId = Math.max(0, ...annotationEvents.map((entry) => Number(entry.id) || 0)) + 1;
    stitchStartTime = Number.isFinite(saved.stitch_start_s) ? saved.stitch_start_s : 0;
    stitchEndTime = Number.isFinite(saved.stitch_end_s) ? saved.stitch_end_s : (Number.isFinite(annotationVideo.duration) ? annotationVideo.duration : null);
    recordTitleInput.value = typeof saved.title === 'string' ? saved.title : '';
    stitchNumberInput.value = String(Number.isSafeInteger(saved.stitch_number) && saved.stitch_number > 0 ? saved.stitch_number : 1);
    setMessage(annotationMessage, `この端末の下書きを復元しました（${new Date(saved.saved_at).toLocaleString()}）。`, 'success');
    return true;
  } catch {
    return false;
  }
}

async function pruneLocalAnnotationDrafts() {
  try {
    const prefix = await annotationDraftPrefix();
    if (!prefix) return;
    const legacyPrefix = `medigo-annotation-v1:${currentUserId}:`;
    for (let index = localStorage.length - 1; index >= 0; index -= 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(legacyPrefix)) {
        localStorage.removeItem(key);
        continue;
      }
      if (!key?.startsWith(prefix)) continue;
      try {
        const saved = JSON.parse(localStorage.getItem(key) || 'null');
        const savedAt = Date.parse(saved?.saved_at || '');
        if (!Number.isFinite(savedAt) || Date.now() - savedAt > annotationDraftTtlMs || savedAt > Date.now() + 60_000) {
          localStorage.removeItem(key);
        }
      } catch {
        localStorage.removeItem(key);
      }
    }
  } catch {
    setMessage(localDraftMessage, 'このブラウザでは端末内下書きを確認できません。', 'error');
  }
}

async function deleteLocalAnnotationDrafts() {
  try {
    const prefix = await annotationDraftPrefix();
    if (!prefix) return;
    for (let index = localStorage.length - 1; index >= 0; index -= 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(prefix)) localStorage.removeItem(key);
    }
    setMessage(localDraftMessage, 'このアカウントの端末内下書きを削除しました。', 'success');
  } catch {
    setMessage(localDraftMessage, '端末内下書きを削除できませんでした。', 'error');
  }
}

function formatSize(bytes) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTime(seconds) {
  return `${Number(seconds).toFixed(3)} 秒`;
}

async function request(url, options = {}) {
  const response = await fetch(url, { credentials: 'same-origin', ...options });
  let data;
  try { data = await response.json(); } catch { data = {}; }
  if (!response.ok) throw new Error(`${data.error || '通信に失敗しました。'} (HTTP ${response.status})`);
  return data;
}

function showApp(authenticated, user = null) {
  loginPanel.hidden = authenticated;
  appPanel.hidden = !authenticated;
  sessionControls.hidden = !authenticated;
  if (authenticated) {
    currentUserId = user?.id || '';
    pruneLocalAnnotationDrafts();
    accountLabel.textContent = `${user?.display_name || user?.username || ''}（${user?.role === 'admin' ? '管理者' : 'ユーザー'}）`;
    adminPanel.hidden = user?.role !== 'admin';
    if (user?.role === 'admin') {
      loadAdminUsers();
      loadAdminEventSettings();
    }
    loadEventSettings();
    loadComparisonRecords();
  } else {
    currentUserId = '';
    adminPanel.hidden = true;
    loginForm.reset();
  }
}

function applyEventSettings(settings) {
  const events = Array.isArray(settings?.events) ? settings.events : [];
  if (!events.length) return;
  eventSettingsRevision = typeof settings.revision === 'string' ? settings.revision : '';
  configuredEventCodes = events.map((item) => String(item.code));
  for (const item of events) eventDescriptions[item.code] = { short: item.name, detail: item.detail || '' };
  stitchStartName = settings.stitch_start_name || stitchStartName;
  stitchEndName = settings.stitch_end_name || stitchEndName;
  stitchStartButtonName.textContent = stitchStartName;
  stitchEndButtonName.textContent = stitchEndName;
  manualEventCode.replaceChildren();
  for (const item of events) {
    const option = document.createElement('option');
    option.value = item.code;
    option.textContent = item.name;
    manualEventCode.append(option);
  }
  updateNextEvent();
  renderAnnotationEvents();
}

async function loadEventSettings() {
  try { applyEventSettings(await request('/api/event-settings')); } catch { /* Use defaults when the settings endpoint is unavailable. */ }
}

function renderEventNameFields(events) {
  const count = Math.max(1, Math.min(20, Number(eventCountInput.value) || events.length || 1));
  eventCountInput.value = String(count);
  const existingValues = [...eventNameFields.querySelectorAll('.event-name-field')].map((field) => ({
    name: field.querySelector('input[name^="event_name_"]')?.value || '',
    detail: field.querySelector('input[name^="event_detail_"]')?.value || '',
  }));
  eventNameFields.replaceChildren();
  for (let index = 0; index < count; index += 1) {
    const item = events[index] || existingValues[index] || { name: '', detail: '' };
    const field = document.createElement('label');
    field.className = 'event-name-field';
    field.append(document.createTextNode(`イベント ${index + 1} の名前`));
    const input = document.createElement('input');
    input.name = `event_name_${index}`;
    input.value = item.name || '';
    input.maxLength = 40;
    input.required = true;
    field.append(input);
    const detail = document.createElement('input');
    detail.name = `event_detail_${index}`;
    detail.value = item.detail || '';
    detail.maxLength = 120;
    detail.placeholder = '説明（任意）';
    detail.setAttribute('aria-label', `イベント ${index + 1} の説明`);
    field.append(detail);
    eventNameFields.append(field);
  }
}

async function loadAdminEventSettings() {
  try {
    const settings = await request('/api/event-settings');
    eventSettingsForm.elements.stitch_start_name.value = settings.stitch_start_name || '縫合開始';
    eventSettingsForm.elements.stitch_end_name.value = settings.stitch_end_name || '縫合終了';
    eventCountInput.value = String(settings.events.length);
    renderEventNameFields(settings.events);
  } catch (error) { setMessage(eventSettingsMessage, error.message, 'error'); }
}

eventCountInput.addEventListener('change', () => renderEventNameFields([]));
eventSettingsForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = eventSettingsForm.querySelector('button[type="submit"]');
  button.disabled = true;
  const count = Number(eventCountInput.value);
  const events = Array.from({ length: count }, (_, index) => ({
    name: eventSettingsForm.elements[`event_name_${index}`]?.value || '',
    detail: eventSettingsForm.elements[`event_detail_${index}`]?.value || '',
  }));
  try {
    const settings = await request('/api/admin/event-settings', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events, stitch_start_name: eventSettingsForm.elements.stitch_start_name.value, stitch_end_name: eventSettingsForm.elements.stitch_end_name.value }),
    });
    applyEventSettings(settings);
    setMessage(eventSettingsMessage, '設定を保存しました。新しい記録から反映されます。', 'success');
  } catch (error) { setMessage(eventSettingsMessage, error.message, 'error'); }
  finally { button.disabled = false; }
});

async function checkSession() {
  try {
    const result = await request('/api/session');
    showApp(result.authenticated, result.user);
  } catch {
    showApp(false);
  }
}

async function loadAdminUsers() {
  try {
    const result = await request('/api/admin/users');
    adminUserList.replaceChildren();
    for (const user of result.users || []) {
      const item = document.createElement('p');
      item.className = 'admin-user-item';
      item.textContent = `${user.display_name}（${user.username}） · ${user.role === 'admin' ? '管理者' : 'ユーザー'}`;
      adminUserList.append(item);
    }
    setMessage(adminMessage, `${(result.users || []).length} アカウント`);
  } catch (error) {
    setMessage(adminMessage, error.message, 'error');
  }
}

function updateCompareButton() {
  compareRecordsButton.disabled = !comparisonLeftSelect.value || !comparisonRightSelect.value ||
    comparisonLeftSelect.value === comparisonRightSelect.value;
}

function updateSavedResultButton() {
  openSavedResultButton.disabled = !savedResultSelect.value;
}

async function loadComparisonRecords() {
  if (appPanel.hidden) return;
  try {
    const result = await request('/api/records');
    savedComparisonRecords = result.records || [];
    for (const select of [savedResultSelect, comparisonLeftSelect, comparisonRightSelect]) {
      const previous = select.value;
      select.replaceChildren();
      const prompt = document.createElement('option');
      prompt.value = '';
      prompt.textContent = savedComparisonRecords.length ? '動画を選択' : '保存済み動画がありません';
      select.append(prompt);
      for (const record of savedComparisonRecords) {
        const option = document.createElement('option');
        option.value = record.id;
        const date = record.created_at ? new Date(record.created_at).toLocaleString() : '日時不明';
        option.textContent = `${record.title || record.source_name} · ${date}`;
        select.append(option);
      }
      if (savedComparisonRecords.some((record) => record.id === previous)) select.value = previous;
    }
    updateSavedResultButton();
    setMessage(comparisonMessage, savedComparisonRecords.length < 2
      ? '比較には保存済み動画が2件必要です。先に動画を2件アップロードしてください。'
      : `${savedComparisonRecords.length} 件の保存済み動画を読み込みました。`);
    updateCompareButton();
  } catch (error) {
    setMessage(comparisonMessage, error.message, 'error');
  }
}

function compareSavedVideos() {
  if (compareRecordsButton.disabled) return;
  const query = new URLSearchParams({ left: comparisonLeftSelect.value, right: comparisonRightSelect.value });
  window.location.assign(`/compare.html?${query}`);
}

document.querySelector('#refresh-comparison-records').addEventListener('click', loadComparisonRecords);
savedResultSelect.addEventListener('change', updateSavedResultButton);
openSavedResultButton.addEventListener('click', () => {
  if (savedResultSelect.value) window.location.assign(`/result.html?id=${encodeURIComponent(savedResultSelect.value)}`);
});
comparisonLeftSelect.addEventListener('change', updateCompareButton);
comparisonRightSelect.addEventListener('change', updateCompareButton);
compareRecordsButton.addEventListener('click', compareSavedVideos);

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = loginForm.querySelector('button');
  button.disabled = true;
  setMessage(loginMessage, '確認しています…');
  try {
    const result = await request('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: new FormData(loginForm).get('username'),
        password: new FormData(loginForm).get('password'),
      }),
    });
    setMessage(loginMessage, '');
    showApp(true, result.user);
  } catch (error) {
    setMessage(loginMessage, error.message, 'error');
  } finally {
    button.disabled = false;
  }
});

userForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = userForm.querySelector('button');
  button.disabled = true;
  setMessage(adminMessage, '作成しています…');
  const values = new FormData(userForm);
  try {
    await request('/api/admin/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        display_name: values.get('display_name'),
        username: values.get('username'),
        password: values.get('password'),
      }),
    });
    userForm.reset();
    await loadAdminUsers();
    setMessage(adminMessage, 'ユーザーを作成しました。');
  } catch (error) {
    setMessage(adminMessage, error.message, 'error');
  } finally {
    button.disabled = false;
  }
});

document.querySelector('#logout-button').addEventListener('click', async () => {
  stopCamera();
  await request('/api/logout', { method: 'POST' }).catch(() => {});
  showApp(false);
});

startCameraButton.addEventListener('click', async () => {
  if (!navigator.mediaDevices?.getUserMedia) {
    setMessage(cameraMessage, 'このブラウザではカメラを利用できません。HTTPS 接続で開いてください。', 'error');
    return;
  }
  startCameraButton.disabled = true;
  setMessage(cameraMessage, 'カメラに接続しています…');
  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: true,
    });
    preview.srcObject = cameraStream;
    preview.classList.add('active');
    cameraPlaceholder.hidden = true;
    startRecordingButton.disabled = !window.MediaRecorder;
    setMessage(cameraMessage, window.MediaRecorder ? '準備できました。撮影を開始できます。' : '撮影機能がこのブラウザでサポートされていません。', window.MediaRecorder ? 'success' : 'error');
  } catch (error) {
    startCameraButton.disabled = false;
    setMessage(cameraMessage, error.name === 'NotAllowedError' ? 'カメラとマイクの使用を許可してください。' : 'カメラを起動できませんでした。ブラウザの権限を確認してください。', 'error');
  }
});

function preferredMimeType() {
  if (!window.MediaRecorder?.isTypeSupported) return '';
  return ['video/mp4;codecs=h264,aac', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
    .find((type) => MediaRecorder.isTypeSupported(type)) || '';
}

startRecordingButton.addEventListener('click', () => {
  recordedChunks = [];
  const mimeType = preferredMimeType();
  try {
    recorder = new MediaRecorder(cameraStream, mimeType ? { mimeType } : undefined);
    recorder.addEventListener('dataavailable', (event) => {
      if (event.data.size) recordedChunks.push(event.data);
    });
    recorder.addEventListener('stop', () => {
      if (!recordedChunks.length) {
        setMessage(cameraMessage, '動画データを取得できませんでした。もう一度お試しください。', 'error');
        return;
      }
      recordedBlob = new Blob(recordedChunks, { type: recorder.mimeType || 'video/webm' });
      const extension = recordedBlob.type.includes('mp4') ? 'mp4' : recordedBlob.type.includes('quicktime') ? 'mov' : 'webm';
      const filename = `recording-${new Date().toISOString().replaceAll(':', '-')}.${extension}`;
      const file = new File([recordedBlob], filename, { type: recordedBlob.type || 'video/webm' });
      setSelectedVideo(file, 'recording');
      annotationPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setMessage(cameraMessage, '撮影した動画を読み込みました。再生してイベント時刻を記録できます。', 'success');
    });
    recorder.start(1000);
    startRecordingButton.disabled = true;
    stopRecordingButton.disabled = false;
    recordingBadge.hidden = false;
    setMessage(cameraMessage, '撮影中です。記録が終わったら撮影終了を押してください。');
  } catch {
    setMessage(cameraMessage, 'このブラウザでは撮影を開始できませんでした。', 'error');
  }
});

stopRecordingButton.addEventListener('click', () => {
  if (recorder?.state === 'recording') recorder.stop();
  stopRecordingButton.disabled = true;
  startRecordingButton.disabled = false;
  recordingBadge.hidden = true;
  setMessage(cameraMessage, '撮影を終了しました。動画を確認してイベント時刻を記録できます。', 'success');
});

function stopCamera() {
  if (recorder?.state === 'recording') recorder.stop();
  cameraStream?.getTracks().forEach((track) => track.stop());
  cameraStream = undefined;
  preview.srcObject = null;
  preview.classList.remove('active');
  cameraPlaceholder.hidden = false;
  startCameraButton.disabled = false;
  startRecordingButton.disabled = true;
  stopRecordingButton.disabled = true;
  recordingBadge.hidden = true;
}

videoFileInput.addEventListener('change', () => {
  const file = videoFileInput.files?.[0];
  if (!file) {
    setSelectedVideo(undefined, undefined);
    return;
  }
  setSelectedVideo(file, 'file');
});

changeVideoButton.addEventListener('click', () => {
  videoFileInput.value = '';
  videoFileInput.click();
});

function setSelectedVideo(file, source) {
  selectedFile = file;
  selectedVideoSource = source;
  document.body.classList.remove('is-result-ready');
  uploadStatus.hidden = true;
  uploadResultLink.hidden = true;
  uploadResultLink.href = '#';
  uploadComplete = false;
  if (source === 'recording') videoFileInput.value = '';
  if (file) {
    fileLabel.textContent = file.name;
    fileInfo.textContent = `${file.name} · ${formatSize(file.size)}`;
  } else {
    fileLabel.textContent = '動画ファイルを選択';
    fileInfo.textContent = '動画を選ぶと、再生しながらイベント時刻を記録できます。';
  }
  recordTitleInput.value = '';
  recordTitleInput.placeholder = file ? file.name.replace(/\.[^.]+$/, '') : '例：練習1・区間2';
  loadAnnotationVideo(file);
}

function loadAnnotationVideo(file) {
  const generation = ++annotationLoadGeneration;
  document.body.classList.toggle('is-annotating', Boolean(file));
  if (annotationUrl) URL.revokeObjectURL(annotationUrl);
  annotationUrl = undefined;
  annotationVideo.pause();
  annotationVideo.removeAttribute('src');
  annotationVideo.load();
  annotationMetadataReady = false;
  draftRestorePending = false;
  recordTitleInput.disabled = Boolean(file);
  stitchNumberInput.disabled = Boolean(file);
  annotationEvents = [];
  annotationUndoStack = [];
  nextEventId = 1;
  stitchStartTime = null;
  stitchEndTime = null;
  stitchNumberInput.value = '1';
  annotationDuration.textContent = '';
  annotationPanel.hidden = !file;
  setMessage(annotationMessage, '');
  if (!file) {
    renderAnnotationEvents();
    updateTrimState();
    return;
  }
  if (!file.type.startsWith('video/')) {
    document.body.classList.remove('is-annotating');
    annotationPanel.hidden = true;
    recordTitleInput.disabled = false;
    stitchNumberInput.disabled = false;
    setMessage(annotationMessage, '動画ファイルを選択してください。', 'error');
    return;
  }
  annotationUrl = URL.createObjectURL(file);
  annotationVideo.src = annotationUrl;
  annotationVideo.load();
  annotationVideo.addEventListener('loadedmetadata', async () => {
    if (generation !== annotationLoadGeneration) return;
    annotationMetadataReady = true;
    draftRestorePending = true;
    annotationDuration.textContent = Number.isFinite(annotationVideo.duration) ? `${annotationVideo.duration.toFixed(2)} 秒` : '';
    stitchStartTime = 0;
    stitchEndTime = Number.isFinite(annotationVideo.duration) ? annotationVideo.duration : null;
    recordTitleInput.disabled = true;
    stitchNumberInput.disabled = true;
    try {
      await restoreAnnotationDraft(file, generation);
    } finally {
      if (generation === annotationLoadGeneration) {
        draftRestorePending = false;
        recordTitleInput.disabled = false;
        stitchNumberInput.disabled = false;
      }
    }
    if (generation !== annotationLoadGeneration) return;
    renderAnnotationEvents();
    updateTrimState();
    annotationPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, { once: true });
  setMessage(annotationMessage, '動画を読み込みました。再生しながらイベント時刻を記録できます。');
  renderAnnotationEvents();
  updateTrimState();
}

function currentStitch() {
  const stitch = Number(stitchNumberInput.value);
  return Number.isSafeInteger(stitch) && stitch > 0 ? stitch : null;
}

function eventIsWithinTrim(entry) {
  return stitchStartTime !== null && stitchEndTime !== null && entry.time_s >= stitchStartTime && entry.time_s <= stitchEndTime;
}

function saveAnnotationUndoPoint() {
  annotationUndoStack.push({
    events: annotationEvents.map((entry) => ({ ...entry })),
    stitch_number: stitchNumberInput.value,
  });
  if (annotationUndoStack.length > 40) annotationUndoStack.shift();
}

function updateNextEvent() {
  const stitch = currentStitch();
  if (!stitch) {
    nextEventLabel.textContent = '区間番号を確認してください';
    recordNextEventButton.textContent = '区間番号を確認';
    recordNextEventButton.disabled = true;
    return;
  }
  const sequentialCodes = configuredEventCodes.filter((code) => code !== 'R' && code !== 'E');
  const marked = new Set(annotationEvents.filter((entry) => entry.stitch === stitch && sequentialCodes.includes(entry.event)).map((entry) => entry.event));
  const next = sequentialCodes.find((event) => !marked.has(event));
  nextEventLabel.textContent = `区間 ${stitch} · ${next ? `次は ${eventDescriptions[next].short}` : '設定イベントを記録済み'}`;
  recordNextEventButton.textContent = next ? `${eventDescriptions[next].short} を記録` : 'この区間は記録済み';
  recordNextEventButton.disabled = !next || !annotationMetadataReady || draftRestorePending || uploadComplete || uploadInProgress;
}

function updateTrimState() {
  stitchStartTimeLabel.textContent = stitchStartTime === null ? '未設定' : formatTime(stitchStartTime);
  stitchEndTimeLabel.textContent = stitchEndTime === null ? '未設定' : formatTime(stitchEndTime);
  const duration = Number.isFinite(annotationVideo.duration) ? annotationVideo.duration : null;
  const rangeValid = annotationMetadataReady && stitchStartTime !== null && stitchEndTime !== null && stitchStartTime >= 0 && stitchEndTime > stitchStartTime && (duration === null || stitchEndTime <= duration + 0.02);
  if (rangeValid) {
    trimDurationLabel.textContent = `切り出し ${formatTime(stitchEndTime - stitchStartTime)}`;
  } else if (stitchStartTime !== null && stitchEndTime !== null) {
    trimDurationLabel.textContent = '開始・終了の順を確認';
  } else {
    trimDurationLabel.textContent = '開始・終了を設定してください';
  }
  const includedEvents = annotationEvents.filter(eventIsWithinTrim);
  const excludedEvents = annotationEvents.length - includedEvents.length;
  submissionSummary.textContent = rangeValid
    ? `${formatTime(stitchEndTime - stitchStartTime)} · ${includedEvents.length}件を保存${excludedEvents ? ` · 範囲外 ${excludedEvents}件は除外` : ''}`
    : '保存範囲を確認してください。';
  uploadRecordButton.disabled = !selectedFile || !rangeValid || includedEvents.length === 0 || draftRestorePending || uploadComplete || uploadInProgress;
  recordSelectedEventButton.disabled = !annotationMetadataReady || draftRestorePending || uploadComplete || uploadInProgress;
  clearAnnotationsButton.disabled = !selectedFile || annotationEvents.length === 0;
  updateNextEvent();
}

function renderAnnotationEvents() {
  const sorted = [...annotationEvents].sort((a, b) => a.stitch - b.stitch || a.time_s - b.time_s || a.id - b.id);
  eventsTableBody.replaceChildren();
  for (const entry of sorted) {
    const row = document.createElement('tr');
    if (!eventIsWithinTrim(entry)) row.classList.add('outside-trim');
    const stitchCell = document.createElement('td');
    stitchCell.textContent = String(entry.stitch);
    const eventCell = document.createElement('td');
    eventCell.textContent = `${entry.event} · ${eventDescriptions[entry.event].short}${eventIsWithinTrim(entry) ? '' : ' · 範囲外'}`;
    const timeCell = document.createElement('td');
    const seekButton = document.createElement('button');
    seekButton.type = 'button';
    seekButton.className = 'event-time';
    seekButton.textContent = `${entry.time_s.toFixed(3)} s`;
    seekButton.title = '動画のこの時刻へ移動してフラグを修正';
    seekButton.addEventListener('click', () => {
      stitchNumberInput.value = String(entry.stitch);
      annotationVideo.currentTime = entry.time_s;
      updateNextEvent();
    });
    timeCell.append(seekButton);
    const actionCell = document.createElement('td');
    const deleteButton = document.createElement('button');
    deleteButton.type = 'button';
    deleteButton.className = 'delete-event';
    deleteButton.textContent = '削除';
    deleteButton.setAttribute('aria-label', `区間 ${entry.stitch}・イベント ${entry.event} の記録を削除`);
    deleteButton.addEventListener('click', () => {
      saveAnnotationUndoPoint();
      annotationEvents = annotationEvents.filter((item) => item.id !== entry.id);
      renderAnnotationEvents();
    });
    actionCell.append(deleteButton);
    row.append(stitchCell, eventCell, timeCell, actionCell);
    eventsTableBody.append(row);
  }
  emptyEvents.hidden = annotationEvents.length > 0;
  eventListSummary.textContent = `記録一覧（${annotationEvents.length}）`;
  undoLastEventButton.disabled = annotationUndoStack.length === 0;
  const latest = annotationEvents.reduce((best, entry) => !best || entry.id > best.id ? entry : best, null);
  currentEventFeedback.textContent = latest
    ? `直近: 区間 ${latest.stitch} · ${eventDescriptions[latest.event].short} · ${latest.time_s.toFixed(3)} 秒`
    : '再生しながらイベント時刻を記録できます。';
  persistAnnotationDraft();
  updateNextEvent();
  updateTrimState();
}

function recordAnnotation(eventCode) {
  if (!selectedFile || annotationPanel.hidden || !annotationMetadataReady || draftRestorePending) return;
  const stitch = currentStitch();
  if (!stitch) {
    stitchNumberInput.focus();
    setMessage(annotationMessage, '区間番号は1以上の整数で入力してください。', 'error');
    return;
  }
  const event = String(eventCode).toUpperCase();
  const time = Number(annotationVideo.currentTime || 0);
  if (!Number.isFinite(time)) return;
  const timestamp = Number(time.toFixed(3));
  const existing = configuredEventCodes.includes(event) && event !== 'R' && event !== 'E'
    ? annotationEvents.find((entry) => entry.stitch === stitch && entry.event === event)
    : undefined;
  if (existing && !window.confirm(`区間 ${stitch} の「${eventDescriptions[event].short}」を ${timestamp.toFixed(3)} 秒に変更しますか？`)) return;
  saveAnnotationUndoPoint();
  const entry = { id: existing?.id || nextEventId++, stitch, event, time_s: timestamp };
  if (existing) {
    annotationEvents = annotationEvents.map((item) => item.id === existing.id ? entry : item);
    setMessage(annotationMessage, `区間 ${stitch} の「${eventDescriptions[event].short}」を ${formatTime(timestamp)} に修正しました。`, 'success');
  } else {
    annotationEvents.push(entry);
    setMessage(annotationMessage, `区間 ${stitch} に「${eventDescriptions[event].short}」を ${formatTime(timestamp)} で記録しました。`, 'success');
    const sequentialCodes = configuredEventCodes.filter((code) => code !== 'R' && code !== 'E');
    if (event === sequentialCodes.at(-1)) stitchNumberInput.value = String(stitch + 1);
  }
  renderAnnotationEvents();
}

function setStitchBoundary(boundary) {
  if (!selectedFile || annotationPanel.hidden || draftRestorePending) return;
  if (!annotationMetadataReady) {
    setMessage(annotationMessage, '動画を読み込み中です。少し待ってから設定してください。', 'error');
    return;
  }
  const time = Number(Number(annotationVideo.currentTime || 0).toFixed(3));
  if (boundary === 'start') stitchStartTime = time;
  else stitchEndTime = time;
  updateTrimState();
  renderAnnotationEvents();
  const label = boundary === 'start' ? stitchStartName : stitchEndName;
  setMessage(annotationMessage, `${label}を ${formatTime(time)} に設定しました。`, 'success');
}

function moveOneFrame(direction) {
  if (!annotationMetadataReady) return;
  const fps = Math.max(1, Math.min(240, Number(frameRateInput.value) || 30));
  const duration = Number.isFinite(annotationVideo.duration) ? annotationVideo.duration : Number.POSITIVE_INFINITY;
  annotationVideo.currentTime = Math.max(0, Math.min(duration, annotationVideo.currentTime + direction / fps));
}

recordNextEventButton.addEventListener('click', () => {
  const stitch = currentStitch();
  if (!stitch) return;
  const sequentialCodes = configuredEventCodes.filter((code) => code !== 'R' && code !== 'E');
  const marked = new Set(annotationEvents.filter((entry) => entry.stitch === stitch && sequentialCodes.includes(entry.event)).map((entry) => entry.event));
  const next = sequentialCodes.find((event) => !marked.has(event));
  if (next) recordAnnotation(next);
});
undoLastEventButton.addEventListener('click', () => {
  const previous = annotationUndoStack.pop();
  if (!previous) return;
  annotationEvents = previous.events;
  nextEventId = Math.max(0, ...annotationEvents.map((entry) => Number(entry.id) || 0)) + 1;
  stitchNumberInput.value = previous.stitch_number;
  renderAnnotationEvents();
  setMessage(annotationMessage, '直前の変更を取り消しました。', 'success');
});
document.querySelector('#frame-back').addEventListener('click', () => moveOneFrame(-1));
document.querySelector('#frame-forward').addEventListener('click', () => moveOneFrame(1));
document.querySelector('#mark-stitch-start').addEventListener('click', () => setStitchBoundary('start'));
document.querySelector('#mark-stitch-end').addEventListener('click', () => setStitchBoundary('end'));
document.querySelectorAll('[data-playback-rate]').forEach((button) => {
  button.addEventListener('click', () => { annotationVideo.playbackRate = Number(button.dataset.playbackRate); });
});
recordSelectedEventButton.addEventListener('click', () => recordAnnotation(manualEventCode.value));
stitchNumberInput.addEventListener('input', () => {
  updateNextEvent();
  persistAnnotationDraft();
});

document.addEventListener('keydown', (event) => {
  if (appPanel.hidden || annotationPanel.hidden || event.metaKey || event.ctrlKey || event.altKey) return;
  const target = event.target;
  if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(target.tagName))) return;
  if (event.key === 'ArrowLeft') {
    event.preventDefault();
    moveOneFrame(-1);
    return;
  }
  if (event.key === 'ArrowRight') {
    event.preventDefault();
    moveOneFrame(1);
    return;
  }
  const key = event.key.toUpperCase();
  if (key === 'S' || key === 'F') {
    event.preventDefault();
    setStitchBoundary(key === 'S' ? 'start' : 'end');
  } else if (configuredEventCodes.includes(key)) {
    event.preventDefault();
    recordAnnotation(key);
  }
});

clearAnnotationsButton.addEventListener('click', async () => {
  saveAnnotationUndoPoint();
  annotationEvents = [];
  nextEventId = 1;
  stitchNumberInput.value = '1';
  const key = await annotationDraftKey();
  if (key) localStorage.removeItem(key);
  renderAnnotationEvents();
  setMessage(annotationMessage, 'イベント時刻をすべて消去しました。範囲設定は残っています。');
});

function uploadTrimmedRecord() {
  if (uploadRecordButton.disabled || !selectedFile) return;
  document.body.classList.remove('is-result-ready');
  uploadInProgress = true;
  changeVideoButton.disabled = true;
  document.body.classList.add('is-uploading');
  updateTrimState();
  uploadStatus.hidden = false;
  uploadProgress.value = 0;
  progressLabel.textContent = '0%';
  statusTitle.textContent = '動画とイベント時刻を送信中';
  setMessage(statusMessage, '動画の転送とトリミングに時間がかかる場合があります。画面を閉じずにお待ちください。');
  uploadStatus.scrollIntoView({ behavior: 'smooth', block: 'center' });

  const payload = {
    schema_version: 3,
    created_at: new Date().toISOString(),
    title: recordTitleInput.value.trim(),
    video: {
      file_name: selectedFile.name,
      size_bytes: selectedFile.size,
      duration_s: Number.isFinite(annotationVideo.duration) ? Number(annotationVideo.duration.toFixed(3)) : null,
      source: selectedVideoSource,
    },
    trim: { start_s: stitchStartTime, end_s: stitchEndTime },
    frame_rate_fps: Math.max(1, Math.min(240, Number(frameRateInput.value) || 30)),
    event_definitions: Object.fromEntries(configuredEventCodes.map((code) => [code, eventDescriptions[code]?.detail || ''])),
    event_name_definitions: Object.fromEntries(configuredEventCodes.map((code) => [code, eventDescriptions[code]?.short || `イベント ${code}`])),
    boundary_definitions: { STITCH_START: stitchStartName, STITCH_END: stitchEndName },
    event_settings_revision: eventSettingsRevision,
    events: annotationEvents
      .slice()
      .sort((a, b) => a.stitch - b.stitch || a.time_s - b.time_s || a.id - b.id)
      .map(({ stitch, event, time_s }) => ({ video: selectedFile.name, stitch, event, time_s })),
  };
  const form = new FormData();
  form.append('video', selectedFile, selectedFile.name);
  form.append('annotations', JSON.stringify(payload));
  const xhr = new XMLHttpRequest();
  xhr.open('POST', '/api/records');
  xhr.withCredentials = true;
  xhr.upload.addEventListener('progress', (event) => {
    if (!event.lengthComputable) return;
    const percent = Math.round((event.loaded / event.total) * 100);
    uploadProgress.value = percent;
    uploadProgress.setAttribute('aria-valuenow', String(percent));
    progressLabel.textContent = `${percent}%`;
  });
  xhr.addEventListener('load', async () => {
    let result = {};
    try { result = JSON.parse(xhr.responseText); } catch { /* Use the generic message below. */ }
    uploadInProgress = false;
    changeVideoButton.disabled = false;
    document.body.classList.remove('is-uploading');
    if (xhr.status >= 200 && xhr.status < 300) {
      if (!result.record_id) {
        statusTitle.textContent = '送信結果を確認できません';
        setMessage(statusMessage, 'サーバーから記録IDが返っていません。画面を再読み込みしてからもう一度お試しください。', 'error');
        uploadInProgress = false;
        updateTrimState();
        return;
      }
      uploadComplete = true;
      const draftKey = await annotationDraftKey();
      if (draftKey) localStorage.removeItem(draftKey);
      uploadProgress.value = 100;
      uploadProgress.setAttribute('aria-valuenow', '100');
      progressLabel.textContent = '100%';
      statusTitle.textContent = '送信完了';
      setMessage(statusMessage, '記録を保存しました。結果ページを開くか、一覧から続けて記録できます。','success');
      setMessage(annotationMessage, `送信完了。イベント ${result.tag_count} 件の時刻を保存しました。`, 'success');
      loadComparisonRecords();
      const resultUrl = `/result.html?id=${encodeURIComponent(result.record_id)}`;
      uploadResultLink.href = resultUrl;
      uploadResultLink.hidden = false;
      document.body.classList.add('is-result-ready');
      uploadStatus.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else {
      statusTitle.textContent = '送信できませんでした';
      const message = result.error || '通信エラーが発生しました。';
      setMessage(statusMessage, message, 'error');
      setMessage(annotationMessage, message, 'error');
    }
    updateTrimState();
  });
  xhr.addEventListener('error', () => {
    uploadInProgress = false;
    changeVideoButton.disabled = false;
    document.body.classList.remove('is-uploading');
    statusTitle.textContent = '送信できませんでした';
    setMessage(statusMessage, 'サーバーに接続できません。通信状態を確認してもう一度お試しください。', 'error');
    setMessage(annotationMessage, 'サーバーに接続できません。通信状態を確認してもう一度お試しください。', 'error');
    uploadStatus.scrollIntoView({ behavior: 'smooth', block: 'center' });
    updateTrimState();
  });
  xhr.send(form);
}

uploadRecordButton.addEventListener('click', uploadTrimmedRecord);
deleteLocalDraftsButton.addEventListener('click', deleteLocalAnnotationDrafts);
recordTitleInput.addEventListener('input', () => {
  persistAnnotationDraft();
  updateTrimState();
});

window.addEventListener('beforeunload', () => {
  if (annotationUrl) URL.revokeObjectURL(annotationUrl);
});

checkSession();
