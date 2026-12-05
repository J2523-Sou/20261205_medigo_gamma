const loading = document.querySelector('#compare-loading');
const errorPanel = document.querySelector('#compare-error');
const errorMessage = document.querySelector('#compare-error-message');
const content = document.querySelector('#compare-content');
const recordsContainer = document.querySelector('#compare-records');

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

function summarize(record) {
  const duration = Math.max(0, Number(record.duration_s) || 0);
  const events = Array.isArray(record.events) ? record.events : [];
  const markers = [
    { event: 'STITCH_START', time_s: 0 },
    ...events.filter((entry) => entry && Number.isFinite(Number(entry.time_s)))
      .map((entry) => ({ event: String(entry.event), time_s: Number(entry.time_s) })),
    { event: 'STITCH_END', time_s: duration },
  ].sort((a, b) => a.time_s - b.time_s);
  const totals = new Map();
  for (let index = 0; index < markers.length - 1; index += 1) {
    const current = markers[index];
    const end = markers[index + 1];
    const elapsed = Math.max(0, Math.min(duration, end.time_s) - Math.max(0, current.time_s));
    if (elapsed > 0 && current.event !== 'STITCH_END') {
      totals.set(current.event, (totals.get(current.event) || 0) + elapsed);
    }
  }
  if (!totals.size && duration > 0) totals.set('STITCH_START', duration);
  return { duration, events, totals };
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

function makeRecordCard(record, index) {
  const { duration, events, totals } = summarize(record);
  const card = document.createElement('article');
  card.className = 'card compare-record-card';
  const eyebrow = document.createElement('p');
  eyebrow.className = 'eyebrow';
  eyebrow.textContent = index === 0 ? 'VIDEO A' : 'VIDEO B';
  const title = document.createElement('h2');
  title.className = 'compare-record-title';
  title.textContent = record.title || record.source_name || '縫合記録';
  const source = document.createElement('p');
  source.className = 'muted compare-source';
  source.textContent = `${record.source_name || '動画'} · ${record.created_at ? new Date(record.created_at).toLocaleString() : '日時不明'}`;
  const meta = document.createElement('div');
  meta.className = 'result-meta';
  appendMeta(meta, '縫合時間', formatDuration(duration));
  appendMeta(meta, '記録イベント', `${events.filter((event) => !String(event.event).startsWith('STITCH_')).length} 件`);
  const bar = document.createElement('div');
  bar.className = 'time-breakdown-bar';
  bar.setAttribute('role', 'img');
  bar.setAttribute('aria-label', `${record.title || record.source_name}のイベント時間割合`);
  const list = document.createElement('div');
  list.className = 'time-breakdown-list';
  const entries = [...totals.entries()].sort((a, b) => b[1] - a[1]);
  for (const [code, seconds] of entries) {
    const percent = duration ? (seconds / duration) * 100 : 0;
    const segment = document.createElement('span');
    segment.className = 'time-breakdown-segment';
    segment.style.width = `${percent}%`;
    segment.style.backgroundColor = eventColors[code] || '#8495aa';
    segment.title = `${eventNames[code] || `イベント ${code}`}: ${formatDuration(seconds)} (${percent.toFixed(1)}%)`;
    bar.append(segment);

    const row = document.createElement('div');
    row.className = 'time-breakdown-row';
    const swatch = document.createElement('span');
    swatch.className = 'time-breakdown-swatch';
    swatch.style.backgroundColor = eventColors[code] || '#8495aa';
    const name = document.createElement('span');
    name.className = 'time-breakdown-name';
    name.textContent = eventNames[code] || `イベント ${code}`;
    const value = document.createElement('strong');
    value.className = 'time-breakdown-value';
    value.textContent = formatDuration(seconds);
    const share = document.createElement('span');
    share.className = 'time-breakdown-share';
    share.textContent = `${percent.toFixed(1)}%`;
    row.append(swatch, name, value, share);
    list.append(row);
  }
  const video = document.createElement('video');
  video.className = 'result-video compare-video';
  video.controls = true;
  video.playsInline = true;
  video.preload = 'metadata';
  video.src = `/api/records/${encodeURIComponent(record.id)}/video`;
  card.append(eyebrow, title, source, meta, bar, list, video);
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
  recordsContainer.replaceChildren(...result.records.map(makeRecordCard));
  loading.hidden = true;
  content.hidden = false;
}

loadComparison().catch((error) => {
  loading.hidden = true;
  errorMessage.textContent = error.message;
  errorPanel.hidden = false;
});
