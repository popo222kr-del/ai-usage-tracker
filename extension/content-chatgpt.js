'use strict';
// chatgpt.com 탭이 열려 있을 때, 백그라운드 읽기가 막혀 있으면 이 탭에서 대화 기록을 대신 읽습니다.
(function () {
  // 확장 프로그램이 업데이트되면 예전 스크립트는 연결이 끊기므로 스스로 멈춤
  const alive = () => { try { return !!chrome.runtime.id; } catch { return false; } };
  let running = false;
  async function run() {
    if (running) return;
    running = true;
    try {
      const r = await chrome.runtime.sendMessage({ type: 'chatgpt-tab' });
      if (!r || !r.need) return;
      const fetchJson = await AIUT.makeChatGPTFetcher('');
      let limits;
      try { limits = AIUT.parseOpenAIUsage(await fetchJson('/backend-api/wham/usage')); } catch (e) { /* 없음 */ }
      const { convs, pending } = await AIUT.collectChatGPT(fetchJson, r.prev);
      chrome.runtime.sendMessage({ type: 'chatgpt-convs', convs, pending, limits });
    } catch (e) { /* 다음 주기에 다시 시도 */ } finally { running = false; }
  }
  const tick = () => { if (!alive()) { clearInterval(timer); return; } run(); };
  const timer = setInterval(tick, 5 * 60e3);
  setTimeout(tick, 5000);
})();
