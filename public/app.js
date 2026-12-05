const loginPanel = document.querySelector('#login-panel');
const appPanel = document.querySelector('#app-panel');
const loginForm = document.querySelector('#login-form');
const loginMessage = document.querySelector('#login-message');
const cameraMessage = document.querySelector('#camera-message');
const preview = document.querySelector('#preview');
const cameraPlaceholder = document.querySelector('#camera-placeholder');
const recordingBadge = document.querySelector('#recording-badge');
const startCameraButton = document.querySelector('#start-camera');
const startRecordingButton = document.querySelector('#start-recording');
const stopRecordingButton = document.querySelector('#stop-recording');
const recordedPanel = document.querySelector('#recorded-panel');
const recordedPreview = document.querySelector('#recorded-preview');
const recordedSize = document.querySelector('#recorded-size');
const uploadRecordingButton = document.querySelector('#upload-recording');
const discardRecordingButton = document.querySelector('#discard-recording');
const videoFileInput = document.querySelector('#video-file');
const fileLabel = document.querySelector('#file-label');
const fileInfo = document.querySelector('#file-info');
const uploadFileButton = document.querySelector('#upload-file');
const uploadStatus = document.querySelector('#upload-status');
const statusTitle = document.querySelector('#status-title');
const statusMessage = document.querySelector('#status-message');
const uploadProgress = document.querySelector('#upload-progress');
const progressLabel = document.querySelector('#progress-label');
const annotationPanel = document.querySelector('#annotation-panel');
const annotationVideo = document.querySelector('#annotation-video');
const annotationDuration = document.querySelector('#annotation-duration');
const frameRateInput = document.querySelector('#frame-rate');
const stitchNumberInput = document.querySelector('#stitch-number');
const nextEventLabel = document.querySelector('#next-event');
const eventsTableBody = document.querySelector('#events-table-body');
const emptyEvents = document.querySelector('#empty-events');
const uploadAnnotationsButton = document.querySelector('#upload-annotations');
const clearAnnotationsButton = document.querySelector('#clear-annotations');
const annotationMessage = document.querySelector('#annotation-message');

let cameraStream;
let recorder;
let recordedChunks = [];
let recordedBlob;
let selectedFile;
let recordedUrl;
let annotationUrl;
let annotationEvents = [];
let nextEventId = 1;

const eventDescriptions = {
  '1': { short: '① 準備', detail: '持針器で針をつかんだ瞬間' },
  '2': { short: '② 運針', detail: '針先が組織に触れた瞬間' },
  '3': { short: '③ 引き抜き', detail: '反対側から針先が出た瞬間' },
  '4': { short: '④ 結紮', detail: '糸を器具に巻き始めた瞬間' },
  '5': { short: '1針終了', detail: '最後の結び目を締め、糸から手を離した瞬間' },
  R: { short: '持ち直し', detail: '針をつかみ直した' },
  E: { short: '刺し直し', detail: '針を抜いて刺し直した' },
};

function setMessage(element, text, tone = '') {
  element.textContent = text;
  element.className = `message${tone ? ` ${tone}` : ''}`;
}

function formatSize(bytes) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function request(url, options = {}) {
  const response = await fetch(url, { credentials: 'same-origin', ...options });
  let data;
  try { data = await response.json(); } catch { data = {}; }
  if (!response.ok) throw new Error(data.error || '通信に失敗しました。');
  return data;
}

function showApp(authenticated) {
  loginPanel.hidden = authenticated;
  appPanel.hidden = !authenticated;
  if (authenticated) document.querySelector('#password').value = '';
}

async function checkSession() {
  try {
    const result = await request('/api/session');
    showApp(result.authenticated);
  } catch {
    showApp(false);
  }
}

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = loginForm.querySelector('button');
  button.disabled = true;
  setMessage(loginMessage, '確認しています…');
  try {
    await request('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: new FormData(loginForm).get('password') }),
    });
    setMessage(loginMessage, '');
    showApp(true);
  } catch (error) {
    setMessage(loginMessage, error.message, 'error');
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
      if (recordedUrl) URL.revokeObjectURL(recordedUrl);
      recordedUrl = URL.createObjectURL(recordedBlob);
      recordedPreview.src = recordedUrl;
      recordedSize.textContent = formatSize(recordedBlob.size);
      recordedPanel.hidden = false;
      recordedPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    recorder.start(1000);
    startRecordingButton.disabled = true;
    stopRecordingButton.disabled = false;
    recordingBadge.hidden = false;
    setMessage(cameraMessage, '撮影中です。終了ボタンを押すと送信できます。');
  } catch {
    setMessage(cameraMessage, 'このブラウザでは撮影を開始できませんでした。', 'error');
  }
});

stopRecordingButton.addEventListener('click', () => {
  if (recorder?.state === 'recording') recorder.stop();
  stopRecordingButton.disabled = true;
  startRecordingButton.disabled = false;
  recordingBadge.hidden = true;
  setMessage(cameraMessage, '撮影を終了しました。内容を確認して送信できます。', 'success');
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

function clearRecording() {
  recordedBlob = undefined;
  recordedChunks = [];
  recordedPanel.hidden = true;
  recordedPreview.removeAttribute('src');
  if (recordedUrl) URL.revokeObjectURL(recordedUrl);
  recordedUrl = undefined;
}

discardRecordingButton.addEventListener('click', () => {
  clearRecording();
  setMessage(cameraMessage, 'カメラを起動して、もう一度撮影できます。');
});

videoFileInput.addEventListener('change', () => {
  selectedFile = videoFileInput.files?.[0];
  uploadFileButton.disabled = !selectedFile;
  fileLabel.textContent = selectedFile?.name || '動画ファイルを選択';
  fileInfo.textContent = selectedFile ? `${selectedFile.name} · ${formatSize(selectedFile.size)}` : '動画ファイルが選択されていません。';
  loadAnnotationVideo(selectedFile);
});

function loadAnnotationVideo(file) {
  if (annotationUrl) URL.revokeObjectURL(annotationUrl);
  annotationUrl = undefined;
  annotationVideo.pause();
  annotationVideo.removeAttribute('src');
  annotationVideo.load();
  annotationEvents = [];
  nextEventId = 1;
  stitchNumberInput.value = '1';
  renderAnnotationEvents();
  annotationPanel.hidden = !file;
  setMessage(annotationMessage, '');
  if (!file) return;
  if (!file.type.startsWith('video/')) {
    annotationPanel.hidden = true;
    setMessage(annotationMessage, '動画ファイルを選択してください。', 'error');
    return;
  }
  annotationUrl = URL.createObjectURL(file);
  annotationVideo.src = annotationUrl;
  annotationVideo.load();
  annotationVideo.addEventListener('loadedmetadata', () => {
    annotationDuration.textContent = Number.isFinite(annotationVideo.duration) ? `${annotationVideo.duration.toFixed(2)} 秒` : '';
  }, { once: true });
  setMessage(annotationMessage, '動画を読み込みました。再生中にキーを押すと、その時刻へフラグを記録します。');
}

function currentStitch() {
  const stitch = Number(stitchNumberInput.value);
  return Number.isSafeInteger(stitch) && stitch > 0 ? stitch : 1;
}

function updateNextEvent() {
  const stitch = currentStitch();
  const marked = new Set(annotationEvents.filter((entry) => entry.stitch === stitch && /^[1-5]$/.test(entry.event)).map((entry) => entry.event));
  const next = ['1', '2', '3', '4', '5'].find((event) => !marked.has(event));
  nextEventLabel.textContent = next ? `次の記録: ${eventDescriptions[next].short}` : 'この針の工程は記録済み';
}

function renderAnnotationEvents() {
  const sorted = [...annotationEvents].sort((a, b) => a.stitch - b.stitch || a.time_s - b.time_s || a.id - b.id);
  eventsTableBody.replaceChildren();
  for (const entry of sorted) {
    const row = document.createElement('tr');
    const stitchCell = document.createElement('td');
    stitchCell.textContent = String(entry.stitch);
    const eventCell = document.createElement('td');
    eventCell.textContent = `${entry.event} · ${eventDescriptions[entry.event].short}`;
    const timeCell = document.createElement('td');
    const seekButton = document.createElement('button');
    seekButton.type = 'button';
    seekButton.className = 'event-time';
    seekButton.textContent = `${entry.time_s.toFixed(3)} s`;
    seekButton.title = '動画のこの時刻へ移動';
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
  uploadAnnotationsButton.disabled = annotationEvents.length === 0;
  clearAnnotationsButton.disabled = annotationEvents.length === 0;
  updateNextEvent();
}

function recordAnnotation(eventCode) {
  if (!selectedFile || annotationPanel.hidden) return;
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
    setMessage(annotationMessage, `${stitch}針目の「${eventDescriptions[event].short}」を ${timestamp.toFixed(3)} 秒に修正しました。`, 'success');
  } else {
    annotationEvents.push(entry);
    setMessage(annotationMessage, `${stitch}針目に「${eventDescriptions[event].short}」を ${timestamp.toFixed(3)} 秒で記録しました。`, 'success');
    if (event === '5') stitchNumberInput.value = String(stitch + 1);
  }
  renderAnnotationEvents();
}

function moveOneFrame(direction) {
  const fps = Math.max(1, Math.min(240, Number(frameRateInput.value) || 60));
  const duration = Number.isFinite(annotationVideo.duration) ? annotationVideo.duration : Number.POSITIVE_INFINITY;
  annotationVideo.currentTime = Math.max(0, Math.min(duration, annotationVideo.currentTime + direction / fps));
}

document.querySelector('#frame-back').addEventListener('click', () => moveOneFrame(-1));
document.querySelector('#frame-forward').addEventListener('click', () => moveOneFrame(1));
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
  if (/^[1-5RE]$/.test(key)) {
    event.preventDefault();
    recordAnnotation(key);
  }
});

clearAnnotationsButton.addEventListener('click', () => {
  annotationEvents = [];
  nextEventId = 1;
  stitchNumberInput.value = '1';
  renderAnnotationEvents();
  setMessage(annotationMessage, 'フラグをすべて消去しました。');
});

uploadAnnotationsButton.addEventListener('click', async () => {
  if (!selectedFile || annotationEvents.length === 0) return;
  uploadAnnotationsButton.disabled = true;
  setMessage(annotationMessage, 'JSON をサーバーへ送信しています…');
  const payload = {
    schema_version: 1,
    created_at: new Date().toISOString(),
    video: {
      file_name: selectedFile.name,
      size_bytes: selectedFile.size,
      duration_s: Number.isFinite(annotationVideo.duration) ? Number(annotationVideo.duration.toFixed(3)) : null,
    },
    frame_rate_fps: Math.max(1, Math.min(240, Number(frameRateInput.value) || 60)),
    event_definitions: Object.fromEntries(Object.entries(eventDescriptions).map(([code, definition]) => [code, definition.detail])),
    events: annotationEvents
      .slice()
      .sort((a, b) => a.stitch - b.stitch || a.time_s - b.time_s || a.id - b.id)
      .map(({ stitch, event, time_s }) => ({ video: selectedFile.name, stitch, event, time_s })),
  };
  try {
    const result = await request('/api/annotations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    setMessage(annotationMessage, `フラグを ${result.filename} としてサーバーに保存しました。`, 'success');
  } catch (error) {
    setMessage(annotationMessage, error.message, 'error');
  } finally {
    uploadAnnotationsButton.disabled = annotationEvents.length === 0;
  }
});

function uploadVideo(blob, filename, source) {
  uploadStatus.hidden = false;
  uploadProgress.value = 0;
  progressLabel.textContent = '0%';
  statusTitle.textContent = '送信中';
  setMessage(statusMessage, '画面を閉じずにお待ちください。');
  uploadRecordingButton.disabled = true;
  uploadFileButton.disabled = true;

  const form = new FormData();
  form.append('video', blob, filename);
  const xhr = new XMLHttpRequest();
  xhr.open('POST', '/api/upload');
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
    if (xhr.status >= 200 && xhr.status < 300) {
      statusTitle.textContent = '送信完了';
      uploadProgress.value = 100;
      progressLabel.textContent = '100%';
      setMessage(statusMessage, `サーバーに保存しました（${formatSize(result.size || blob.size)}）。`, 'success');
      if (source === 'recording') clearRecording();
      if (source === 'file') {
        videoFileInput.value = '';
        selectedFile = undefined;
        fileLabel.textContent = '動画ファイルを選択';
        fileInfo.textContent = '動画ファイルが選択されていません。';
      }
    } else {
      statusTitle.textContent = '送信できませんでした';
      setMessage(statusMessage, result.error || '通信エラーが発生しました。', 'error');
    }
    uploadRecordingButton.disabled = !recordedBlob;
    uploadFileButton.disabled = !selectedFile;
  });
  xhr.addEventListener('error', () => {
    statusTitle.textContent = '送信できませんでした';
    setMessage(statusMessage, 'サーバーに接続できません。通信状態を確認してもう一度お試しください。', 'error');
    uploadRecordingButton.disabled = !recordedBlob;
    uploadFileButton.disabled = !selectedFile;
  });
  xhr.send(form);
}

uploadRecordingButton.addEventListener('click', () => {
  if (!recordedBlob) return;
  const extension = recordedBlob.type.includes('mp4') ? 'mp4' : recordedBlob.type.includes('quicktime') ? 'mov' : 'webm';
  uploadVideo(recordedBlob, `recording-${new Date().toISOString().replaceAll(':', '-')}.${extension}`, 'recording');
});

uploadFileButton.addEventListener('click', () => {
  if (selectedFile) uploadVideo(selectedFile, selectedFile.name, 'file');
});

checkSession();
