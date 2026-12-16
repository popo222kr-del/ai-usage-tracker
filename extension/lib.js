'use strict';
// 확장 프로그램(백그라운드·콘텐츠 스크립트)과 테스트에서 함께 쓰는 순수 함수들

var AIUT = (function () {
  const DASHBOARD_URL = 'https://popo222kr-del.github.io/ai-usage-tracker/';
  const GIST_FILE = 'ai-usage.json';
  const KEEP_MS = 8 * 24 * 3600e3; // ChatGPT 기록 보관 기간

  const CLAUDE_LABELS = {
    five_hour: '현재 세션 (5시간)',
    seven_day: '주간 (모든 모델)',
    seven_day_opus: '주간 (Opus)',
    seven_day_sonnet: '주간 (Sonnet)',
    seven_day_oauth_apps: '주간 (Claude Code 등)',
  };

  // claude.ai 사용량 응답 → [{ key, name, utilization, resetsAt }]
  // 비공식 응답이라 형태가 바뀌어도 최대한 읽도록 utilization 숫자를 가진 항목을 모두 찾습니다.
  function parseClaudeUsage(json, depth = 0) {
    const out = [];
    if (!json || typeof json !== 'object' || depth > 2) return out;
    for (const [key, v] of Object.entries(json)) {
      if (!v || typeof v !== 'object') continue;
      if (typeof v.utilization === 'number') {
        const r = v.resets_at ?? v.resetsAt ?? null;
        out.push({
          key,
          name: CLAUDE_LABELS[key] || key,
          utilization: Math.max(0, Math.min(100, v.utilization)),
          resetsAt: r ? (typeof r === 'number' ? (r < 1e12 ? r * 1000 : r) : Date.parse(r) || null) : null,
        });
      } else if (!Array.isArray(v)) {
        out.push(...parseClaudeUsage(v, depth + 1));
      }
    }
    return out;
  }

  // ChatGPT 메시지 전송 요청인지 (POST /backend-api/conversation, /backend-api/f/conversation)
  function isChatSendUrl(url) {
    try {
      const u = new URL(url);
      return /^(chatgpt\.com|chat\.openai\.com)$/.test(u.hostname) &&
        /^\/backend-api\/(f\/)?conversation\/?$/.test(u.pathname);
    } catch { return false; }
  }

  function extractModel(bodyText) {
    try {
      const b = JSON.parse(bodyText);
      return String(b.model || b.model_slug || 'auto');
    } catch { return 'unknown'; }
  }

  /* ---------- ChatGPT 대화 기록으로 계정 전체 메시지 세기 ---------- */
  const tsMs = v => {
    if (v == null) return null;
    if (typeof v === 'number') return v < 1e12 ? v * 1000 : v;
    const n = Date.parse(v);
    return isNaN(n) ? null : n;
  };
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // 대화 하나 → 내가 보낸 메시지 [[시각, 모델], ...]
  function parseConversation(conv, cutoff) {
    const mapping = (conv && conv.mapping) || {};
    // 내 메시지에 답한 모델: 아래쪽 노드 중 model_slug가 있는 첫 assistant 메시지
    const modelOf = (id, depth = 0) => {
      const n = mapping[id];
      if (!n || depth > 8) return null;
      const m = n.message;
      if (depth > 0 && m && m.author && m.author.role === 'user') return null;
      if (depth > 0 && m && m.metadata && m.metadata.model_slug) return m.metadata.model_slug;
      for (const c of n.children || []) { const r = modelOf(c, depth + 1); if (r) return r; }
      return null;
    };
    const out = [];
    for (const [id, n] of Object.entries(mapping)) {
      const m = n && n.message;
      if (!m || !m.author || m.author.role !== 'user') continue;
      const ct = m.content && m.content.content_type;
      if (ct && ct !== 'text' && ct !== 'multimodal_text') continue; // 맞춤 지침 등 숨은 메시지 제외
      const md = m.metadata || {};
      if (md.is_visually_hidden_from_conversation || md.is_user_system_message) continue;
      const t = tsMs(m.create_time);
      if (!t || t < cutoff) continue;
      out.push([t, modelOf(id) || md.model_slug || conv.default_model_slug || 'unknown']);
    }
    return out;
  }

  // base: 'https://chatgpt.com'(백그라운드) 또는 ''(chatgpt.com 탭 안)
  async function makeChatGPTFetcher(base) {
    const s = await fetch(base + '/api/auth/session', { credentials: 'include' });
    if (!s.ok) throw new Error(`ChatGPT 응답 ${s.status}`);
    const j = await s.json().catch(() => ({}));
    if (!j.accessToken) throw new Error('ChatGPT 로그인이 필요해요');
    return async path => {
      const r = await fetch(base + path, { credentials: 'include', headers: { Authorization: 'Bearer ' + j.accessToken } });
      if (!r.ok) throw new Error(`ChatGPT 응답 ${r.status}`);
      return r.json();
    };
  }

  // prev: { [대화ID]: { u: 수정시각, m: [[시각, 모델]] } } → 바뀐 대화만 새로 읽음
  async function collectChatGPT(fetchJson, prev, { maxDetails = 40, delay = 300 } = {}) {
    const cutoff = Date.now() - KEEP_MS;
    const convs = {};
    for (const [id, c] of Object.entries(prev || {})) convs[id] = { u: c.u, m: c.m.slice() };
    const changed = [];
    let offset = 0;
    for (let page = 0; page < 15; page++) {
      const list = await fetchJson(`/backend-api/conversations?offset=${offset}&limit=28&order=updated`);
      const items = (list && list.items) || [];
      let stop = false;
      for (const it of items) {
        const u = tsMs(it.update_time);
        if (!u || u < cutoff) { stop = true; break; }
        if (!convs[it.id] || convs[it.id].u < u) changed.push({ id: it.id, u });
      }
      if (stop || items.length < 28) break;
      offset += items.length;
    }
    let done = 0;
    for (const c of changed) {
      if (done >= maxDetails) break; // 나머지는 다음 주기에
      const conv = await fetchJson(`/backend-api/conversation/${c.id}`);
      convs[c.id] = { u: c.u, m: parseConversation(conv, cutoff) };
      done++;
      if (delay) await sleep(delay);
    }
    for (const [id, c] of Object.entries(convs)) {
      c.m = c.m.filter(x => x[0] >= cutoff);
      if (!c.m.length && c.u < cutoff) delete convs[id];
    }
    return { convs, pending: changed.length - done };
  }

  // ChatGPT·Codex 사용 한도 (5시간 / 주간) → Claude와 같은 형태 [{ key, name, utilization, resetsAt }]
  function windowName(sec, fallback) {
    if (!sec) return fallback;
    if (Math.abs(sec - 5 * 3600) < 600) return '5시간 단위 한도';
    if (Math.abs(sec - 7 * 86400) < 3600) return '주간 사용 한도';
    const h = Math.round(sec / 3600);
    return h % 24 === 0 ? `${h / 24}일 한도` : `${h}시간 한도`;
  }
  function parseOpenAIUsage(json) {
    const out = [];
    const rl = json && (json.rate_limit || json.rate_limits || json);
    if (!rl || typeof rl !== 'object') return out;
    const add = (key, fallback, w) => {
      if (!w || typeof w.used_percent !== 'number') return;
      const resetsAt = w.reset_at != null ? tsMs(w.reset_at)
        : typeof w.reset_after_seconds === 'number' ? Date.now() + w.reset_after_seconds * 1000 : null;
      out.push({ key, name: windowName(w.limit_window_seconds, fallback), utilization: Math.max(0, Math.min(100, w.used_percent)), resetsAt });
    };
    add('primary', '단기 한도', rl.primary_window || rl.primary);
    add('secondary', '주간 사용 한도', rl.secondary_window || rl.secondary);
    return out;
  }

  function flattenConvs(convs) {
    const ev = [];
    for (const c of Object.values(convs || {})) ev.push(...c.m);
    return ev.sort((a, b) => a[0] - b[0]);
  }

  // 연결 코드: 토큰 + Gist ID를 한 줄로
  function makeConnectCode(token, gistId) {
    const json = JSON.stringify({ t: token, g: gistId });
    const b64 = btoa(unescape(encodeURIComponent(json))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return 'AIUT1.' + b64;
  }

  return { DASHBOARD_URL, GIST_FILE, KEEP_MS, CLAUDE_LABELS, parseClaudeUsage, isChatSendUrl, extractModel, makeConnectCode,
    parseConversation, makeChatGPTFetcher, collectChatGPT, flattenConvs, parseOpenAIUsage };
})();

if (typeof module === 'object') module.exports = AIUT;
