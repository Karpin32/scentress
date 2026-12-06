(() => {
  if (window.parent !== window || !/^https?:$/.test(location.protocol)) return;
  const host = new URL('start/', document.currentScript.src);
  const gameRoot = new URL('../', host);
  const route = location.pathname.slice(gameRoot.pathname.length);
  host.searchParams.set('screen', route + location.search + location.hash);
  location.replace(host.href);
})();

