'use strict';
importScripts('lib.js');

/* 저장 키
 * claude:   { limits, fetchedAt, error, orgId }
 * events:   [[시각, 모델], ...]  ChatGPT 메시지 기록
 * settings: { token, gistId }
 * sync:     { lastAt, error, dirty }
 */
const get = keys => chrome.storage.local.get(keys);
const set = obj => chrome.storage.local.set(obj);

// 저장소 읽고-쓰기를 순서대로 처리 (메시지가 연달아 와도 기록이 사라지지 않게)
let queue = Promise.resolve();
const serial = fn => (queue = queue.then(fn, fn));

/* ---------- 주기 작업 ---------- */
function ensureAlarm() {
  chrome.alarms.get('tick', a => { if (!a) chrome.alarms.create('tick', { periodInMinutes: 5, delayInMinutes: 0.1 }); });
}
chrome.runtime.onInstalled.addListener(() => {
  ensureAlarm();
  chrome.runtime.openOptionsPage();
});
chrome.runtime.onStartup.addListener(ensureAlarm);
chrome.alarms.onAlarm.addListener(async a => {
  if (a.name !== 'tick') return;
  await refreshClaude();
  await pushIfDirty();
});

/* ---------- Claude ---------- */
async function refreshClaude() {
  try {
    const { claude = {} } = await get('claude');
    let ids = claude.orgId ? [claude.orgId] : [];
    if (!ids.length) {
      const r = await fetch('https://claude.ai/api/organizations', { credentials: 'include' });
      if (!r.ok) throw new Error(`claude.ai 응답 ${r.status}`);
      ids = (await r.json()).map(o => o && o.uuid).filter(Boolean);
    }
    for (const id of ids) {
      const r = await fetch(`https://claude.ai/api/organizations/${id}/usage`, { credentials: 'include' });
      if (!r.ok) continue;
      const limits = AIUT.parseClaudeUsage(await r.json());
      if (limits.length) return saveClaude(limits, id);
    }
    throw new Error('사용량 데이터를 찾지 못함');
  } catch (e) {
    await serial(async () => {
      const { claude = {} } = await get('claude');
      // 저장된 조직이 틀렸을 수 있으니 다음엔 다시 찾기
      await set({ claude: { ...claude, orgId: null, error: String(e.message || e), errorAt: Date.now() } });
    });
  }
}

function saveClaude(limits, orgId) {
  return serial(async () => {
    await set({ claude: { limits, orgId, fetchedAt: Date.now(), error: null } });
    await markDirty();
  });
}

/* ---------- ChatGPT: 메시지 전송 감지 ---------- */
const seenRequests = new Set();
chrome.webRequest.onBeforeRequest.addListener(details => {
  if (details.method !== 'POST' || !AIUT.isChatSendUrl(details.url)) return;
  if (seenRequests.has(details.requestId)) return;
  seenRequests.add(details.requestId);
  if (seenRequests.size > 200) seenRequests.clear();
  let model = 'unknown';
  const raw = details.requestBody && details.requestBody.raw;
  if (raw && raw.length) {
    const text = raw.map(p => (p.bytes ? new TextDecoder().decode(p.bytes) : '')).join('');
    model = AIUT.extractModel(text);
  }
  recordChat(Date.now(), model);
}, { urls: ['https://chatgpt.com/backend-api/*', 'https://chat.openai.com/backend-api/*'] }, ['requestBody']);

function recordChat(t, model) {
  return serial(async () => {
    const { events = [] } = await get('events');
    const cutoff = Date.now() - AIUT.KEEP_MS;
    const next = events.filter(e => e[0] >= cutoff);
    next.push([t, model]);
    await set({ events: next });
    await markDirty();
  }).then(schedulePush);
}

/* ---------- Gist 동기화 ---------- */
async function markDirty() {
  const { sync = {} } = await get('sync');
  await set({ sync: { ...sync, dirty: true } });
}

let pushTimer = null;
function schedulePush() {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(pushIfDirty, 5000);
}

async function pushIfDirty() {
  const { sync = {} } = await get('sync');
  if (sync.dirty) await push();
}

async function gh(path, opts = {}, token) {
  const r = await fetch('https://api.github.com' + path, {
    ...opts,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
    },
  });
  if (!r.ok) {
    const msg = r.status === 401 ? '토큰이 올바르지 않습니다'
      : r.status === 404 ? 'Gist를 찾을 수 없습니다 (토큰 권한 또는 Gist ID 확인)'
      : `GitHub 응답 ${r.status}`;
    const err = new Error(msg); err.status = r.status; throw err;
  }
  return r.json();
}

function push() {
  return serial(async () => {
    const { settings = {}, claude = {}, events = [], sync = {} } = await get(['settings', 'claude', 'events', 'sync']);
    if (!settings.token) return;
    const payload = {
      v: 1,
      updatedAt: Date.now(),
      claude: { limits: claude.limits || [], fetchedAt: claude.fetchedAt || null, error: claude.error || null },
      chatgpt: { events: events.filter(e => e[0] >= Date.now() - AIUT.KEEP_MS) },
    };
    const files = { [AIUT.GIST_FILE]: { content: JSON.stringify(payload) } };
    try {
      let gistId = settings.gistId;
      if (gistId) {
        await gh(`/gists/${gistId}`, { method: 'PATCH', body: JSON.stringify({ files }) }, settings.token);
      } else {
        const g = await gh('/gists', {
          method: 'POST',
          body: JSON.stringify({ description: 'AI 사용량 트래커 동기화 데이터', public: false, files }),
        }, settings.token);
        gistId = g.id;
        await set({ settings: { ...settings, gistId } });
      }
      await set({ sync: { lastAt: Date.now(), error: null, dirty: false } });
    } catch (e) {
      await set({ sync: { ...sync, error: String(e.message || e), errorAt: Date.now(), dirty: true } });
    }
  });
}

/* ---------- 팝업·설정·콘텐츠 스크립트와 통신 ---------- */
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    if (msg.type === 'claude-usage' && Array.isArray(msg.limits)) {
      await saveClaude(msg.limits, msg.orgId || null);
      schedulePush();
      reply({ ok: true });
    } else if (msg.type === 'refresh') {
      await refreshClaude();
      await push();
      reply({ ok: true });
    } else if (msg.type === 'push') {
      await markDirty();
      await push();
      const { sync, settings } = await get(['sync', 'settings']);
      reply({ ok: !sync.error, error: sync.error, gistId: settings && settings.gistId });
    } else {
      reply({ ok: false });
    }
  })();
  return true; // 비동기 응답
});

ensureAlarm();
