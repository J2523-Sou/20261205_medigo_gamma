const loading = document.querySelector('#result-loading');
const errorPanel = document.querySelector('#result-error');
const errorMessage = document.querySelector('#result-error-message');
const content = document.querySelector('#result-content');

const eventNames = {
  '1': '① 準備',
  '2': '② 運針',
  '3': '③ 引き抜き',
  '4': '④ 結紮',
  '5': '1針終了',
  R: '持ち直し',
  E: '刺し直し',
  STITCH_START: '最初のイベントまで',
  STITCH_END: '縫合終了',
};
const eventColors = {
  '1': '#4779d7', '2': '#21a18b', '3': '#e09a35', '4': '#9568cb',
  '5': '#df6d78', R: '#73869f', E: '#d17743', STITCH_START: '#dce4ef',
};

function formatDuration(seconds) {
  const safe = Math.max(0, Number(seconds) || 0);
  if (safe < 60) return `${safe.toFixed(1)} 秒`;
  const minutes = Math.floor(safe / 60);
  const remainder = Math.floor(safe % 60);
  return `${minutes} 分 ${String(remainder).padStart(2, '0')} 秒`;
}

function buildIntervals(record) {
  const duration = Math.max(0, Number(record.duration_s) || 0);
  const events = Array.isArray(record.events) ? record.events : [];
  const markers = events
    .filter((entry) => entry && !String(entry.event).startsWith('STITCH_') && Number.isFinite(Number(entry.time_s)))
    .map((entry, index) => ({ event: String(entry.event), stitch: Number(entry.stitch) || 0, time_s: Number(entry.time_s), index }))
    .sort((a, b) => a.time_s - b.time_s || a.index - b.index);
  const intervals = [];
  let cursor = 0;
  let active = { event: 'STITCH_START', stitch: 0 };
  for (const marker of markers) {
    const time = Math.max(cursor, Math.min(duration, marker.time_s));
    if (time > cursor) intervals.push({ ...active, start_s: cursor, end_s: time, duration_s: time - cursor });
    cursor = time;
    active = marker;
  }
  if (duration > cursor) intervals.push({ ...active, start_s: cursor, end_s: duration, duration_s: duration - cursor });
  if (!intervals.length && duration > 0) intervals.push({ event: 'STITCH_START', stitch: 0, start_s: 0, end_s: duration, duration_s: duration });
  return { duration, events: markers, intervals };
}

function renderSummary(record) {
  const { duration, events, intervals } = buildIntervals(record);
  document.querySelector('#result-total-time').textContent = formatDuration(duration);
  document.querySelector('#result-event-count').textContent = `${events.filter((event) => !String(event.event).startsWith('STITCH_')).length} 件`;
  document.querySelector('#result-record-name').textContent = `${record.title || '縫合記録'} · 元動画: ${record.source_name || '動画'} · ${record.created_at ? new Date(record.created_at).toLocaleString() : '日時不明'}`;

  const bar = document.querySelector('#time-breakdown-bar');
  const list = document.querySelector('#time-breakdown-list');
  bar.replaceChildren();
  list.replaceChildren();
  if (duration > 0) {
    for (const interval of intervals) {
      const { event: code, duration_s: seconds } = interval;
      const percent = (seconds / duration) * 100;
      const segment = document.createElement('span');
      segment.className = 'time-breakdown-segment';
      segment.style.width = `${percent}%`;
      segment.style.backgroundColor = eventColors[code] || '#8495aa';
      segment.title = `${eventNames[code] || `イベント ${code}`} · ${formatDuration(interval.start_s)}〜${formatDuration(interval.end_s)} · ${formatDuration(seconds)} (${percent.toFixed(1)}%)`;
      bar.append(segment);

      const row = document.createElement('div');
      row.className = 'time-breakdown-row';
      const swatch = document.createElement('span');
      swatch.className = 'time-breakdown-swatch';
      swatch.style.backgroundColor = eventColors[code] || '#8495aa';
      const name = document.createElement('span');
      name.className = 'time-breakdown-name';
      name.textContent = `${eventNames[code] || `イベント ${code}`}${interval.stitch ? ` · ${interval.stitch}針目` : ''}`;
      const range = document.createElement('small');
      range.className = 'time-breakdown-range';
      range.textContent = `${formatDuration(interval.start_s)} 〜 ${formatDuration(interval.end_s)}`;
      const time = document.createElement('strong');
      time.className = 'time-breakdown-value';
      time.textContent = formatDuration(seconds);
      const share = document.createElement('span');
      share.className = 'time-breakdown-share';
      share.textContent = `${percent.toFixed(1)}%`;
      const label = document.createElement('span');
      label.className = 'time-breakdown-name-group';
      label.append(name, range);
      row.append(swatch, label, time, share);
      list.append(row);
    }
  }
  document.querySelector('#result-video').src = `/api/records/${encodeURIComponent(record.id)}/video`;
}

async function loadResult() {
  const id = new URLSearchParams(window.location.search).get('id');
  if (!id) throw new Error('記録IDが指定されていません。');
  const response = await fetch(`/api/records/${encodeURIComponent(id)}`, { credentials: 'same-origin' });
  const record = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(record.error || '記録を読み込めませんでした。ログイン状態を確認してください。');
  renderSummary(record);
  loading.hidden = true;
  content.hidden = false;
}

loadResult().catch((error) => {
  loading.hidden = true;
  errorMessage.textContent = error.message;
  errorPanel.hidden = false;
});
