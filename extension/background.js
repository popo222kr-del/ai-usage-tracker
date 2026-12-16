'use strict';
importScripts('lib.js');

/* 저장 키
 * claude:   { limits, fetchedAt, error, orgId }
 * chatgpt:  { convs: {대화ID: {u, m:[[시각, 모델]]}}, fetchedAt, error, pending }  계정 전체 대화 기록 기준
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
chrome.runtime.onInstalled.addListener(details => {
  ensureAlarm();
  if (details.reason === 'install') chrome.runtime.openOptionsPage();
  reinjectTabs();
});

// 설치·업데이트 직후에는 이미 열려 있던 탭에 콘텐츠 스크립트가 없어서 다시 넣어 줌
async function reinjectTabs() {
  const targets = [
    { url: 'https://claude.ai/*', files: ['lib.js', 'content-claude.js'] },
    { url: 'https://claude.ai/*', files: ['claude-main.js'], world: 'MAIN' },
    { url: 'https://chatgpt.com/*', files: ['lib.js', 'content-chatgpt.js'] },
  ];
  for (const t of targets) {
    const tabs = await chrome.tabs.query({ url: t.url }).catch(() => []);
    for (const tab of tabs) {
      chrome.scripting.executeScript({ target: { tabId: tab.id }, files: t.files, world: t.world || 'ISOLATED' }).catch(() => {});
    }
  }
}
chrome.runtime.onStartup.addListener(ensureAlarm);
chrome.alarms.onAlarm.addListener(async a => {
  if (a.name !== 'tick') return;
  await refreshClaude();
  await refreshChatGPT();
  await pushIfDirty();
});

/* ---------- Claude ---------- */
// 확장 프로그램이 보내는 claude.ai 요청의 출처(Origin/Referer)를 claude.ai 화면과 같게 맞춤
// (탭이 아닌 확장 프로그램 자체 요청에만 적용: tabIds -1)
async function ensureClaudeHeaderRule() {
  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [1],
      addRules: [{
        id: 1,
        priority: 1,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [
            { header: 'origin', operation: 'set', value: 'https://claude.ai' },
            { header: 'referer', operation: 'set', value: 'https://claude.ai/settings/usage' },
          ],
        },
        condition: { urlFilter: '||claude.ai/api/', tabIds: [-1], resourceTypes: ['xmlhttprequest', 'other'] },
      }],
    });
  } catch (e) { /* 규칙을 못 넣어도 나머지 경로로 시도 */ }
}

const SKIP_HEADERS = /^(cookie|host|origin|referer|user-agent|content-length|connection|sec-|accept-encoding)/i;
async function refreshClaudeReplay() {
  const { claudeReplay } = await get('claudeReplay');
  if (!claudeReplay || !claudeReplay.org) return { tried: false };
  const headers = {};
  for (const [k, v] of Object.entries(claudeReplay.headers || {})) if (!SKIP_HEADERS.test(k)) headers[k] = v;
  const r = await fetch(`https://claude.ai/api/organizations/${claudeReplay.org}/usage`, { credentials: 'include', headers });
  if (!r.ok) return { tried: true, status: r.status };
  const limits = AIUT.parseClaudeUsage(await r.json());
  if (!limits.length) return { tried: true, status: '데이터 없음' };
  await saveClaude(limits, claudeReplay.org, 'direct');
  return { tried: true, ok: true };
}

async function refreshClaude() {
  await ensureClaudeHeaderRule();
  let replayNote = '';
  try {
    const rr = await refreshClaudeReplay();
    if (rr.ok) return;
    if (rr.tried) replayNote = ` · 기억한 방식 ${rr.status}`;
  } catch (e) { replayNote = ' · 기억한 방식 네트워크 오류'; }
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
      if (limits.length) return saveClaude(limits, id, 'direct');
    }
    throw new Error('사용량 데이터를 찾지 못함');
  } catch (e) {
    await serial(async () => {
      const { claude = {} } = await get('claude');
      // 저장된 조직이 틀렸을 수 있으니 다음엔 다시 찾기
      await set({ claude: { ...claude, orgId: null, error: String(e.message || e) + replayNote, errorAt: Date.now() } });
    });
  }
}

function saveClaude(limits, orgId, via) {
  return serial(async () => {
    const { claude = {} } = await get('claude');
    const now = Date.now();
    await set({ claude: {
      limits, orgId: orgId || claude.orgId || null, fetchedAt: now, error: null, tabError: null, via: via || 'tab',
      directAt: via === 'direct' ? now : (claude.directAt || null),
    } });
    await markDirty();
  });
}

/* ---------- ChatGPT: 대화 기록으로 계정 전체 메시지 세기 ---------- */
let chatgptRunning = false;
async function refreshChatGPT() {
  if (chatgptRunning) return;
  chatgptRunning = true;
  try {
    const fetchJson = await AIUT.makeChatGPTFetcher('https://chatgpt.com');
    const { chatgpt = {} } = await get('chatgpt');
    // 사용 한도(%)는 계정·플랜에 따라 없을 수 있어서 실패해도 무시
    let limits = [];
    try { limits = AIUT.parseOpenAIUsage(await fetchJson('/backend-api/wham/usage')); } catch (e) { /* 없음 */ }
    const { convs, pending } = await AIUT.collectChatGPT(fetchJson, chatgpt.convs);
    await saveChatGPT(convs, pending, limits);
  } catch (e) {
    await serial(async () => {
      const { chatgpt = {} } = await get('chatgpt');
      await set({ chatgpt: { ...chatgpt, error: String(e.message || e), errorAt: Date.now() } });
    });
  } finally {
    chatgptRunning = false;
  }
}

function saveChatGPT(convs, pending, limits) {
  return serial(async () => {
    const { chatgpt = {} } = await get('chatgpt');
    await set({ chatgpt: { convs, pending, limits: limits || chatgpt.limits || [], fetchedAt: Date.now(), error: null } });
    await markDirty();
  });
}

// PC 크롬에서 메시지를 보내면 조금 뒤 기록을 다시 읽어 바로 반영
let chatTimer = null;
chrome.webRequest.onBeforeRequest.addListener(details => {
  if (details.method !== 'POST' || !AIUT.isChatSendUrl(details.url)) return;
  clearTimeout(chatTimer);
  chatTimer = setTimeout(async () => { await refreshChatGPT(); await pushIfDirty(); }, 15000);
}, { urls: ['https://chatgpt.com/backend-api/*', 'https://chat.openai.com/backend-api/*'] });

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
    const { settings = {}, claude = {}, chatgpt = {}, sync = {} } = await get(['settings', 'claude', 'chatgpt', 'sync']);
    if (!settings.token) return;
    const payload = {
      v: 1,
      updatedAt: Date.now(),
      claude: { limits: claude.limits || [], fetchedAt: claude.fetchedAt || null, error: claude.error || null },
      chatgpt: {
        source: 'history',
        limits: chatgpt.limits || [],
        fetchedAt: chatgpt.fetchedAt || null,
        error: chatgpt.error || null,
        events: AIUT.flattenConvs(chatgpt.convs).filter(e => e[0] >= Date.now() - AIUT.KEEP_MS),
      },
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
    if (msg.type === 'claude-learned' && msg.org) {
      await set({ claudeReplay: { org: msg.org, headers: msg.headers || {}, at: Date.now() } });
      reply({ ok: true });
    } else if (msg.type === 'claude-usage' && Array.isArray(msg.limits)) {
      await saveClaude(msg.limits, msg.orgId || null, 'tab');
      schedulePush();
      reply({ ok: true });
    } else if (msg.type === 'claude-tab-error') {
      await serial(async () => {
        const { claude = {} } = await get('claude');
        await set({ claude: { ...claude, tabError: msg.error, tabErrorAt: Date.now() } });
      });
      reply({ ok: true });
    } else if (msg.type === 'chatgpt-tab') {
      // 백그라운드에서 읽기가 막혔을 때만 chatgpt.com 탭이 대신 읽음
      const { chatgpt = {} } = await get('chatgpt');
      const stale = !chatgpt.fetchedAt || Date.now() - chatgpt.fetchedAt > 8 * 60e3;
      reply({ need: stale && !chatgptRunning, prev: chatgpt.convs || {} });
    } else if (msg.type === 'chatgpt-convs' && msg.convs) {
      await saveChatGPT(msg.convs, msg.pending || 0, msg.limits && msg.limits.length ? msg.limits : null);
      schedulePush();
      reply({ ok: true });
    } else if (msg.type === 'refresh') {
      await Promise.all([refreshClaude(), refreshChatGPT()]);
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
chrome.storage.local.remove('events'); // 예전 방식(크롬에서 보낸 것만 세기) 기록 정리
