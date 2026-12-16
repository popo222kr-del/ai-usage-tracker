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

  // 연결 코드: 토큰 + Gist ID를 한 줄로
  function makeConnectCode(token, gistId) {
    const json = JSON.stringify({ t: token, g: gistId });
    const b64 = btoa(unescape(encodeURIComponent(json))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return 'AIUT1.' + b64;
  }

  return { DASHBOARD_URL, GIST_FILE, KEEP_MS, CLAUDE_LABELS, parseClaudeUsage, isChatSendUrl, extractModel, makeConnectCode };
})();

if (typeof module === 'object') module.exports = AIUT;
