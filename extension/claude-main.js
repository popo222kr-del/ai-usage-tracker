// claude.ai 페이지 안(MAIN world)에서 실행됩니다.
// - 페이지가 스스로 사용량(/api/organizations/.../usage)을 불러오면 그 응답을 복사해 넘기고
// - 페이지가 보내는 API 요청에서 조직 ID와 헤더를 배워, 같은 방식으로 3분마다 사용량을 다시 불러옵니다.
(function () {
  if (window.__aiutClaudeHook) return;
  window.__aiutClaudeHook = true;
  const USAGE_RE = /\/api\/organizations\/[^/?#]+\/usage(?:[?#]|$)/;
  const ORG_RE = /\/api\/organizations\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
  const origFetch = window.fetch;
  let org = null, headers = null, lastPost = 0, lastLearnPost = 0;

  const post = msg => { try { window.postMessage({ __aiut: 'claude', ...msg }, location.origin); } catch (e) {} };
  const toObj = h => {
    const o = {};
    try {
      if (!h) return o;
      if (typeof h.forEach === 'function' && !Array.isArray(h)) h.forEach((v, k) => { o[k] = v; });
      else if (Array.isArray(h)) h.forEach(([k, v]) => { o[k] = v; });
      else Object.assign(o, h);
    } catch (e) {}
    delete o['content-length']; delete o['Content-Length'];
    return o;
  };
  const learn = (url, init, input) => {
    const m = String(url).match(ORG_RE);
    if (!m) return;
    const first = !org;
    org = m[1];
    const h = toObj((init && init.headers) || (input && typeof input !== 'string' && input.headers));
    if (Object.keys(h).length) headers = h;
    if (first) setTimeout(poll, 3000);
    // 탭이 없어도 확장 프로그램이 같은 방식으로 요청할 수 있게 알려 줌 (10분에 한 번)
    if (first || Date.now() - lastLearnPost > 10 * 60e3) { lastLearnPost = Date.now(); post({ kind: 'learned', org, headers: headers || {} }); }
  };

  async function poll() {
    if (!org || Date.now() - lastPost < 60e3) return;
    try {
      const r = await origFetch.call(window, `/api/organizations/${org}/usage`, { credentials: 'include', headers: headers || {} });
      if (r.ok) { lastPost = Date.now(); post({ kind: 'usage', json: await r.json() }); }
      else post({ kind: 'error', error: `페이지 경로 ${r.status}` });
    } catch (e) { post({ kind: 'error', error: '페이지 경로 네트워크 오류' }); }
  }

  window.fetch = async function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    try { learn(url, init, input); } catch (e) {}
    const res = await origFetch.apply(this, arguments);
    try {
      if (USAGE_RE.test(url) && res.ok) res.clone().json().then(j => { lastPost = Date.now(); post({ kind: 'usage', json: j }); }).catch(() => {});
    } catch (e) {}
    return res;
  };
  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    try { learn(url); } catch (e) {}
    if (USAGE_RE.test(String(url))) {
      this.addEventListener('load', () => {
        try { if (this.status === 200) { lastPost = Date.now(); post({ kind: 'usage', json: JSON.parse(this.responseText) }); } } catch (e) {}
      });
    }
    return origOpen.apply(this, arguments);
  };
  setInterval(poll, 3 * 60e3);
})();
