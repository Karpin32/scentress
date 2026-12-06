const params = new URLSearchParams(location.search);
const battlePage = /\/free-practice\/(?:index\.html)?$/.test(location.pathname);
if (!battlePage || params.get('mode') === 'challenge') mountClearList();

function mountClearList() {
  const main = document.querySelector('main');
  main.insertAdjacentHTML('beforeend', `
<button type="button" id="openClears" class="clear-open">클리어 명단</button>
<section id="clearOverlay" class="clear-overlay" hidden>
  <div class="clear-panel" role="dialog" aria-modal="true" aria-labelledby="clearListTitle">
    <header><h2 id="clearListTitle">공개 클리어 명단</h2>
      <label>단계 <select id="clearStage"><option value="6">6단계</option><option value="7">7단계</option><option value="8">8단계</option><option value="9">9단계</option><option value="10">10단계</option></select></label>
      <button type="button" id="closeClears">닫기</button>
    </header>
    <p id="clearListStatus" role="status"></p>
    <table><thead><tr><th scope="col">닉네임</th><th scope="col">클리어 시각 (한국 시간)</th></tr></thead><tbody id="clearRows"></tbody></table>
  </div>
</section>
`);
  const actions = battlePage ? main.querySelector('.header-actions') : null;
  if (actions) actions.prepend(main.querySelector('#openClears'));
  const openClears = document.querySelector('#openClears');
  const clearOverlay = document.querySelector('#clearOverlay');
  const closeClears = document.querySelector('#closeClears');
  const clearStage = document.querySelector('#clearStage');
  const clearRows = document.querySelector('#clearRows');
  const clearListStatus = document.querySelector('#clearListStatus');
  const clock = new Intl.DateTimeFormat('ko-KR', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Seoul',
  });
  let currentRequest = 0;
  async function refreshClears() {
    const request = ++currentRequest;
    clearRows.replaceChildren();
    clearListStatus.textContent = '클리어 기록 불러오는 중…';
    try {
      const { readClears } = await import('../challenge-records.mjs');
      const entries = await readClears(Number(clearStage.value));
      if (request !== currentRequest) return;
      for (const { nickname, clearedAt } of entries) {
        const row = clearRows.insertRow();
        row.insertCell().textContent = nickname;
        const { year, month, day, hour, minute } = Object.fromEntries(
          clock.formatToParts(clearedAt).map(({ type, value }) => [type, value]),
        );
        row.insertCell().textContent = year + '.' + month + '.' + day + ' ' + hour + ':' + minute;
      }
      clearListStatus.textContent = entries.length ? '' : '아직 등록된 기록이 없어요.';
    } catch {
      if (request === currentRequest) clearListStatus.textContent = '기록을 불러오지 못했어요. 다시 열어 주세요.';
    }
  }
  openClears.onclick = () => {
    const level = Number(main.querySelector('[data-level][aria-pressed="true"]')?.dataset.level ?? params.get('level'));
    if (level >= 6) clearStage.value = String(level);
    clearOverlay.hidden = false;
    closeClears.focus();
    refreshClears();
  };
  closeClears.onclick = () => {
    currentRequest++;
    clearOverlay.hidden = true;
    openClears.focus();
  };
  clearStage.onchange = refreshClears;
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !clearOverlay.hidden) closeClears.click();
  });
}
