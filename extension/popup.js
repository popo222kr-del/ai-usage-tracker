'use strict';
const $ = s => document.querySelector(s);
const ago = t => {
  if (!t) return '없음';
  const m = Math.round((Date.now() - t) / 60e3);
  return m < 1 ? '방금' : m < 60 ? `${m}분 전` : m < 1440 ? `${Math.floor(m / 60)}시간 전` : `${Math.floor(m / 1440)}일 전`;
};
const left = t => {
  const m = Math.max(0, Math.round((t - Date.now()) / 60e3));
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
  return d ? `${d}일 ${h}시간` : h ? `${h}시간 ${m % 60}분` : `${m}분`;
};
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function render() {
  const { claude = {}, chatgpt = {}, sync = {}, settings = {} } = await chrome.storage.local.get(['claude', 'chatgpt', 'sync', 'settings']);
  const events = AIUT.flattenConvs(chatgpt.convs);

  let h = '<div class="row"><span class="svc-claude">Claude</span><span class="muted">' + ago(claude.fetchedAt) + ' 갱신</span></div>';
  if (claude.limits && claude.limits.length) {
    const direct = claude.directAt && Date.now() - claude.directAt < 30 * 60e3;
    h += `<div class="muted" style="margin-bottom:4px">${direct ? '✓ 탭 없이 갱신되고 있어요' : 'claude.ai 탭을 통해 갱신 중 (탭 없이 되는지 확인 중)'}</div>`;
    for (const l of claude.limits) {
      const expired = l.resetsAt && l.resetsAt < Date.now();
      const u = expired ? 0 : Math.round(l.utilization);
      h += `<div class="row"><span>${esc(l.name)}</span><b>${u}%</b></div>
        <div class="bar"><span style="width:${u}%"></span></div>
        ${l.resetsAt && !expired ? `<div class="muted" style="margin:-4px 0 6px">리셋까지 ${left(l.resetsAt)}</div>` : ''}`;
    }
  } else {
    h += `<div class="muted">아직 데이터가 없어요. 아래 버튼으로 Claude 사용량 페이지를 한 번 열어 주세요.</div>
      <div class="btns"><button id="openClaudeUsage" class="primary">Claude 사용량 페이지 열기</button></div>`;
  }
  if (!claude.limits || !claude.limits.length) {
    if (claude.error) h += `<div class="muted bad">직접 읽기: ${esc(claude.error)}</div>`;
    if (claude.tabError) h += `<div class="muted bad">${esc(claude.tabError)}</div>`;
  }
  $('#claude').innerHTML = h;
  const ob = $('#openClaudeUsage');
  if (ob) ob.onclick = () => chrome.tabs.create({ url: 'https://claude.ai/settings/usage' });

  const now = Date.now();
  const last3h = events.filter(e => e[0] > now - 3 * 3600e3);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const todayEv = events.filter(e => e[0] >= today.getTime());
  const byModel = {};
  for (const e of todayEv) byModel[e[1]] = (byModel[e[1]] || 0) + 1;
  const week = events.filter(e => e[0] > now - 7 * 86400e3);
  let g = `<div class="row"><span class="svc-chatgpt">ChatGPT</span><span class="muted">대화 기록 기준 · ${ago(chatgpt.fetchedAt)} 갱신</span></div>`;
  if (!chatgpt.fetchedAt) {
    g += '<div class="muted">아직 데이터가 없어요. chatgpt.com에 로그인한 뒤 탭을 한 번 열어 주세요.</div>';
  } else {
    for (const l of chatgpt.limits || []) {
      const expired = l.resetsAt && l.resetsAt < Date.now();
      const u = expired ? 0 : Math.round(l.utilization);
      g += `<div class="row"><span>${esc(l.name)}</span><b>${u}%</b></div>
        <div class="bar"><span style="width:${u}%;background:var(--chatgpt)"></span></div>
        ${l.resetsAt && !expired ? `<div class="muted" style="margin:-4px 0 6px">리셋까지 ${left(l.resetsAt)}</div>` : ''}`;
    }
    g += `<div class="row"><span>최근 3시간</span><b>${last3h.length}회</b></div>
      <div class="row"><span>오늘</span><b>${todayEv.length}회</b></div>
      <div class="row"><span>최근 7일</span><b>${week.length}회</b></div>`;
    if (chatgpt.pending > 0) g += `<div class="muted">대화 ${chatgpt.pending}개 더 읽는 중… (몇 분 걸려요)</div>`;
  }
  if (chatgpt.error) g += `<div class="muted bad">최근 오류: ${esc(chatgpt.error)} — chatgpt.com 탭을 열거나 새로고침(F5)하면 갱신돼요</div>`;
  for (const [m, n] of Object.entries(byModel).sort((a, b) => b[1] - a[1])) {
    g += `<div class="row muted"><span>· ${esc(m)}</span><span>${n}회</span></div>`;
  }
  $('#chatgpt').innerHTML = g;

  $('#sync').innerHTML = !settings.token
    ? '<span class="bad">휴대폰 동기화가 꺼져 있어요. [설정]에서 연결하세요.</span>'
    : sync.error ? `<span class="bad">동기화 오류: ${esc(sync.error)}</span>`
    : `휴대폰 동기화: ${ago(sync.lastAt)}`;
}

$('#open').onclick = () => chrome.tabs.create({ url: AIUT.DASHBOARD_URL });
$('#options').onclick = () => chrome.runtime.openOptionsPage();
$('#refresh').onclick = async () => {
  $('#refresh').disabled = true; $('#refresh').textContent = '갱신 중…';
  await chrome.runtime.sendMessage({ type: 'refresh' });
  $('#refresh').disabled = false; $('#refresh').textContent = '지금 갱신';
  render();
};
chrome.storage.onChanged.addListener(render);
render();
