'use strict';

/* ---------- 데이터 ---------- */
const STORE_KEY = 'ai-usage-tracker.v1';
const HOUR = 3600e3, DAY = 24 * HOUR, WEEK = 7 * DAY;
const SVC_LABEL = { claude: 'Claude', chatgpt: 'ChatGPT', other: '기타' };
const DAY_LABEL = ['일', '월', '화', '수', '목', '금', '토'];
const LOG_KEEP = 60 * DAY;

const uid = () => Math.random().toString(36).slice(2, 10);

function defaultState() {
  return {
    version: 2,
    trackers: [
      { id: uid(), service: 'claude', name: '현재 세션', mode: 'percent', window: 'rolling', hours: 5, percent: 0, resetAt: null, autoKey: 'five_hour' },
      { id: uid(), service: 'claude', name: '주간 한도 (모든 모델)', mode: 'percent', window: 'weekly', day: 1, hour: 9, percent: 0, resetAt: null, autoKey: 'seven_day' },
      { id: uid(), service: 'chatgpt', name: '메시지', mode: 'count', limit: 80, window: 'rolling', hours: 3, events: [], autoModels: '*' },
      { id: uid(), service: 'chatgpt', name: 'Thinking 모델 (주간)', mode: 'count', limit: 200, window: 'weekly', day: 1, hour: 9, events: [], autoModels: 'thinking' },
    ],
    log: [],
  };
}

let state = load();

function load() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const s = JSON.parse(raw);
      if (s && Array.isArray(s.trackers)) return normalize(s);
    }
  } catch (e) { console.warn(e); }
  return defaultState();
}

function normalize(s) {
  s.log = Array.isArray(s.log) ? s.log : [];
  s.trackers.forEach(t => {
    t.id ||= uid();
    if (t.mode === 'count') t.events = Array.isArray(t.events) ? t.events : [];
    if (t.mode === 'percent') t.percent = Number(t.percent) || 0;
    // v1 → v2: 기본 항목에 자동 연동 연결
    if (!(s.version >= 2)) {
      if (t.service === 'claude' && t.mode === 'percent') t.autoKey ??= t.window === 'weekly' ? 'seven_day' : 'five_hour';
      if (t.service === 'chatgpt' && t.mode === 'count') t.autoModels ??= /thinking/i.test(t.name) ? 'thinking' : '*';
    }
  });
  s.version = 2;
  return s;
}

function save() {
  const cutoff = Date.now() - LOG_KEEP;
  state.log = state.log.filter(l => l.t >= cutoff);
  state.trackers.forEach(t => { if (t.events) t.events = t.events.filter(e => e >= cutoff); });
  localStorage.setItem(STORE_KEY, JSON.stringify(state));
}

/* ---------- 자동 연동 (확장 프로그램 → GitHub Gist → 여기) ---------- */
const SYNC_KEY = 'ai-usage-tracker.sync'; // 토큰은 내보내기에 포함되지 않게 따로 저장
let sync = loadSync();
function loadSync() {
  try { return JSON.parse(localStorage.getItem(SYNC_KEY)) || {}; } catch { return {}; }
}
function saveSync() { localStorage.setItem(SYNC_KEY, JSON.stringify(sync)); }

const CLAUDE_KEYS = {
  five_hour: '현재 세션 (5시간)',
  seven_day: '주간 (모든 모델)',
  seven_day_opus: '주간 (Opus)',
  seven_day_sonnet: '주간 (Sonnet)',
  seven_day_oauth_apps: '주간 (Claude Code 등)',
};

function parseConnectCode(code) {
  const m = String(code).trim().match(/AIUT1\.([A-Za-z0-9_-]+)/);
  if (!m) return null;
  try {
    const b64 = m[1].replace(/-/g, '+').replace(/_/g, '/');
    const j = JSON.parse(decodeURIComponent(escape(atob(b64))));
    return j.t && j.g ? { token: j.t, gistId: j.g } : null;
  } catch { return null; }
}

let pulling = false;
async function pullRemote({ quiet = true } = {}) {
  if (!sync.token || !sync.gistId || pulling) return;
  pulling = true;
  try {
    const r = await fetch(`https://api.github.com/gists/${sync.gistId}`, {
      cache: 'no-store',
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${sync.token}` },
    });
    if (!r.ok) throw new Error(r.status === 401 ? '토큰이 올바르지 않거나 만료됨' : r.status === 404 ? 'Gist를 찾을 수 없음' : `GitHub 응답 ${r.status}`);
    const g = await r.json();
    const f = g.files && g.files['ai-usage.json'];
    if (!f) throw new Error('동기화 파일이 아직 없음');
    const text = f.truncated ? await fetch(f.raw_url, { cache: 'no-store' }).then(x => x.text()) : f.content;
    sync.data = JSON.parse(text);
    addGptLimitTrackers();
    sync.pulledAt = Date.now();
    sync.error = null;
    if (!quiet) toast('동기화했어요');
  } catch (e) {
    sync.error = String(e.message || e);
    if (!quiet) toast('동기화 실패: ' + sync.error);
  } finally {
    pulling = false;
    saveSync();
    render();
  }
}

const GPT_KEYS = { primary: '5시간 단위 한도', secondary: '주간 사용 한도' };
function limitFor(t) {
  const src = t.service === 'chatgpt' ? sync.data?.chatgpt : sync.data?.claude;
  const l = src?.limits?.find(x => x.key === t.autoKey);
  return l ? { ...l, at: src.fetchedAt } : null;
}
// ChatGPT 사용 한도(%)가 처음 들어오면 항목을 자동으로 추가
function addGptLimitTrackers() {
  const limits = sync.data?.chatgpt?.limits;
  if (!limits?.length || state.gptLimitsAdded) return;
  state.gptLimitsAdded = true;
  const at = Math.max(0, state.trackers.findLastIndex(t => t.service === 'claude') + 1);
  const add = limits.filter(l => !state.trackers.some(t => t.service === 'chatgpt' && t.autoKey === l.key)).map(l => ({
    id: uid(), service: 'chatgpt', name: l.name, mode: 'percent', percent: 0, resetAt: null, autoKey: l.key,
    window: l.key === 'secondary' ? 'weekly' : 'rolling', hours: 5, day: 1, hour: 9,
  }));
  state.trackers.splice(at, 0, ...add);
  save();
}
function modelMatch(patterns, model) {
  return String(patterns).split(',').map(p => p.trim().toLowerCase()).filter(Boolean)
    .some(p => p === '*' || String(model).toLowerCase().includes(p));
}
// 횟수형 항목의 기록 = 직접 누른 기록 + 자동 감지된 기록
function allEvents(t) {
  const auto = t.autoModels && sync.data?.chatgpt?.events
    ? sync.data.chatgpt.events.filter(e => modelMatch(t.autoModels, e[1])).map(e => e[0])
    : [];
  return auto.length ? t.events.concat(auto) : t.events;
}
function seenModels() {
  const c = {};
  for (const e of sync.data?.chatgpt?.events || []) c[e[1]] = (c[e[1]] || 0) + 1;
  return Object.entries(c).sort((a, b) => b[1] - a[1]).map(x => x[0]);
}
const ago = t => {
  if (!t) return '없음';
  const m = Math.round((Date.now() - t) / 60e3);
  return m < 1 ? '방금' : m < 60 ? `${m}분 전` : m < 1440 ? `${Math.floor(m / 60)}시간 전` : `${Math.floor(m / 1440)}일 전`;
};

/* ---------- 리셋 계산 ---------- */
// 가장 최근에 지난 주간 리셋 시각
function lastWeeklyReset(t, now = Date.now()) {
  const d = new Date(now);
  d.setHours(t.hour ?? 0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() - (t.day ?? 0) + 7) % 7));
  if (d.getTime() > now) d.setDate(d.getDate() - 7);
  return d.getTime();
}

// 만료된 퍼센트 값 정리. 바뀌었으면 true
function rollover(t, now = Date.now()) {
  if (t.mode !== 'percent' || !t.resetAt || t.resetAt > now) return false;
  t.percent = 0;
  if (t.window === 'weekly') {
    while (t.resetAt <= now) t.resetAt += WEEK;
  } else {
    t.resetAt = null;
  }
  return true;
}

// { used, limit, pct, resetAt, note }
function status(t, now = Date.now()) {
  if (t.mode === 'percent' && t.autoKey) {
    const l = limitFor(t);
    if (l) {
      const expired = l.resetsAt && l.resetsAt <= now;
      return { pct: expired ? 0 : l.utilization, resetAt: expired ? null : l.resetsAt, auto: true, at: l.at };
    }
  }
  if (t.mode === 'percent') {
    let resetAt = t.resetAt;
    if (!resetAt && t.window === 'weekly') resetAt = lastWeeklyReset(t, now) + WEEK;
    return { pct: t.percent, resetAt };
  }
  let ev = allEvents(t), resetAt = null;
  if (t.window === 'rolling') {
    const from = now - t.hours * HOUR;
    ev = ev.filter(e => e > from);
    if (ev.length) resetAt = Math.min(...ev) + t.hours * HOUR; // 가장 오래된 기록이 빠지는 시각
  } else if (t.window === 'weekly') {
    const from = lastWeeklyReset(t, now);
    ev = ev.filter(e => e >= from);
    resetAt = from + WEEK;
  } else {
    const from = t.manualResetAt || 0;
    ev = ev.filter(e => e >= from);
  }
  const used = ev.length;
  const auto = !!(t.autoModels && sync.data?.chatgpt);
  const at = auto ? (sync.data.chatgpt.fetchedAt || sync.data.updatedAt) : null;
  return { used, limit: t.limit, pct: t.limit ? (used / t.limit) * 100 : 0, resetAt, auto, at };
}

/* ---------- 포맷 ---------- */
function fmtLeft(ms) {
  if (ms <= 0) return '곧';
  const m = Math.ceil(ms / 60e3);
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  if (d) return `${d}일 ${h}시간`;
  if (h) return `${h}시간 ${mm}분`;
  return `${mm}분`;
}
function fmtClock(ts) {
  const d = new Date(ts), now = new Date();
  const time = d.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return time;
  const tmr = new Date(now); tmr.setDate(now.getDate() + 1);
  if (d.toDateString() === tmr.toDateString()) return `내일 ${time}`;
  return `${d.getMonth() + 1}/${d.getDate()}(${DAY_LABEL[d.getDay()]}) ${time}`;
}
function windowDesc(t) {
  if (t.window === 'rolling') return t.mode === 'percent' ? `${t.hours}시간 세션` : `최근 ${t.hours}시간`;
  if (t.window === 'weekly') return `매주 ${DAY_LABEL[t.day]} ${t.hour}시 리셋`;
  return '수동 리셋';
}
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const level = pct => (pct >= 90 ? 'bad' : pct >= 70 ? 'warn' : '');

/* ---------- 렌더 ---------- */
const $ = s => document.querySelector(s);

function render() {
  const now = Date.now();
  let changed = false;
  state.trackers.forEach(t => { if (rollover(t, now)) changed = true; });
  if (changed) save();
  $('#setup-banner').hidden = !!sync.token;
  renderCards(now);
  if (!$('#tab-history').hidden) renderHistory(now);
  if (!$('#tab-settings').hidden) { renderTrackerList(); renderSync(); }
}

// 간단히 보기: 서비스별로 이름 · 막대 · % 만
function renderMini(now) {
  const groups = {};
  for (const t of state.trackers) (groups[t.service] ||= []).push(t);
  return Object.entries(groups).map(([svc, list]) => {
    const sts = list.map(t => status(t, now));
    const ats = sts.filter(s => s.auto && s.at).map(s => s.at);
    const rows = list.map((t, i) => {
      const s = sts[i];
      const pct = Math.max(0, Math.min(100, s.pct));
      const value = t.mode === 'percent' ? `${Math.round(s.pct)}%` : `${s.used}<small>/${s.limit}</small>`;
      const reset = s.resetAt ? `${fmtLeft(s.resetAt - now)} 후 리셋` : '';
      const btn = s.auto ? ''
        : t.mode === 'percent' ? `<button class="mini-btn" data-action="update-pct" data-id="${t.id}" aria-label="값 입력">✎</button>`
        : `<button class="mini-btn" data-action="plus" data-id="${t.id}" aria-label="1회 더하기">＋</button>`;
      return `<div class="mini-row">
        <div class="mini-top"><span class="mini-name">${esc(t.name)}</span><span class="mini-reset">${reset}</span><b class="mini-val ${level(pct)}">${value}</b>${btn}</div>
        <div class="mini-bar ${level(pct)}"><span style="width:${pct}%"></span></div>
      </div>`;
    }).join('');
    return `<section class="mini-group" data-svc="${svc}">
      <header><span class="svc">${SVC_LABEL[svc] || '기타'}</span>${ats.length ? `<span class="mini-at">${ago(Math.min(...ats))} 갱신</span>` : ''}</header>
      ${rows}
    </section>`;
  }).join('');
}

function renderCards(now) {
  const el = $('#cards');
  const mini = state.view !== 'cards';
  document.body.classList.toggle('mini-mode', mini);
  $('#view-toggle').textContent = mini ? '자세히' : '간단히';
  el.className = mini ? 'mini' : 'cards';
  if (!state.trackers.length) { el.innerHTML = '<p class="empty">추적할 항목을 추가하세요.</p>'; return; }
  if (mini) { el.innerHTML = renderMini(now); return; }
  el.innerHTML = state.trackers.map(t => {
    const s = status(t, now);
    const pct = Math.max(0, Math.min(100, s.pct));
    const big = t.mode === 'percent'
      ? `${Math.round(s.pct)}<small>%</small>`
      : `${s.used}<small> / ${s.limit}회</small>`;
    let reset;
    if (s.resetAt) reset = `리셋까지 <strong>${fmtLeft(s.resetAt - now)}</strong> · ${fmtClock(s.resetAt)}`;
    else if (t.mode === 'percent' && t.window === 'rolling') reset = '다음 메시지부터 새 세션';
    else if (t.window === 'rolling') reset = '사용 기록 없음';
    else reset = '수동 리셋';
    const remain = t.mode === 'count'
      ? `남은 횟수 <strong>${Math.max(0, s.limit - s.used)}</strong>`
      : `남은 양 <strong>${Math.max(0, 100 - Math.round(s.pct))}%</strong>`;
    const autoNote = s.auto
      ? `<div class="auto-note${now - s.at > 30 * 60e3 ? ' stale' : ''}">⚡ 자동 · ${ago(s.at)} 갱신${t.mode === 'count' ? (sync.data?.chatgpt?.source === 'history' ? ' · 계정 전체 대화 기록 기준' : ' · 휴대폰 앱에서 보낸 건 ＋1') : ''}</div>`
      : '';
    const actions = t.mode === 'percent'
      ? (s.auto
        ? `<button data-action="pull" data-id="${t.id}">지금 동기화</button>`
        : `<button class="primary" data-action="update-pct" data-id="${t.id}">값 업데이트</button>`)
      : `<button data-action="minus" data-id="${t.id}" aria-label="1회 빼기">−1</button>
         <button class="primary plus" data-action="plus" data-id="${t.id}">＋1</button>
         ${t.window === 'none' ? `<button data-action="manual-reset" data-id="${t.id}">리셋</button>` : ''}`;
    return `
      <article class="card" data-svc="${t.service}">
        <div class="card-head">
          <span class="svc">${SVC_LABEL[t.service] || '기타'}</span>
          <span class="card-name">${esc(t.name)}</span>
          <button class="icon-btn" data-action="edit" data-id="${t.id}" aria-label="편집">⋯</button>
        </div>
        <div class="big">${big}</div>
        <div class="bar ${level(pct)}"><span style="width:${pct}%"></span></div>
        <div class="meta"><span>${reset}</span><span>${remain}</span></div>
        ${autoNote}
        <div class="card-actions">${actions}</div>
      </article>`;
  }).join('');
}

function renderHistory(now) {
  // 7일 막대그래프: 횟수형 항목 (자동 감지 포함, ChatGPT는 서비스 전체를 한 번만 셈)
  const days = [];
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  for (let i = 6; i >= 0; i--) {
    const start = today.getTime() - i * DAY;
    const counts = { claude: 0, chatgpt: 0, other: 0 };
    state.trackers.forEach(t => {
      if (t.mode !== 'count') return;
      counts[t.service] += t.events.filter(e => e >= start && e < start + DAY).length;
    });
    for (const e of sync.data?.chatgpt?.events || []) if (e[0] >= start && e[0] < start + DAY) counts.chatgpt++;
    days.push({ start, counts, total: counts.claude + counts.chatgpt + counts.other });
  }
  const max = Math.max(1, ...days.map(d => d.total));
  $('#week-chart').innerHTML = days.map(d => {
    const dt = new Date(d.start);
    const h = (d.total / max) * 100;
    const segs = ['claude', 'chatgpt', 'other'].filter(k => d.counts[k])
      .map(k => `<span class="${k}" style="height:${(d.counts[k] / d.total) * 100}%"></span>`).join('');
    return `<div class="day">
      <b>${d.total || ''}</b>
      <div class="stack" style="height:${h}%">${segs}</div>
      <small>${DAY_LABEL[dt.getDay()]}</small>
    </div>`;
  }).join('');
  let legend = $('#week-legend');
  if (!legend) {
    legend = document.createElement('div'); legend.id = 'week-legend'; legend.className = 'legend';
    $('#week-chart').after(legend);
  }
  legend.innerHTML = `<span><i style="background:var(--claude)"></i>Claude</span><span><i style="background:var(--chatgpt)"></i>ChatGPT</span><span>메시지 횟수</span>`;

  // 로그
  const items = [...state.log].sort((a, b) => b.t - a.t).slice(0, 200);
  if (!items.length) { $('#log').innerHTML = '<p class="empty">아직 기록이 없습니다.</p>'; return; }
  let html = '', lastDay = '';
  for (const l of items) {
    const d = new Date(l.t);
    const dayKey = d.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'short' });
    if (dayKey !== lastDay) { html += `<div class="log-day">${dayKey}</div>`; lastDay = dayKey; }
    const t = state.trackers.find(x => x.id === l.tid);
    const svc = t?.service || l.svc || 'other';
    const name = t?.name || l.name || '삭제된 항목';
    const what = l.kind === 'percent' ? `${l.value}%로 업데이트`
      : l.kind === 'reset' ? '리셋'
      : l.value > 0 ? '+1' : '−1';
    html += `<div class="log-item"><time>${d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false })}</time>
      <span><span class="who ${svc}">${SVC_LABEL[svc]}</span> ${esc(name)}</span><span style="margin-left:auto">${what}</span></div>`;
  }
  $('#log').innerHTML = html;
}

function renderTrackerList() {
  $('#tracker-list').innerHTML = state.trackers.map((t, i) => `
    <div class="tracker-row" data-svc="${t.service}">
      <span class="dot"></span>
      <div class="desc">
        <div>${SVC_LABEL[t.service]} · ${esc(t.name)}</div>
        <div>${t.mode === 'percent' ? '퍼센트' : `횟수 ${t.limit}회`} · ${windowDesc(t)}</div>
      </div>
      <button data-action="move-up" data-id="${t.id}" aria-label="위로" ${i === 0 ? 'disabled' : ''}>↑</button>
      <button data-action="edit" data-id="${t.id}">편집</button>
    </div>`).join('') || '<p class="empty">항목이 없습니다.</p>';
}

function renderSync() {
  const el = $('#sync-status');
  if (!sync.token) {
    el.innerHTML = '연결 안 됨';
    $('#sync-connected').hidden = true; $('#sync-form').hidden = false;
    return;
  }
  $('#sync-connected').hidden = false; $('#sync-form').hidden = true;
  const d = sync.data;
  el.innerHTML = sync.error
    ? `<span class="bad-text">오류: ${esc(sync.error)}</span>`
    : `<span class="ok-text">연결됨</span> · PC 확장 프로그램 마지막 업로드 ${ago(d?.updatedAt)} · Claude ${ago(d?.claude?.fetchedAt)} 갱신`;
  const models = seenModels();
  $('#seen-models').textContent = models.length ? `최근 감지된 ChatGPT 모델: ${models.join(', ')}` : '';
}

/* ---------- 동작 ---------- */
const find = id => state.trackers.find(t => t.id === id);
function addLog(t, kind, value) {
  state.log.push({ t: Date.now(), tid: t.id, svc: t.service, name: t.name, kind, value });
}
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg; el.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => el.classList.remove('show'), 1800);
}

const actions = {
  plus(id) {
    const t = find(id); t.events.push(Date.now()); addLog(t, 'count', 1); save(); render();
    const s = status(t);
    if (s.used === s.limit) toast(`${t.name}: 한도에 도달했어요`);
    else if (s.used / s.limit >= 0.9) toast(`${t.name}: ${s.limit - s.used}회 남음`);
  },
  minus(id) {
    const t = find(id);
    const s = status(t);
    if (!s.used) return;
    t.events.sort((a, b) => a - b).pop(); addLog(t, 'count', -1); save(); render();
  },
  'manual-reset'(id) {
    const t = find(id);
    if (!confirm(`'${t.name}' 횟수를 0으로 리셋할까요?`)) return;
    t.manualResetAt = Date.now(); addLog(t, 'reset', 0); save(); render();
  },
  'update-pct'(id) { openPercent(find(id)); },
  pull() { pullRemote({ quiet: false }); },
  'toggle-view'() { state.view = state.view === 'cards' ? 'mini' : 'cards'; save(); render(); },
  connect() {
    const c = parseConnectCode($('#connect-code').value);
    if (!c) { alert('연결 코드가 올바르지 않아요. PC 확장 프로그램 설정에서 복사한 코드를 붙여넣으세요.'); return; }
    sync = { token: c.token, gistId: c.gistId }; saveSync();
    $('#connect-code').value = '';
    pullRemote({ quiet: false });
  },
  disconnect() {
    if (!confirm('이 기기에서 자동 연동을 끌까요? (PC 확장 프로그램은 그대로 동작해요)')) return;
    sync = {}; saveSync(); render(); toast('연결을 해제했어요');
  },
  edit(id) { openTracker(find(id)); },
  'add-tracker'() { openTracker(null); },
  'move-up'(id) {
    const i = state.trackers.findIndex(t => t.id === id);
    if (i > 0) { [state.trackers[i - 1], state.trackers[i]] = [state.trackers[i], state.trackers[i - 1]]; save(); render(); }
  },
  'export-file'() {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `ai-usage-${new Date().toISOString().slice(0, 10)}.json`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  },
  'import-file'() { $('#import-input').click(); },
  async 'copy-code'() {
    const code = JSON.stringify(state);
    try { await navigator.clipboard.writeText(code); toast('복사했어요. 다른 기기에서 붙여넣기 하세요'); }
    catch { prompt('아래 텍스트를 복사하세요', code); }
  },
  async 'paste-code'() {
    let text = '';
    try { text = await navigator.clipboard.readText(); } catch { /* 권한 없음 */ }
    if (!text || !text.trim().startsWith('{')) text = prompt('복사한 텍스트를 붙여넣으세요') || '';
    if (text) importJson(text);
  },
  'clear-log'() {
    if (!confirm('활동 기록과 횟수 기록을 모두 지울까요? (항목 설정은 유지)')) return;
    state.log = []; state.trackers.forEach(t => { if (t.events) t.events = []; }); save(); render(); toast('기록을 지웠어요');
  },
  'reset-all'() {
    if (!confirm('모든 항목과 기록을 지우고 처음 상태로 되돌릴까요?')) return;
    state = defaultState(); save(); render(); toast('초기화했어요');
  },
};

function importJson(text) {
  try {
    const s = JSON.parse(text);
    if (!s || !Array.isArray(s.trackers)) throw new Error('형식 오류');
    if (!confirm('현재 데이터를 가져온 데이터로 바꿀까요?')) return;
    state = normalize(s); save(); render(); toast('가져왔어요');
  } catch (e) { alert('가져오기 실패: 올바른 백업 데이터가 아닙니다.'); }
}

document.addEventListener('click', e => {
  const btn = e.target.closest('[data-action]');
  if (btn && actions[btn.dataset.action]) actions[btn.dataset.action](btn.dataset.id);
  const tab = e.target.closest('[data-tab]');
  if (tab) showTab(tab.dataset.tab);
});
$('#import-input').addEventListener('change', async e => {
  const f = e.target.files[0]; if (f) importJson(await f.text()); e.target.value = '';
});

function showTab(name) {
  document.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
  document.querySelectorAll('.tab').forEach(s => { s.hidden = s.id !== `tab-${name}`; });
  render();
}

/* ---------- 퍼센트 다이얼로그 ---------- */
function openPercent(t) {
  const dlg = $('#dlg-percent');
  const now = Date.now();
  const s = status(t, now);
  $('#pct-title').textContent = `${SVC_LABEL[t.service]} · ${t.name}`;
  $('#pct-range').value = $('#pct-num').value = Math.round(t.percent);
  let left = s.resetAt ? Math.max(0, s.resetAt - now) : (t.window === 'rolling' ? t.hours * HOUR : 0);
  const m = Math.round(left / 60e3);
  $('#pct-d').value = Math.floor(m / 1440);
  $('#pct-h').value = Math.floor((m % 1440) / 60);
  $('#pct-m').value = m % 60;
  const preview = () => {
    const ms = readLeft();
    $('#pct-reset-preview').textContent = ms > 0 ? `리셋 예정: ${fmtClock(Date.now() + ms)}` : '리셋 시각 없음';
  };
  ['#pct-d', '#pct-h', '#pct-m'].forEach(s => { $(s).oninput = preview; });
  $('#pct-range').oninput = () => { $('#pct-num').value = $('#pct-range').value; };
  $('#pct-num').oninput = () => { $('#pct-range').value = $('#pct-num').value; };
  preview();
  dlg.onclose = () => {
    if (dlg.returnValue !== 'ok') return;
    const pct = Math.max(0, Math.min(100, Number($('#pct-num').value) || 0));
    const ms = readLeft();
    t.percent = pct;
    t.resetAt = ms > 0 ? Date.now() + ms : null;
    addLog(t, 'percent', pct); save(); render(); toast('저장했어요');
  };
  dlg.returnValue = '';
  dlg.showModal();
}
function readLeft() {
  const n = s => Math.max(0, Number($(s).value) || 0);
  return n('#pct-d') * DAY + n('#pct-h') * HOUR + n('#pct-m') * 60e3;
}

/* ---------- 항목 편집 다이얼로그 ---------- */
function openTracker(t) {
  const dlg = $('#dlg-tracker'), f = $('#tracker-form');
  const isNew = !t;
  const v = t || { service: 'claude', name: '', mode: 'percent', limit: 50, window: 'rolling', hours: 5, day: 1, hour: 9 };
  $('#trk-title').textContent = isNew ? '항목 추가' : '항목 편집';
  f.service.value = v.service; f.name.value = v.name; f.mode.value = v.mode;
  f.limit.value = v.limit ?? 50; f.window.value = v.window;
  f.hours.value = v.hours ?? 5; f.day.value = v.day ?? 1; f.hour.value = v.hour ?? 9;
  const fillKeys = () => {
    const gpt = f.service.value === 'chatgpt';
    const keys = { ...(gpt ? GPT_KEYS : CLAUDE_KEYS) };
    for (const l of (gpt ? sync.data?.chatgpt?.limits : sync.data?.claude?.limits) || []) keys[l.key] ||= l.name || l.key;
    const cur = f.autoKey.value;
    f.autoKey.innerHTML = '<option value="">사용 안 함 (직접 입력)</option>' +
      Object.entries(keys).map(([k, n]) => `<option value="${esc(k)}">${esc(n)}</option>`).join('');
    f.autoKey.value = keys[cur] ? cur : '';
  };
  f.autoKey.innerHTML = `<option value="${esc(v.autoKey || '')}"></option>`; f.autoKey.value = v.autoKey || '';
  fillKeys();
  f.service.onchange = fillKeys;
  f.autoModels.value = v.autoModels || '';
  const models = seenModels();
  $('#trk-models-hint').textContent = models.length ? `감지된 모델: ${models.join(', ')}` : '예: * (전체), thinking, gpt-5';
  $('#trk-delete').hidden = isNew;
  const syncForm = () => {
    dlg.className = `mode-${f.mode.value} win-${f.window.value}`;
    f.limit.required = f.mode.value === 'count';
    f.hours.required = f.window.value === 'rolling';
    f.hour.required = f.window.value === 'weekly';
  };
  f.mode.onchange = f.window.onchange = syncForm; syncForm();
  dlg.onclose = () => {
    if (dlg.returnValue === 'delete') {
      if (confirm(`'${v.name}' 항목을 삭제할까요?`)) {
        state.trackers = state.trackers.filter(x => x.id !== t.id); save(); render();
      }
      return;
    }
    if (dlg.returnValue !== 'ok') return;
    const next = {
      ...(t || { id: uid() }),
      service: f.service.value, name: f.name.value.trim() || '이름 없음', mode: f.mode.value,
      window: f.window.value,
      hours: Math.max(1, Number(f.hours.value) || 1),
      day: Number(f.day.value), hour: Math.min(23, Math.max(0, Number(f.hour.value) || 0)),
    };
    if (next.mode === 'count') {
      next.limit = Math.max(1, Number(f.limit.value) || 1); next.events ||= [];
      next.autoModels = f.autoModels.value.trim() || undefined; delete next.autoKey;
    } else {
      next.percent ??= 0; next.resetAt ??= null;
      next.autoKey = f.autoKey.value || undefined; delete next.autoModels;
    }
    // 리셋 규칙이 바뀌면 이전에 입력한 퍼센트 리셋 시각은 무효
    if (t && (t.window !== next.window || t.day !== next.day || t.hour !== next.hour)) next.resetAt = null;
    if (isNew) state.trackers.push(next);
    else state.trackers[state.trackers.findIndex(x => x.id === t.id)] = next;
    save(); render();
  };
  dlg.returnValue = '';
  dlg.showModal();
}

/* ---------- 시작 ---------- */
// QR로 열린 경우: #connect=AIUT1.xxx
function connectFromHash() {
  const m = location.hash.match(/connect=(AIUT1\.[A-Za-z0-9_-]+)/);
  if (!m) return false;
  history.replaceState(null, '', location.pathname + location.search);
  const c = parseConnectCode(m[1]);
  if (c) { sync = { token: c.token, gistId: c.gistId }; saveSync(); setTimeout(() => toast('PC와 연결했어요'), 300); }
  return !!c;
}
connectFromHash();
window.addEventListener('hashchange', () => { if (connectFromHash()) pullRemote(); });

render();
pullRemote();
setInterval(render, 30e3);
setInterval(() => { if (!document.hidden) pullRemote(); }, 60e3);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { render(); pullRemote(); } });
window.addEventListener('storage', e => {
  if (e.key === STORE_KEY) { state = load(); render(); }
  if (e.key === SYNC_KEY) { sync = loadSync(); render(); }
});

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
