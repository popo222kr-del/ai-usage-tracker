'use strict';
// claude.ai 탭에서 사용량을 읽어 확장 프로그램에 전달합니다.
// 1) 페이지가 스스로 불러온 사용량 응답을 받아서 (claude-main.js가 넘겨줌) — 가장 확실한 경로
// 2) 같은 사이트 안에서 직접 요청해서
(function () {
  // 확장 프로그램이 업데이트되면 예전 스크립트는 연결이 끊기므로 스스로 멈춤
  const alive = () => { try { return !!chrome.runtime.id; } catch { return false; } };
  const send = msg => { if (alive()) chrome.runtime.sendMessage(msg).catch(() => {}); };

  let pageOk = 0;
  window.addEventListener('message', e => {
    if (e.source !== window || !e.data || e.data.__aiut !== 'claude') return;
    if (e.data.kind === 'usage') {
      const limits = AIUT.parseClaudeUsage(e.data.json);
      if (limits.length) { pageOk = Date.now(); send({ type: 'claude-usage', limits, via: 'page' }); }
    } else if (e.data.kind === 'learned' && e.data.org) {
      send({ type: 'claude-learned', org: String(e.data.org), headers: e.data.headers || {} });
    } else if (e.data.kind === 'error' && Date.now() - pageOk > 10 * 60e3) {
      send({ type: 'claude-tab-error', error: String(e.data.error) });
    }
  });

  const HEADERS = { 'anthropic-client-platform': 'web_claude_ai', 'content-type': 'application/json' };
  async function readUsage() {
    if (Date.now() - pageOk < 5 * 60e3) return; // 페이지 경로가 잘 되고 있으면 생략
    let stage = '조직 목록';
    try {
      const cookieOrg = (document.cookie.match(/(?:^|;\s*)lastActiveOrg=([^;]+)/) || [])[1];
      let ids = cookieOrg ? [decodeURIComponent(cookieOrg)] : [];
      if (!ids.length) {
        const r = await fetch('/api/organizations', { credentials: 'include', headers: HEADERS });
        if (!r.ok) throw new Error(`${stage} ${r.status}`);
        ids = (await r.json()).map(o => o && o.uuid).filter(Boolean);
      }
      stage = '사용량';
      let lastStatus = '데이터 없음';
      for (const id of ids) {
        const r = await fetch(`/api/organizations/${id}/usage`, { credentials: 'include', headers: HEADERS });
        if (!r.ok) { lastStatus = r.status; continue; }
        const limits = AIUT.parseClaudeUsage(await r.json());
        if (limits.length) { send({ type: 'claude-usage', limits, orgId: id, via: 'tab' }); return; }
      }
      throw new Error(`${stage} ${lastStatus}`);
    } catch (e) {
      send({ type: 'claude-tab-error', error: `탭에서 읽기 실패 (${String(e.message || e)})` });
    }
  }

  const tick = () => { if (!alive()) { clearInterval(timer); return; } readUsage(); };
  const timer = setInterval(tick, 3 * 60e3);
  tick();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
})();
