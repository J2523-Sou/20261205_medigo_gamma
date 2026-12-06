const loading = document.querySelector('#result-loading');
const errorPanel = document.querySelector('#result-error');
const errorMessage = document.querySelector('#result-error-message');
const content = document.querySelector('#result-content');
const picker = document.querySelector('#result-picker');
const pickerList = document.querySelector('#result-picker-list');

const eventNames = {
  '1': '① 準備',
  '2': '② 運針',
  '3': '③ 引き抜き',
  '4': '④ 結紮',
  '5': '1針終了',
  R: '持ち直し',
  E: '刺し直し',
};
const eventColors = {
  '1': '#4779d7', '2': '#21a18b', '3': '#e09a35', '4': '#9568cb',
  '5': '#df6d78', R: '#73869f', E: '#d17743',
};

function formatDuration(seconds) {
  const safe = Math.max(0, Number(seconds) || 0);
  if (safe < 60) return `${safe.toFixed(1)} 秒`;
  const minutes = Math.floor(safe / 60);
  const remainder = Math.floor(safe % 60);
  return `${minutes} 分 ${String(remainder).padStart(2, '0')} 秒`;
}

function getResultEvents(record) {
  const duration = Math.max(0, Number(record.duration_s) || 0);
  const events = Array.isArray(record.events) ? record.events : [];
  const markers = events
    .filter((entry) => entry && !String(entry.event).startsWith('STITCH_') && Number.isFinite(Number(entry.time_s)))
    .map((entry, index) => ({ event: String(entry.event), stitch: Number(entry.stitch) || 0, time_s: Number(entry.time_s), index }))
    .sort((a, b) => a.time_s - b.time_s || a.index - b.index);
  markers.forEach((event, index) => {
    const next = markers[index + 1];
    event.end_s = next ? Math.max(event.time_s, next.time_s) : Math.max(event.time_s, duration);
  });
  return { duration, events: markers };
}

function seekToResultTime(video, duration, time) {
  video.currentTime = Math.max(0, Math.min(duration, time));
  video.focus({ preventScroll: true });
  video.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function positionBandTooltip(chart, tooltip, anchor, clientX, clientY) {
  tooltip.textContent = anchor.dataset.tooltip;
  tooltip.hidden = false;
  const chartRect = chart.getBoundingClientRect();
  const tooltipWidth = Math.min(260, chartRect.width - 16);
  const x = clientX ? clientX - chartRect.left : anchor.getBoundingClientRect().left - chartRect.left;
  const y = clientY ? clientY - chartRect.top : anchor.getBoundingClientRect().top - chartRect.top;
  tooltip.style.left = `${Math.max(8, Math.min(chartRect.width - tooltipWidth - 8, x - tooltipWidth / 2))}px`;
  tooltip.style.top = `${Math.max(4, y - 42)}px`;
}

function renderSummary(record) {
  Object.assign(eventNames, record.event_name_definitions || {});
  if (record.boundary_definitions?.STITCH_START) eventNames.STITCH_START = record.boundary_definitions.STITCH_START;
  if (record.boundary_definitions?.STITCH_END) eventNames.STITCH_END = record.boundary_definitions.STITCH_END;
  const { duration, events } = getResultEvents(record);
  document.querySelector('#result-total-time').textContent = formatDuration(duration);
  document.querySelector('#result-event-count').textContent = `${events.length} 件`;
  document.querySelector('#result-record-name').textContent = `${record.title || '動画記録'} · 元動画: ${record.source_name || '動画'} · ${record.created_at ? new Date(record.created_at).toLocaleString() : '日時不明'}`;

  const list = document.querySelector('#stitch-results');
  list.replaceChildren();
  const byStitch = new Map();
  for (const event of events) {
    const stitch = Number.isSafeInteger(event.stitch) && event.stitch > 0 ? event.stitch : 0;
    if (!byStitch.has(stitch)) byStitch.set(stitch, []);
    byStitch.get(stitch).push(event);
  }
  const resultVideo = document.querySelector('#result-video');
  const chart = document.createElement('div');
  chart.className = 'stitch-band-chart';
  chart.setAttribute('role', 'group');
  chart.setAttribute('aria-label', '区間ごとのイベント帯グラフ。横軸は動画の経過時間');
  const axis = document.createElement('div');
  axis.className = 'stitch-band-chart-axis';
  const axisLabel = document.createElement('span');
  axisLabel.textContent = '区間番号';
  const axisTimes = document.createElement('span');
  for (const tick of ['0%', '25%', '50%', '75%', '100%']) {
    const tickLabel = document.createElement('span');
    tickLabel.textContent = tick;
    axisTimes.append(tickLabel);
  }
  axis.append(axisLabel, axisTimes);
  chart.append(axis);
  const tooltip = document.createElement('div');
  tooltip.className = 'stitch-band-tooltip';
  tooltip.setAttribute('role', 'tooltip');
  tooltip.hidden = true;
  for (const [stitch, stitchEvents] of [...byStitch.entries()].sort(([a], [b]) => a - b)) {
    stitchEvents.sort((a, b) => a.time_s - b.time_s || a.index - b.index);
    const stitchStart = stitchEvents[0].time_s;
    const stitchEnd = Math.max(stitchStart, stitchEvents[stitchEvents.length - 1].end_s);
    const stitchSpan = Math.max(0.01, stitchEnd - stitchStart);
    const row = document.createElement('div');
    row.className = 'stitch-band-row';
    const label = document.createElement('div');
    label.className = 'stitch-band-label';
    const number = document.createElement('strong');
    number.textContent = stitch ? `区間 ${stitch}` : '区間番号なし';
    const count = document.createElement('small');
    count.textContent = `${stitchEvents.length}件`;
    label.append(number, count);
    const band = document.createElement('div');
    band.className = 'stitch-band-lane';
    band.setAttribute('role', 'group');
    band.setAttribute('aria-label', `${number.textContent}のイベント帯`);
    for (const event of stitchEvents) {
      const segment = document.createElement('button');
      const start = Math.min(100, Math.max(0, (event.time_s - stitchStart) / stitchSpan * 100));
      const end = Math.min(100, Math.max(start, (event.end_s - stitchStart) / stitchSpan * 100));
      segment.className = 'stitch-band-segment';
      segment.type = 'button';
      segment.style.left = `${start}%`;
      segment.style.width = `${end - start}%`;
      segment.style.backgroundColor = eventColors[event.event] || '#8495aa';
      const eventShare = Math.max(0, event.end_s - event.time_s) / stitchSpan * 100;
      segment.dataset.tooltip = `${number.textContent} · ${eventNames[event.event] || `イベント ${event.event}`} · 動画 ${formatDuration(event.time_s)}〜${formatDuration(event.end_s)} · 区間内 ${eventShare.toFixed(1)}%`;
      segment.title = segment.dataset.tooltip;
      segment.setAttribute('aria-label', segment.dataset.tooltip);
      segment.setAttribute('aria-describedby', 'stitch-band-tooltip');
      segment.addEventListener('pointerenter', (pointer) => positionBandTooltip(chart, tooltip, segment, pointer.clientX, pointer.clientY));
      segment.addEventListener('pointermove', (pointer) => positionBandTooltip(chart, tooltip, segment, pointer.clientX, pointer.clientY));
      segment.addEventListener('pointerleave', () => { tooltip.hidden = true; });
      segment.addEventListener('focus', () => positionBandTooltip(chart, tooltip, segment));
      segment.addEventListener('blur', () => { tooltip.hidden = true; });
      segment.addEventListener('click', () => seekToResultTime(resultVideo, duration, event.time_s));
      band.append(segment);
    }
    row.append(label, band);
    chart.append(row);
  }
  const legend = document.createElement('div');
  legend.className = 'stitch-band-legend';
  const legendEvents = [...new Set(events.map((event) => event.event))];
  for (const code of legendEvents) {
    const item = document.createElement('span');
    item.className = 'stitch-band-legend-item';
    const swatch = document.createElement('span');
    swatch.className = 'time-breakdown-swatch';
    swatch.style.backgroundColor = eventColors[code] || '#8495aa';
    const name = document.createElement('span');
    name.textContent = eventNames[code] || `イベント ${code}`;
    item.append(swatch, name);
    legend.append(item);
  }
  if (!byStitch.size) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'イベント時刻は記録されていません。';
    list.append(empty);
  } else {
    tooltip.id = 'stitch-band-tooltip';
    chart.append(tooltip);
    list.append(chart, legend);
  }
  resultVideo.src = `/api/records/${encodeURIComponent(record.id)}/video`;
}

async function loadResult() {
  const id = new URLSearchParams(window.location.search).get('id');
  if (!id) {
    await loadResultPicker();
    return;
  }
  const response = await fetch(`/api/records/${encodeURIComponent(id)}`, { credentials: 'same-origin' });
  const record = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(record.error || '記録を読み込めませんでした。ログイン状態を確認してください。');
  renderSummary(record);
  loading.hidden = true;
  content.hidden = false;
}

async function loadResultPicker() {
  const response = await fetch('/api/records', { credentials: 'same-origin' });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || '保存済み記録を読み込めませんでした。ログイン状態を確認してください。');
  pickerList.replaceChildren();
  for (const record of result.records || []) {
    const link = document.createElement('a');
    link.className = 'result-picker-link';
    link.href = `/result.html?id=${encodeURIComponent(record.id)}`;
    const title = document.createElement('strong');
    title.textContent = record.title || record.source_name || '動画記録';
    const date = document.createElement('small');
    date.textContent = record.created_at ? new Date(record.created_at).toLocaleString() : '日時不明';
    link.append(title, date);
    pickerList.append(link);
  }
  if (!pickerList.childElementCount) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = '表示できる記録がありません。';
    pickerList.append(empty);
  }
  loading.hidden = true;
  picker.hidden = false;
}

loadResult().catch((error) => {
  loading.hidden = true;
  errorMessage.textContent = error.message;
  errorPanel.hidden = false;
});
