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

let cameraStream;
let recorder;
let recordedChunks = [];
let recordedBlob;
let selectedFile;
let recordedUrl;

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
