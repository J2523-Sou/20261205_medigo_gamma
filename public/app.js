const loginPanel = document.querySelector('#login-panel');
const appPanel = document.querySelector('#app-panel');
const loginForm = document.querySelector('#login-form');
const loginMessage = document.querySelector('#login-message');
const userForm = document.querySelector('#user-form');
const adminPanel = document.querySelector('#admin-panel');
const adminUserList = document.querySelector('#admin-user-list');
const adminMessage = document.querySelector('#admin-message');
const accountLabel = document.querySelector('#account-label');
const cameraMessage = document.querySelector('#camera-message');
const preview = document.querySelector('#preview');
const cameraPlaceholder = document.querySelector('#camera-placeholder');
const recordingBadge = document.querySelector('#recording-badge');
const startCameraButton = document.querySelector('#start-camera');
const startRecordingButton = document.querySelector('#start-recording');
const stopRecordingButton = document.querySelector('#stop-recording');
const videoFileInput = document.querySelector('#video-file');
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
let nextEventId = 1;
let stitchStartTime = null;
let stitchEndTime = null;
let uploadComplete = false;
let uploadInProgress = false;
let annotationMetadataReady = false;

const eventDescriptions = {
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

function setMessage(element, text, tone = '') {
  element.textContent = text;
  element.className = `message${tone ? ` ${tone}` : ''}`;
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
  if (authenticated) {
    accountLabel.textContent = `${user?.display_name || user?.username || ''}（${user?.role === 'admin' ? '管理者' : 'ユーザー'}）`;
    adminPanel.hidden = user?.role !== 'admin';
    if (user?.role === 'admin') loadAdminUsers();
    loadComparisonRecords();
  } else {
    adminPanel.hidden = true;
    loginForm.reset();
  }
}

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
      setMessage(cameraMessage, '撮影した動画を読み込みました。縫合区間とフラグを設定してください。', 'success');
    });
    recorder.start(1000);
    startRecordingButton.disabled = true;
    stopRecordingButton.disabled = false;
    recordingBadge.hidden = false;
    setMessage(cameraMessage, '撮影中です。縫合が終わったら撮影終了を押してください。');
  } catch {
    setMessage(cameraMessage, 'このブラウザでは撮影を開始できませんでした。', 'error');
  }
});

stopRecordingButton.addEventListener('click', () => {
  if (recorder?.state === 'recording') recorder.stop();
  stopRecordingButton.disabled = true;
  startRecordingButton.disabled = false;
  recordingBadge.hidden = true;
  setMessage(cameraMessage, '撮影を終了しました。動画を確認して縫合開始・終了とフラグを設定できます。', 'success');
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

function setSelectedVideo(file, source) {
  selectedFile = file;
  selectedVideoSource = source;
  uploadComplete = false;
  if (source === 'recording') videoFileInput.value = '';
  if (file) {
    fileLabel.textContent = file.name;
    fileInfo.textContent = `${file.name} · ${formatSize(file.size)}`;
  } else {
    fileLabel.textContent = '動画ファイルを選択';
    fileInfo.textContent = '動画ファイルが選択されていません。フラグ設定後、動画と JSON をまとめて送信できます。';
  }
  recordTitleInput.value = '';
  recordTitleInput.placeholder = file ? file.name.replace(/\.[^.]+$/, '') : '例：練習1・2針目';
  loadAnnotationVideo(file);
}

function loadAnnotationVideo(file) {
  if (annotationUrl) URL.revokeObjectURL(annotationUrl);
  annotationUrl = undefined;
  annotationVideo.pause();
  annotationVideo.removeAttribute('src');
  annotationVideo.load();
  annotationMetadataReady = false;
  annotationEvents = [];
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
    annotationPanel.hidden = true;
    setMessage(annotationMessage, '動画ファイルを選択してください。', 'error');
    return;
  }
  annotationUrl = URL.createObjectURL(file);
  annotationVideo.src = annotationUrl;
  annotationVideo.load();
  annotationVideo.addEventListener('loadedmetadata', () => {
    annotationMetadataReady = true;
    annotationDuration.textContent = Number.isFinite(annotationVideo.duration) ? `${annotationVideo.duration.toFixed(2)} 秒` : '';
    updateTrimState();
  }, { once: true });
  setMessage(annotationMessage, '動画を読み込みました。縫合開始・終了を指定してからフラグを記録してください。');
  renderAnnotationEvents();
  updateTrimState();
}

function currentStitch() {
  const stitch = Number(stitchNumberInput.value);
  return Number.isSafeInteger(stitch) && stitch > 0 ? stitch : 1;
}

function eventIsWithinTrim(entry) {
  return stitchStartTime !== null && stitchEndTime !== null && entry.time_s >= stitchStartTime && entry.time_s <= stitchEndTime;
}

function updateNextEvent() {
  const stitch = currentStitch();
  const marked = new Set(annotationEvents.filter((entry) => entry.stitch === stitch && /^[1-5]$/.test(entry.event)).map((entry) => entry.event));
  const next = ['1', '2', '3', '4', '5'].find((event) => !marked.has(event));
  nextEventLabel.textContent = next ? `次の記録: ${eventDescriptions[next].short}` : 'この針の工程は記録済み';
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
  uploadRecordButton.disabled = !selectedFile || !rangeValid || includedEvents.length === 0 || uploadComplete || uploadInProgress;
  clearAnnotationsButton.disabled = !selectedFile || (annotationEvents.length === 0 && stitchStartTime === null && stitchEndTime === null);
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
    deleteButton.setAttribute('aria-label', `${entry.stitch}針目 ${entry.event} のフラグを削除`);
    deleteButton.addEventListener('click', () => {
      annotationEvents = annotationEvents.filter((item) => item.id !== entry.id);
      renderAnnotationEvents();
    });
    actionCell.append(deleteButton);
    row.append(stitchCell, eventCell, timeCell, actionCell);
    eventsTableBody.append(row);
  }
  emptyEvents.hidden = annotationEvents.length > 0;
  updateNextEvent();
  updateTrimState();
}

function recordAnnotation(eventCode) {
  if (!selectedFile || annotationPanel.hidden || !annotationMetadataReady) return;
  const stitch = currentStitch();
  const event = String(eventCode).toUpperCase();
  const time = Number(annotationVideo.currentTime || 0);
  if (!Number.isFinite(time)) return;
  const timestamp = Number(time.toFixed(3));
  const existing = /^[1-5]$/.test(event)
    ? annotationEvents.find((entry) => entry.stitch === stitch && entry.event === event)
    : undefined;
  const entry = { id: existing?.id || nextEventId++, stitch, event, time_s: timestamp };
  if (existing) {
    annotationEvents = annotationEvents.map((item) => item.id === existing.id ? entry : item);
    setMessage(annotationMessage, `${stitch}針目の「${eventDescriptions[event].short}」を ${formatTime(timestamp)} に修正しました。`, 'success');
  } else {
    annotationEvents.push(entry);
    setMessage(annotationMessage, `${stitch}針目に「${eventDescriptions[event].short}」を ${formatTime(timestamp)} で記録しました。`, 'success');
    if (event === '5') stitchNumberInput.value = String(stitch + 1);
  }
  renderAnnotationEvents();
}

function setStitchBoundary(boundary) {
  if (!selectedFile || annotationPanel.hidden) return;
  if (!annotationMetadataReady) {
    setMessage(annotationMessage, '動画を読み込み中です。少し待ってから設定してください。', 'error');
    return;
  }
  const time = Number(Number(annotationVideo.currentTime || 0).toFixed(3));
  if (boundary === 'start') stitchStartTime = time;
  else stitchEndTime = time;
  updateTrimState();
  renderAnnotationEvents();
  const label = boundary === 'start' ? '縫合開始' : '縫合終了';
  setMessage(annotationMessage, `${label}を ${formatTime(time)} に設定しました。`, 'success');
}

function moveOneFrame(direction) {
  if (!annotationMetadataReady) return;
  const fps = Math.max(1, Math.min(240, Number(frameRateInput.value) || 60));
  const duration = Number.isFinite(annotationVideo.duration) ? annotationVideo.duration : Number.POSITIVE_INFINITY;
  annotationVideo.currentTime = Math.max(0, Math.min(duration, annotationVideo.currentTime + direction / fps));
}

document.querySelector('#frame-back').addEventListener('click', () => moveOneFrame(-1));
document.querySelector('#frame-forward').addEventListener('click', () => moveOneFrame(1));
document.querySelector('#mark-stitch-start').addEventListener('click', () => setStitchBoundary('start'));
document.querySelector('#mark-stitch-end').addEventListener('click', () => setStitchBoundary('end'));
document.querySelectorAll('[data-playback-rate]').forEach((button) => {
  button.addEventListener('click', () => { annotationVideo.playbackRate = Number(button.dataset.playbackRate); });
});
document.querySelectorAll('[data-event]').forEach((button) => {
  button.addEventListener('click', () => recordAnnotation(button.dataset.event));
});
stitchNumberInput.addEventListener('input', updateNextEvent);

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
  } else if (/^[1-5RE]$/.test(key)) {
    event.preventDefault();
    recordAnnotation(key);
  }
});

clearAnnotationsButton.addEventListener('click', () => {
  annotationEvents = [];
  nextEventId = 1;
  stitchStartTime = null;
  stitchEndTime = null;
  stitchNumberInput.value = '1';
  renderAnnotationEvents();
  setMessage(annotationMessage, '縫合区間とフラグをすべて消去しました。');
});

function uploadTrimmedRecord() {
  if (uploadRecordButton.disabled || !selectedFile) return;
  uploadInProgress = true;
  updateTrimState();
  uploadStatus.hidden = false;
  uploadProgress.value = 0;
  progressLabel.textContent = '0%';
  statusTitle.textContent = '動画とフラグを送信中';
  setMessage(statusMessage, '動画の転送とトリミングに時間がかかる場合があります。画面を閉じずにお待ちください。');

  const payload = {
    schema_version: 2,
    created_at: new Date().toISOString(),
    title: recordTitleInput.value.trim(),
    video: {
      file_name: selectedFile.name,
      size_bytes: selectedFile.size,
      duration_s: Number.isFinite(annotationVideo.duration) ? Number(annotationVideo.duration.toFixed(3)) : null,
      source: selectedVideoSource,
    },
    trim: { start_s: stitchStartTime, end_s: stitchEndTime },
    frame_rate_fps: Math.max(1, Math.min(240, Number(frameRateInput.value) || 60)),
    event_definitions: Object.fromEntries(Object.entries(eventDescriptions).map(([code, definition]) => [code, definition.detail])),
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
    progressLabel.textContent = `${percent}%`;
  });
  xhr.addEventListener('load', () => {
    let result = {};
    try { result = JSON.parse(xhr.responseText); } catch { /* Use the generic message below. */ }
    uploadInProgress = false;
    if (xhr.status >= 200 && xhr.status < 300) {
      if (!result.record_id) {
        statusTitle.textContent = '送信結果を確認できません';
        setMessage(statusMessage, 'サーバーから記録IDが返っていません。画面を再読み込みしてからもう一度お試しください。', 'error');
        uploadInProgress = false;
        updateTrimState();
        return;
      }
      uploadComplete = true;
      uploadProgress.value = 100;
      progressLabel.textContent = '100%';
      statusTitle.textContent = '送信完了';
      setMessage(statusMessage, '記録を保存しました。イベント時間の結果ページを開きます。','success');
      setMessage(annotationMessage, `送信完了。縫合開始からの秒数に補正した工程フラグ ${result.tag_count} 件と開始・終了マーカーを保存しました。`, 'success');
      loadComparisonRecords();
      const resultUrl = `/result.html?id=${encodeURIComponent(result.record_id)}`;
      uploadResultLink.href = resultUrl;
      uploadResultLink.hidden = false;
      window.location.replace(resultUrl);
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
    statusTitle.textContent = '送信できませんでした';
    setMessage(statusMessage, 'サーバーに接続できません。通信状態を確認してもう一度お試しください。', 'error');
    setMessage(annotationMessage, 'サーバーに接続できません。通信状態を確認してもう一度お試しください。', 'error');
    updateTrimState();
  });
  xhr.send(form);
}

uploadRecordButton.addEventListener('click', uploadTrimmedRecord);

window.addEventListener('beforeunload', () => {
  if (annotationUrl) URL.revokeObjectURL(annotationUrl);
});

checkSession();
