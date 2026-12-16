'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function render() {
  const { settings = {}, sync = {} } = await chrome.storage.local.get(['settings', 'sync']);
  if (document.activeElement !== $('#gist')) $('#gist').value = settings.gistId || '';
  if (settings.token && !$('#token').value) $('#token').placeholder = '저장됨 (바꾸려면 새 토큰 입력)';

  $('#status').innerHTML = !settings.token ? ''
    : sync.error ? `<span class="bad">오류: ${esc(sync.error)}</span>`
    : sync.lastAt ? `<span class="ok">연결됨 · 마지막 동기화 ${new Date(sync.lastAt).toLocaleString('ko-KR')}</span>`
    : '연결 중…';

  if (!settings.token || !settings.gistId) return;
  const code = AIUT.makeConnectCode(settings.token, settings.gistId);
  const url = `${AIUT.DASHBOARD_URL}#connect=${code}`;
  const qr = qrcode(0, 'L'); qr.addData(url); qr.make();
  $('#connect').innerHTML = `
    <b>방법 A · 휴대폰 카메라로 QR 찍기</b>
    <div class="muted">찍으면 대시보드가 열리면서 자동으로 연결돼요. 연결된 상태로 홈 화면에 추가하세요.</div>
    <div id="qr">${qr.createImgTag(4, 8)}</div>
    <h2>방법 B · 연결 코드 붙여넣기</h2>
    <div class="muted">아이폰에서 이미 홈 화면에 추가한 앱이라면, 앱의 <b>설정 → 자동 연동</b>에 이 코드를 붙여넣으세요. PC 대시보드도 같은 방법으로 연결해요.</div>
    <div class="box code" id="code" style="margin-top:6px">${esc(code)}</div>
    <div class="btns">
      <button id="copy">코드 복사</button>
      <button id="openDash">이 PC에서 대시보드 열고 연결</button>
    </div>
    <div class="muted bad" style="margin-top:8px">이 코드와 QR에는 토큰이 들어 있어요. 다른 사람에게 보여주지 마세요.</div>`;
  $('#copy').onclick = async () => { await navigator.clipboard.writeText(code); $('#copy').textContent = '복사됨'; };
  $('#openDash').onclick = () => chrome.tabs.create({ url });
}

$('#save').onclick = async () => {
  const token = $('#token').value.trim();
  const { settings = {} } = await chrome.storage.local.get('settings');
  if (!token && !settings.token) { $('#status').innerHTML = '<span class="bad">토큰을 입력하세요.</span>'; return; }
  if (token) await chrome.storage.local.set({ settings: { ...settings, token } });
  $('#token').value = '';
  $('#status').textContent = '연결 중…';
  const r = await chrome.runtime.sendMessage({ type: 'push' });
  if (!r || !r.ok) $('#status').innerHTML = `<span class="bad">연결 실패: ${esc((r && r.error) || '알 수 없는 오류')}</span>`;
  render();
};
$('#saveGist').onclick = async () => {
  const { settings = {} } = await chrome.storage.local.get('settings');
  await chrome.storage.local.set({ settings: { ...settings, gistId: $('#gist').value.trim() || null } });
  await chrome.runtime.sendMessage({ type: 'push' });
  render();
};
chrome.storage.onChanged.addListener(render);
render();
