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
const videoFileInput = document.querySelector('#video-file');
const fileLabel = document.querySelector('#file-label');
const fileInfo = document.querySelector('#file-info');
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
const uploadRecordButton = document.querySelector('#upload-annotations');
const clearAnnotationsButton = document.querySelector('#clear-annotations');
const annotationMessage = document.querySelector('#annotation-message');
const stitchStartTimeLabel = document.querySelector('#stitch-start-time');
const stitchEndTimeLabel = document.querySelector('#stitch-end-time');
const trimDurationLabel = document.querySelector('#trim-duration');
const roiCanvas = document.querySelector('#roi-canvas');
const roiContext = roiCanvas.getContext('2d');
const roiModeButton = document.querySelector('#roi-mode-button');
const scaleModeButton = document.querySelector('#scale-mode-button');
const deformationScaleValue = document.querySelector('#deformation-scale-value');
const deformationSetupMessage = document.querySelector('#deformation-setup-message');
const calibrationLengthInput = document.querySelector('#calibration-length-mm');
const deformationThresholdInput = document.querySelector('#deformation-threshold');
const deformationResults = document.querySelector('#deformation-results');
const comparisonLeftSelect = document.querySelector('#comparison-left');
const comparisonRightSelect = document.querySelector('#comparison-right');
const compareRecordsButton = document.querySelector('#compare-records-button');
const comparisonMessage = document.querySelector('#comparison-message');
const comparisonOutput = document.querySelector('#comparison-output');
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
let roiSelection = null;
let roiDragStart = null;
let scaleLine = null;
let scalePoints = [];
let roiInteractionMode = 'roi';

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
  if (!response.ok) throw new Error(data.error || '通信に失敗しました。');
  return data;
}

function showApp(authenticated) {
  loginPanel.hidden = authenticated;
  appPanel.hidden = !authenticated;
  if (authenticated) {
    document.querySelector('#password').value = '';
    loadComparisonRecords();
  }
}

async function checkSession() {
  try {
    const result = await request('/api/session');
    showApp(result.authenticated);
  } catch {
    showApp(false);
  }
}

function updateCompareButton() {
  compareRecordsButton.disabled = !comparisonLeftSelect.value || !comparisonRightSelect.value ||
    comparisonLeftSelect.value === comparisonRightSelect.value;
}

async function loadComparisonRecords() {
  if (appPanel.hidden) return;
  try {
    const result = await request('/api/records');
    savedComparisonRecords = result.records || [];
    for (const select of [comparisonLeftSelect, comparisonRightSelect]) {
      const previous = select.value;
      select.replaceChildren();
      const prompt = document.createElement('option');
      prompt.value = '';
      prompt.textContent = savedComparisonRecords.length ? '動画を選択' : '解析済みの動画がありません';
      select.append(prompt);
      for (const record of savedComparisonRecords) {
        const option = document.createElement('option');
        option.value = record.id;
        const date = record.created_at ? new Date(record.created_at).toLocaleString() : '日時不明';
        option.textContent = `${record.source_name} · ${date}`;
        select.append(option);
      }
      if (savedComparisonRecords.some((record) => record.id === previous)) select.value = previous;
    }
    setMessage(comparisonMessage, savedComparisonRecords.length < 2
      ? '比較には解析済みの動画が2件必要です。先に動画を2件アップロードしてください。'
      : `${savedComparisonRecords.length} 件の解析済み動画を読み込みました。`);
    updateCompareButton();
  } catch (error) {
    setMessage(comparisonMessage, error.message, 'error');
  }
}

function formatMetric(value, unit, digits = 2) {
  return Number.isFinite(value) ? `${value.toFixed(digits)} ${unit}` : '-';
}

async function compareSavedVideos() {
  if (compareRecordsButton.disabled) return;
  compareRecordsButton.disabled = true;
  setMessage(comparisonMessage, '比較データを読み込んでいます…');
  try {
    const query = new URLSearchParams({ left: comparisonLeftSelect.value, right: comparisonRightSelect.value });
    const result = await request(`/api/records/compare?${query}`);
    const [left, right] = result.records;
    const leftLabel = `${left.source_name} · ${left.created_at ? new Date(left.created_at).toLocaleString() : ''}`;
    const rightLabel = `${right.source_name} · ${right.created_at ? new Date(right.created_at).toLocaleString() : ''}`;
    document.querySelector('#comparison-left-title').textContent = leftLabel;
    document.querySelector('#comparison-right-title').textContent = rightLabel;
    document.querySelector('#comparison-left-heading').textContent = left.source_name;
    document.querySelector('#comparison-right-heading').textContent = right.source_name;
    document.querySelector('#comparison-left-video').src = `/api/records/${left.id}/video`;
    document.querySelector('#comparison-right-video').src = `/api/records/${right.id}/video`;
    document.querySelector('#comparison-left-heatmap').src = `/api/records/${left.id}/heatmap`;
    document.querySelector('#comparison-right-heatmap').src = `/api/records/${right.id}/heatmap`;
    const metricSpecs = [
      ['ピーク変位 (P99)', 'peak_p99_displacement_mm', 'mm', 2],
      ['しきい値超過面積', 'peak_area_over_threshold_mm2', 'mm²', 1],
      ['累積平均変位', 'cumulative_mean_displacement_mm_s', 'mm·s', 2],
      ['終了後の残留変位', 'end_residual_p99_displacement_mm', 'mm', 2],
    ];
    const body = document.querySelector('#comparison-metrics-body');
    body.replaceChildren();
    for (const [label, key, unit, digits] of metricSpecs) {
      const a = Number(left.metrics[key]);
      const b = Number(right.metrics[key]);
      const row = document.createElement('tr');
      for (const value of [label, formatMetric(a, unit, digits), formatMetric(b, unit, digits), formatMetric(b - a, unit, digits)]) {
        const cell = document.createElement('td');
        cell.textContent = value;
        row.append(cell);
      }
      body.append(row);
    }
    drawComparisonChart(left.timeseries, right.timeseries);
    comparisonOutput.hidden = false;
    setMessage(comparisonMessage, '比較を表示しました。差分は動画Bから動画Aを引いた値です。', 'success');
  } catch (error) {
    setMessage(comparisonMessage, error.message, 'error');
  } finally {
    updateCompareButton();
  }
}

function drawComparisonChart(leftRows, rightRows) {
  const canvas = document.querySelector('#comparison-chart');
  const rect = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.round(rect.width * ratio));
  canvas.height = Math.max(1, Math.round(rect.height * ratio));
  const context = canvas.getContext('2d');
  context.scale(ratio, ratio);
  const width = rect.width;
  const height = rect.height;
  const pad = { left: 48, right: 14, top: 16, bottom: 32 };
  const rows = [leftRows, rightRows];
  const maxTime = Math.max(1, ...rows.flatMap((series) => series.map((row) => row.time_from_stitch_start_s)));
  const maxValue = Math.max(0.1, ...rows.flatMap((series) => series.map((row) => row.p99_displacement_mm)));
  context.clearRect(0, 0, width, height);
  context.strokeStyle = '#dfe6ed';
  context.beginPath();
  context.moveTo(pad.left, pad.top); context.lineTo(pad.left, height - pad.bottom); context.lineTo(width - pad.right, height - pad.bottom); context.stroke();
  context.fillStyle = '#607080'; context.font = '11px sans-serif';
  context.fillText(`${maxValue.toFixed(1)} mm`, 4, pad.top + 5);
  context.fillText('0', 18, height - pad.bottom + 4);
  context.fillText(`${maxTime.toFixed(0)} s`, width - 48, height - 8);
  const colors = ['#2878c8', '#db7b27'];
  rows.forEach((series, seriesIndex) => {
    context.strokeStyle = colors[seriesIndex]; context.lineWidth = 2; context.beginPath();
    series.forEach((row, index) => {
      const x = pad.left + (width - pad.left - pad.right) * row.time_from_stitch_start_s / maxTime;
      const y = height - pad.bottom - (height - pad.top - pad.bottom) * row.p99_displacement_mm / maxValue;
      if (index === 0) context.moveTo(x, y); else context.lineTo(x, y);
    });
    context.stroke();
  });
  context.fillStyle = colors[0]; context.fillRect(width - 136, 8, 10, 10); context.fillStyle = '#38495a'; context.fillText('動画 A', width - 122, 17);
  context.fillStyle = colors[1]; context.fillRect(width - 76, 8, 10, 10); context.fillStyle = '#38495a'; context.fillText('動画 B', width - 62, 17);
}

document.querySelector('#refresh-comparison-records').addEventListener('click', loadComparisonRecords);
comparisonLeftSelect.addEventListener('change', updateCompareButton);
comparisonRightSelect.addEventListener('change', updateCompareButton);
compareRecordsButton.addEventListener('click', compareSavedVideos);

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
  loadAnnotationVideo(file);
}

function loadAnnotationVideo(file) {
  if (annotationUrl) URL.revokeObjectURL(annotationUrl);
  annotationUrl = undefined;
  annotationVideo.pause();
  annotationVideo.removeAttribute('src');
  annotationVideo.load();
  annotationMetadataReady = false;
  roiSelection = null;
  roiDragStart = null;
  scaleLine = null;
  scalePoints = [];
  deformationResults.hidden = true;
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
    requestAnimationFrame(drawRoiFrame);
  }, { once: true });
  setMessage(annotationMessage, '動画を読み込みました。縫合開始・終了を指定してからフラグを記録してください。');
  renderAnnotationEvents();
  updateTrimState();
}

function drawRoiFrame() {
  if (!annotationVideo.videoWidth || !annotationVideo.videoHeight) return;
  const maxWidth = 720;
  const ratio = Math.min(1, maxWidth / annotationVideo.videoWidth);
  roiCanvas.width = Math.round(annotationVideo.videoWidth * ratio);
  roiCanvas.height = Math.round(annotationVideo.videoHeight * ratio);
  roiContext.drawImage(annotationVideo, 0, 0, roiCanvas.width, roiCanvas.height);
  if (roiSelection) {
    const { x, y, w, h } = roiSelection;
    roiContext.fillStyle = 'rgba(42, 184, 117, 0.18)';
    roiContext.strokeStyle = '#16a36a';
    roiContext.lineWidth = Math.max(2, roiCanvas.width / 300);
    roiContext.fillRect(x * roiCanvas.width, y * roiCanvas.height, w * roiCanvas.width, h * roiCanvas.height);
    roiContext.strokeRect(x * roiCanvas.width, y * roiCanvas.height, w * roiCanvas.width, h * roiCanvas.height);
  }
  if (scaleLine) {
    roiContext.strokeStyle = '#ffdf4d';
    roiContext.fillStyle = '#ffdf4d';
    roiContext.lineWidth = Math.max(2, roiCanvas.width / 300);
    roiContext.beginPath();
    roiContext.moveTo(scaleLine.x1 * roiCanvas.width, scaleLine.y1 * roiCanvas.height);
    roiContext.lineTo(scaleLine.x2 * roiCanvas.width, scaleLine.y2 * roiCanvas.height);
    roiContext.stroke();
    for (const point of [[scaleLine.x1, scaleLine.y1], [scaleLine.x2, scaleLine.y2]]) {
      roiContext.beginPath();
      roiContext.arc(point[0] * roiCanvas.width, point[1] * roiCanvas.height, Math.max(4, roiCanvas.width / 100), 0, Math.PI * 2);
      roiContext.fill();
    }
  }
}

function roiCanvasPoint(event) {
  const rect = roiCanvas.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
    y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
  };
}

document.querySelector('#refresh-roi-frame').addEventListener('click', () => {
  if (annotationMetadataReady) drawRoiFrame();
});
roiModeButton.addEventListener('click', () => {
  roiInteractionMode = 'roi';
  roiModeButton.classList.add('active');
  scaleModeButton.classList.remove('active');
  setMessage(deformationSetupMessage, '組織をドラッグして測定範囲を囲んでください。');
});
scaleModeButton.addEventListener('click', () => {
  roiInteractionMode = 'scale';
  scalePoints = [];
  roiModeButton.classList.remove('active');
  scaleModeButton.classList.add('active');
  setMessage(deformationSetupMessage, '定規上の既知の距離の両端をタップしてください。');
});
roiCanvas.addEventListener('pointerdown', (event) => {
  if (!annotationMetadataReady) return;
  roiCanvas.setPointerCapture(event.pointerId);
  const point = roiCanvasPoint(event);
  if (roiInteractionMode === 'roi') roiDragStart = point;
  else {
    scalePoints.push(point);
    if (scalePoints.length === 2) {
      const dx = (scalePoints[1].x - scalePoints[0].x) * roiCanvas.width;
      const dy = (scalePoints[1].y - scalePoints[0].y) * roiCanvas.height;
      const originalPixels = Math.hypot(dx, dy) * annotationVideo.videoWidth / roiCanvas.width;
      const knownMm = Number(calibrationLengthInput.value);
      if (originalPixels > 0 && knownMm > 0) {
        scaleLine = { x1: scalePoints[0].x, y1: scalePoints[0].y, x2: scalePoints[1].x, y2: scalePoints[1].y };
        deformationScaleValue.textContent = `${(knownMm / originalPixels).toFixed(4)} mm/px`;
        setMessage(deformationSetupMessage, `縮尺を設定しました（${knownMm} mm の線分）。`, 'success');
      }
      scalePoints = [];
    }
    drawRoiFrame();
  }
});
roiCanvas.addEventListener('pointermove', (event) => {
  if (!roiDragStart || roiInteractionMode !== 'roi') return;
  const point = roiCanvasPoint(event);
  roiSelection = {
    x: Math.min(roiDragStart.x, point.x), y: Math.min(roiDragStart.y, point.y),
    w: Math.abs(point.x - roiDragStart.x), h: Math.abs(point.y - roiDragStart.y),
  };
  drawRoiFrame();
});
roiCanvas.addEventListener('pointerup', () => {
  if (!roiDragStart) return;
  roiDragStart = null;
  if (roiSelection?.w > 0.02 && roiSelection?.h > 0.02) setMessage(deformationSetupMessage, '測定範囲を設定しました。手や器具が入らない組織部分を選ぶと安定します。', 'success');
  else roiSelection = null;
  drawRoiFrame();
  updateTrimState();
});
calibrationLengthInput.addEventListener('change', () => {
  if (scaleLine) {
    scaleLine = null;
    deformationScaleValue.textContent = '縮尺を再設定してください';
  }
  updateTrimState();
});
deformationThresholdInput.addEventListener('input', updateTrimState);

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
  const knownMm = Number(calibrationLengthInput.value);
  const lineLengthCanvasPx = scaleLine ? Math.hypot((scaleLine.x2 - scaleLine.x1) * roiCanvas.width, (scaleLine.y2 - scaleLine.y1) * roiCanvas.height) : 0;
  const mmPerPx = lineLengthCanvasPx > 0 && annotationVideo.videoWidth > 0
    ? knownMm / (lineLengthCanvasPx * annotationVideo.videoWidth / roiCanvas.width) : NaN;
  const threshold = Number(deformationThresholdInput.value);
  const analysisReady = Boolean(roiSelection && roiSelection.w > 0.02 && roiSelection.h > 0.02 && Number.isFinite(mmPerPx) && mmPerPx > 0 && Number.isFinite(threshold) && threshold >= 0.05);
  uploadRecordButton.disabled = !selectedFile || !rangeValid || includedEvents.length === 0 || !analysisReady || uploadComplete || uploadInProgress;
  if (selectedFile && !analysisReady && annotationMetadataReady) {
    setMessage(deformationSetupMessage, '組織範囲を選び、定規で縮尺を設定すると解析できます。');
  }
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
    video: {
      file_name: selectedFile.name,
      size_bytes: selectedFile.size,
      duration_s: Number.isFinite(annotationVideo.duration) ? Number(annotationVideo.duration.toFixed(3)) : null,
      source: selectedVideoSource,
    },
    trim: { start_s: stitchStartTime, end_s: stitchEndTime },
    analysis: {
      roi: roiSelection,
      mm_per_px: Number(deformationScaleValue.textContent.match(/[\d.]+/)?.[0]),
      threshold_mm: Number(deformationThresholdInput.value),
    },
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
      uploadComplete = true;
      uploadProgress.value = 100;
      progressLabel.textContent = '100%';
      statusTitle.textContent = '送信完了';
      setMessage(statusMessage, `切り出し動画 ${result.video_filename} とフラグ JSON ${result.json_filename} を保存しました。`,'success');
      setMessage(annotationMessage, `送信完了。縫合開始からの秒数に補正した工程フラグ ${result.tag_count} 件と開始・終了マーカーを保存しました。`, 'success');
      if (result.analysis?.metrics) {
        const metrics = result.analysis.metrics;
        document.querySelector('#metric-peak-displacement').textContent = `${metrics.peak_p99_displacement_mm.toFixed(2)} mm`;
        document.querySelector('#metric-peak-area').textContent = `${metrics.peak_area_over_threshold_mm2.toFixed(1)} mm²`;
        document.querySelector('#metric-cumulative').textContent = `${metrics.cumulative_mean_displacement_mm_s.toFixed(2)} mm·s`;
        document.querySelector('#metric-residual').textContent = `${metrics.end_residual_p99_displacement_mm.toFixed(2)} mm`;
        document.querySelector('#peak-heatmap').src = `/api/records/${result.record_id}/heatmap`;
        document.querySelector('#heatmap-caption').textContent = `ピーク変位の時刻: ${metrics.peak_source_time_s.toFixed(2)} 秒（元動画）`;
        drawDeformationChart(result.analysis.timeseries || []);
        deformationResults.hidden = false;
        loadComparisonRecords();
      }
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

function drawDeformationChart(rows) {
  const canvas = document.querySelector('#deformation-chart');
  const rect = canvas.getBoundingClientRect();
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.round(rect.width * scale));
  canvas.height = Math.max(1, Math.round(rect.height * scale));
  const context = canvas.getContext('2d');
  context.scale(scale, scale);
  const width = rect.width;
  const height = rect.height;
  const pad = { left: 42, right: 12, top: 12, bottom: 28 };
  context.clearRect(0, 0, width, height);
  if (!rows.length) return;
  const maxTime = Math.max(1, rows.at(-1).time_from_stitch_start_s);
  const maxValue = Math.max(0.1, ...rows.map((row) => row.p99_displacement_mm));
  context.strokeStyle = '#e4eaf0';
  context.fillStyle = '#607080';
  context.font = '11px sans-serif';
  context.beginPath(); context.moveTo(pad.left, pad.top); context.lineTo(pad.left, height - pad.bottom); context.lineTo(width - pad.right, height - pad.bottom); context.stroke();
  context.fillText(`${maxValue.toFixed(1)} mm`, 4, pad.top + 5);
  context.fillText('0', 18, height - pad.bottom + 4);
  context.fillText('縫合開始からの時間', Math.max(pad.left, width / 2 - 40), height - 6);
  context.strokeStyle = '#278e62'; context.lineWidth = 2; context.beginPath();
  rows.forEach((row, index) => {
    const x = pad.left + (width - pad.left - pad.right) * row.time_from_stitch_start_s / maxTime;
    const y = height - pad.bottom - (height - pad.top - pad.bottom) * row.p99_displacement_mm / maxValue;
    if (index === 0) context.moveTo(x, y); else context.lineTo(x, y);
  });
  context.stroke();
}

window.addEventListener('beforeunload', () => {
  if (annotationUrl) URL.revokeObjectURL(annotationUrl);
});

checkSession();
