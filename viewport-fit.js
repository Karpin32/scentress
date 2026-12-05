(() => {
  for (const type of ['contextmenu', 'selectstart']) {
    document.addEventListener(type, event => event.preventDefault(), { capture: true });
  }
  const viewport = window.visualViewport;
  if (!viewport) return;
  const root = document.documentElement.style;
  let scheduled = false;

  function updateViewport() {
    scheduled = false;
    // Let the browser handle pinch zoom without resizing the game under the gesture.
    if (Math.abs(viewport.scale - 1) > 0.02 || !viewport.width || !viewport.height) return;
    root.setProperty('--game-visible-width', Math.floor(viewport.width) + 'px');
    root.setProperty('--game-visible-height', Math.floor(viewport.height) + 'px');
    root.setProperty('--game-visible-left', viewport.offsetLeft + 'px');
    root.setProperty('--game-visible-top', viewport.offsetTop + 'px');
  }

  function scheduleViewportUpdate() {
    if (!scheduled) {
      scheduled = true;
      requestAnimationFrame(updateViewport);
    }
  }

  viewport.addEventListener('resize', scheduleViewportUpdate);
  viewport.addEventListener('scroll', scheduleViewportUpdate);
  window.addEventListener('resize', scheduleViewportUpdate);
  window.addEventListener('pageshow', scheduleViewportUpdate);
  document.addEventListener('fullscreenchange', scheduleViewportUpdate);
  updateViewport();
})();

(() => {
  const button = document.getElementById('full');
  if (!button) return;
  const orientation = matchMedia('(orientation: portrait)');
  let fullscreenDocument = document;
  try { fullscreenDocument = window.parent.scentressFullscreenHost ?? document; } catch {}
  const storageKey = 'scentress.wide-screen';
  let wide = false;
  let leaving = false;
  let requestedHere = false;
  let nativeActive = false;
  try { wide = sessionStorage.getItem(storageKey) === '1'; } catch {}

  function setWide(enabled) {
    wide = enabled;
    try { sessionStorage.setItem(storageKey, enabled ? '1' : '0'); } catch {}
  }

  function refresh() {
    const native = Boolean(fullscreenDocument.fullscreenElement);
    document.body.classList.toggle('game-rotated', (wide || native) && orientation.matches);
    const enter = !wide && !native || (wide && !native && !requestedHere && fullscreenDocument.fullscreenEnabled);
    const label = enter ? '전체화면' : '전체화면 닫기';
    button.setAttribute('aria-label', label);
    button.title = label;
    button.setAttribute('aria-pressed', String(wide || native));
  }

  async function toggle() {
    const native = Boolean(fullscreenDocument.fullscreenElement);
    const canResume = wide && !native && !requestedHere && fullscreenDocument.fullscreenEnabled;
    if ((wide || native) && !canResume) {
      setWide(false);
      requestedHere = false;
      screen.orientation?.unlock?.();
      refresh();
      try { if (native) await fullscreenDocument.exitFullscreen(); } catch {}
      refresh();
      return;
    }
    setWide(true);
    requestedHere = true;
    refresh();
    try {
      await fullscreenDocument.documentElement.requestFullscreen?.();
      if (fullscreenDocument.fullscreenElement && matchMedia('(pointer: coarse)').matches) {
        await screen.orientation?.lock?.('landscape');
      }
    } catch {}
    refresh();
  }

  function navigate(url, replace = false) {
    leaving = true;
    if (replace) location.replace(url);
    else location.assign(url);
  }

  button.addEventListener('click', toggle);
  orientation.addEventListener('change', refresh);
  function fullscreenChanged() {
    if (nativeActive && !fullscreenDocument.fullscreenElement && !leaving && !document.hidden) {
      setWide(false);
      requestedHere = false;
    }
    nativeActive = Boolean(fullscreenDocument.fullscreenElement);
    refresh();
  }
  document.addEventListener('fullscreenchange', fullscreenChanged);
  window.addEventListener('scentress-host-fullscreenchange', fullscreenChanged);
  document.addEventListener('click', event => {
    const link = event.target.closest('a[href]');
    if (link && (!link.target || link.target === '_self') &&
        new URL(link.href, location.href).origin === location.origin &&
        !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) leaving = true;
  });
  window.addEventListener('pagehide', () => { leaving = true; });
  window.addEventListener('pageshow', () => {
    leaving = false;
    try { wide = sessionStorage.getItem(storageKey) === '1'; } catch {}
    refresh();
  });
  window.gameFullscreen = { toggle, navigate };
  fullscreenChanged();
})();
