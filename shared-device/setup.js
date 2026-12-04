(() => {
  const online = Boolean(get('makeRoom'));
  const mapSelect = get('matchMap');
  const randomArt = '../shared-device/';
  if (!online) mapSelect.add(new Option('랜덤 맵', 'random'));

  for (const select of document.querySelectorAll('.match-picker select')) {
    const picture = get(select.id + 'Art');
    const name = get(select.id + 'Name');
    function refresh() {
      const selectedId = select.value;
      const label = select.selectedOptions[0]?.text ?? '';
      name.value = select === mapSelect
        ? (selectedId === 'random' ? '랜덤' : label.split(' · ').at(-1))
        : label;
      if (select === mapSelect) {
        if (selectedId === 'random') picture.src = randomArt + 'random-map.webp';
        else picture.src = '../free-practice/assets/single-map-' + selectedId + '.webp';
        picture.classList.toggle('map-photo', selectedId !== 'random');
      } else {
        const random = selectedId === 'random';
        const facesLeft = select.id === 'right';
        const randomFile = facesLeft ? 'random-tank.webp' : 'random-tank-right.webp';
        picture.src = random ? randomArt + randomFile : tankSprites[Number(selectedId)].src;
        picture.classList.toggle('random-preview', random);
        picture.classList.toggle('mirrored', !random && facesLeft);
      }
    }
    select.value = 'random';
    select.addEventListener('change', refresh);
    const picker = select.parentElement;
    function cycle(step) {
      if (select.disabled) return;
      const count = select.options.length;
      select.selectedIndex = (select.selectedIndex + step + count) % count;
      refresh();
    }
    for (const button of picker.querySelectorAll('[data-step]')) {
      button.onclick = () => cycle(Number(button.dataset.step));
    }
    picker.addEventListener('keydown', event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      cycle(event.key === 'ArrowLeft' ? -1 : 1);
    });
    refresh();
  }

  if (!online) return;
  const rooms = get('roomList');
  const roomVisibility = get('visibility');
  const start = get('start');
  const hostMap = () => {
    const info = listedRooms.get(rooms.value);
    return info && maps.findIndex(map => info.title === map.name + ' 대전');
  };
  let previousMap = 'random';
  function refreshRoomSelection() {
    const joining = Boolean(rooms.value);
    if (joining && !mapSelect.disabled) previousMap = mapSelect.value;
    if (!joining && mapSelect.disabled) mapSelect.value = previousMap;
    const hostedMap = hostMap();
    if (joining) mapSelect.value = hostedMap >= 0 ? String(hostedMap) : 'random';
    mapSelect.disabled = joining;
    for (const button of mapSelect.parentElement.querySelectorAll('button')) button.disabled = joining;
    roomVisibility.disabled = joining;
    get('matchMapLabel').textContent = joining ? '방장 맵' : '맵';
    mapSelect.dispatchEvent(new Event('change'));
  }
  rooms.addEventListener('change', refreshRoomSelection);
  new MutationObserver(refreshRoomSelection).observe(rooms, { childList: true });
  start.onclick = () => {
    get('right').value = get('left').value;
    get(rooms.value ? 'joinRoom' : 'makeRoom').click();
  };
  get('loadRooms').click();
})();
