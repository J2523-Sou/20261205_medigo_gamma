const loading = document.querySelector('#compare-loading');
const errorPanel = document.querySelector('#compare-error');
const errorMessage = document.querySelector('#compare-error-message');
const content = document.querySelector('#compare-content');
const recordsContainer = document.querySelector('#compare-records');
const timelineContainer = document.querySelector('#compare-timeline');

const eventNames = {
  '1': '① 準備', '2': '② 運針', '3': '③ 引き抜き', '4': '④ 結紮',
  '5': '1針終了', R: '持ち直し', E: '刺し直し', STITCH_START: '最初のイベントまで',
};
const eventColors = {
  '1': '#4779d7', '2': '#21a18b', '3': '#e09a35', '4': '#9568cb',
  '5': '#df6d78', R: '#73869f', E: '#d17743', STITCH_START: '#dce4ef',
};

function formatDuration(seconds) {
  const safe = Math.max(0, Number(seconds) || 0);
  if (safe < 60) return `${safe.toFixed(1)} 秒`;
  return `${Math.floor(safe / 60)} 分 ${String(Math.floor(safe % 60)).padStart(2, '0')} 秒`;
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

function appendMeta(container, label, value) {
  const item = document.createElement('div');
  const caption = document.createElement('span');
  caption.className = 'result-meta-label';
  caption.textContent = label;
  const strong = document.createElement('strong');
  strong.textContent = value;
  item.append(caption, strong);
  container.append(item);
}

function makeIntervalBar(record, index, duration, intervals, names = eventNames) {
  const bar = document.createElement('div');
  bar.className = 'time-breakdown-bar interval-timeline-bar';
  bar.setAttribute('role', 'list');
  bar.setAttribute('aria-label', `${record.title || record.source_name}の時系列イベント間隔`);
  for (const interval of intervals) {
    const segment = document.createElement('span');
    const percent = duration ? (interval.duration_s / duration) * 100 : 0;
    segment.className = 'time-breakdown-segment interval-segment';
    segment.style.width = `${percent}%`;
    segment.style.backgroundColor = eventColors[interval.event] || '#8495aa';
    segment.setAttribute('role', 'listitem');
    segment.setAttribute('tabindex', '0');
    segment.title = `${names[interval.event] || `イベント ${interval.event}`} · ${formatDuration(interval.start_s)}〜${formatDuration(interval.end_s)} · ${formatDuration(interval.duration_s)} (${percent.toFixed(1)}%)`;
    segment.setAttribute('aria-label', segment.title);
    bar.append(segment);
  }
  return bar;
}

function makeIntervalList(intervals, duration, names = eventNames) {
  const list = document.createElement('div');
  list.className = 'time-breakdown-list';
  for (const interval of intervals) {
    const percent = duration ? (interval.duration_s / duration) * 100 : 0;
    const row = document.createElement('div');
    row.className = 'time-breakdown-row';
    const swatch = document.createElement('span');
    swatch.className = 'time-breakdown-swatch';
    swatch.style.backgroundColor = eventColors[interval.event] || '#8495aa';
    const name = document.createElement('span');
    name.className = 'time-breakdown-name';
    name.textContent = `${names[interval.event] || `イベント ${interval.event}`}${interval.stitch ? ` · 区間 ${interval.stitch}` : ''}`;
    const range = document.createElement('small');
    range.className = 'time-breakdown-range';
    range.textContent = `${formatDuration(interval.start_s)} 〜 ${formatDuration(interval.end_s)}`;
    const label = document.createElement('span');
    label.className = 'time-breakdown-name-group';
    label.append(name, range);
    const value = document.createElement('strong');
    value.className = 'time-breakdown-value';
    value.textContent = formatDuration(interval.duration_s);
    const share = document.createElement('span');
    share.className = 'time-breakdown-share';
    share.textContent = `${percent.toFixed(1)}%`;
    row.append(swatch, label, value, share);
    list.append(row);
  }
  return list;
}

function makeTimelineRow(record, index) {
  const { duration, intervals } = buildIntervals(record);
  const names = { ...eventNames, ...(record.event_name_definitions || {}) };
  if (record.boundary_definitions?.STITCH_START) names.STITCH_START = record.boundary_definitions.STITCH_START;
  const row = document.createElement('div');
  row.className = 'compare-timeline-row';
  const label = document.createElement('div');
  label.className = 'compare-timeline-label';
  const title = document.createElement('strong');
  title.textContent = `${index === 0 ? 'A' : 'B'} · ${record.title || record.source_name || '動画記録'}`;
  const time = document.createElement('span');
  time.textContent = formatDuration(duration);
  label.append(title, time);
  row.append(label, makeIntervalBar(record, index, duration, intervals, names));
  return row;
}

function makeRecordCard(record, index) {
  const { duration, events, intervals } = buildIntervals(record);
  const names = { ...eventNames, ...(record.event_name_definitions || {}) };
  if (record.boundary_definitions?.STITCH_START) names.STITCH_START = record.boundary_definitions.STITCH_START;
  const card = document.createElement('article');
  card.className = 'card compare-record-card';
  const eyebrow = document.createElement('p');
  eyebrow.className = 'eyebrow';
  eyebrow.textContent = index === 0 ? 'VIDEO A' : 'VIDEO B';
  const title = document.createElement('h2');
  title.className = 'compare-record-title';
  title.textContent = record.title || record.source_name || '動画記録';
  const source = document.createElement('p');
  source.className = 'muted compare-source';
  source.textContent = `${record.source_name || '動画'} · ${record.created_at ? new Date(record.created_at).toLocaleString() : '日時不明'}`;
  const meta = document.createElement('div');
  meta.className = 'result-meta';
  appendMeta(meta, '記録時間', formatDuration(duration));
  appendMeta(meta, '記録イベント', `${events.length} 件`);
  const video = document.createElement('video');
  video.className = 'result-video compare-video';
  video.controls = true;
  video.playsInline = true;
  video.preload = 'metadata';
  video.src = `/api/records/${encodeURIComponent(record.id)}/video`;
  card.append(eyebrow, title, source, meta, makeIntervalList(intervals, duration, names), video);
  return card;
}

async function loadComparison() {
  const params = new URLSearchParams(window.location.search);
  const left = params.get('left');
  const right = params.get('right');
  if (!left || !right || left === right) throw new Error('比較する2つの動画を選び直してください。');
  const query = new URLSearchParams({ left, right });
  const response = await fetch(`/api/records/compare?${query}`, { credentials: 'same-origin', cache: 'no-store' });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${result.error || '比較データを取得できませんでした。'} (HTTP ${response.status})`);
  if (!Array.isArray(result.records) || result.records.length !== 2) throw new Error('比較データの形式が正しくありません。');
  timelineContainer.replaceChildren(...result.records.map(makeTimelineRow));
  recordsContainer.replaceChildren(...result.records.map(makeRecordCard));
  loading.hidden = true;
  content.hidden = false;
}

loadComparison().catch((error) => {
  loading.hidden = true;
  errorMessage.textContent = error.message;
  errorPanel.hidden = false;
});
