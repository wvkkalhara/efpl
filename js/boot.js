/* boot.js — start the app. Kept in its own file (not inline in index.html)
   so the Content-Security-Policy can forbid inline scripts entirely. */
(function () {
  'use strict';
  // Service worker gives true offline start-up when served over http(s).
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    // Updates install themselves. A new version is looked for every time the
    // app is opened or comes back to the front, and every 30 minutes while it
    // stays open. When the new files are ready the app reloads itself, but
    // never while someone has a form open: it waits until the form is closed.
    var hadWorker = !!navigator.serviceWorker.controller;
    var updating = false;
    var reloadWhenIdle = function () {
      if (document.querySelector('.modal-backdrop')) { setTimeout(reloadWhenIdle, 5000); return; }
      try { window.Store.flush(); } catch (e) { /* nothing more can be done */ }
      location.reload();
    };
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!hadWorker) { hadWorker = true; return; }   // first install, nothing old to replace
      if (updating) return;
      updating = true;
      setTimeout(reloadWhenIdle, 800);
    });
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').then(function (reg) {
        var check = function () { try { reg.update().catch(function () { /* offline */ }); } catch (e) { /* ignore */ } };
        setInterval(check, 30 * 60 * 1000);
        document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') check(); });
        window.addEventListener('online', check);
      }).catch(function () { /* preview sandbox */ });
    });
  }
  window.addEventListener('load', function () {
    var start = function () { window.App.boot(); };
    window.Store.open().then(start, start);
  });
  // Writes are saved a fraction of a second after they happen. If the tab is
  // closed or the tablet is locked in that moment, save immediately instead.
  var saveNow = function () { try { window.Store.flush(); } catch (e) { /* nothing more can be done */ } };
  window.addEventListener('pagehide', saveNow);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') saveNow(); });
})();
