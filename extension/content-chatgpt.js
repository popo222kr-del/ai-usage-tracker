'use strict';
// chatgpt.com 탭이 열려 있을 때, 백그라운드 읽기가 막혀 있으면 이 탭에서 대화 기록을 대신 읽습니다.
(function () {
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
  setTimeout(run, 5000);
  setInterval(run, 5 * 60e3);
})();
