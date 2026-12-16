'use strict';
// claude.ai 탭이 열려 있을 때 같은 사이트에서 사용량을 읽어 확장 프로그램에 전달합니다.
// (백그라운드에서 직접 읽기가 막혀도 이 경로로 갱신됩니다)
(function () {
  // 확장 프로그램이 업데이트되면 예전 스크립트는 연결이 끊기므로 스스로 멈춤
  const alive = () => { try { return !!chrome.runtime.id; } catch { return false; } };
  async function readUsage() {
    try {
      const orgs = await fetch('/api/organizations', { credentials: 'include' }).then(r => r.ok ? r.json() : []);
      for (const o of Array.isArray(orgs) ? orgs : []) {
        if (!o || !o.uuid) continue;
        const r = await fetch(`/api/organizations/${o.uuid}/usage`, { credentials: 'include' });
        if (!r.ok) continue;
        const json = await r.json();
        const limits = AIUT.parseClaudeUsage(json);
        if (limits.length) {
          chrome.runtime.sendMessage({ type: 'claude-usage', limits, orgId: o.uuid, via: 'tab' });
          return;
        }
      }
    } catch (e) { /* 다음 주기에 다시 시도 */ }
  }
  const tick = () => { if (!alive()) { clearInterval(timer); return; } readUsage(); };
  const timer = setInterval(tick, 3 * 60e3);
  tick();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
})();
