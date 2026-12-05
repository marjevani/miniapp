// early.js — loaded in <head> BEFORE Telegram's SDK so draft_view starts at
// once. It reads initData from the URL fragment (tgWebAppData, the same
// string the SDK exposes as tg.initData; the server verifies it exactly as
// before) and exposes MiniLoad.draftView() to app.js: an 8 s limit and one
// automatic retry (none when opts.noRetry). No inline script, so the CSP
// stays free of 'unsafe-inline'.
(function () {
  'use strict';
  var L = window.MiniLoad = { TIMEOUT_MS: 8000, early: null };

  function post(apiUrl, body) {
    // One attempt with a hard time limit. Resolves {status, body}; rejects on
    // network failure or timeout.
    return new Promise(function (resolve, reject) {
      var ctrl = (typeof AbortController === 'function') ? new AbortController() : null;
      var timer = setTimeout(function () {
        if (ctrl) ctrl.abort();
        reject(new Error('timeout'));
      }, L.TIMEOUT_MS);
      fetch(apiUrl + '/api/draft_view', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify(body),
        signal: ctrl ? ctrl.signal : undefined,
      }).then(function (r) {
        return r.json().then(function (j) { return { status: r.status, body: j }; });
      }).then(function (x) { clearTimeout(timer); resolve(x); },
              function (e) { clearTimeout(timer); reject(e); });
    });
  }
  L.post = post;

  // Same shape as app.js authBody(): {id, tenant, _auth}.
  L.parseStart = function (sp) {
    var m = String(sp || '').match(/^([a-z0-9-]+)_(\d+)(?:_([a-z]+))?$/);
    return m ? { tenant: m[1], id: parseInt(m[2], 10), mode: m[3] || 'send' } : null;
  };

  // Resolve a draft_view with the limit and (unless noRetry) one retry.
  // `body` is app.js's authBody(). The early request is used when it asked
  // for the same draft with the same auth.
  L.draftView = function (apiUrl, body, opts) {
    var noRetry = !!(opts && opts.noRetry);
    var first;
    var e = L.early;
    if (e && e.id === body.id && e.tenant === body.tenant && e._auth === body._auth) {
      first = e.p; L.early = null;
    } else {
      first = post(apiUrl, body);
    }
    return first.then(function (x) {
      // The fragment's copy of initData was refused: ask again with the SDK's.
      if (e && x && x.body && x.body.reason === 'invalid_init_data' && e._auth !== body._auth) {
        return post(apiUrl, body);
      }
      return x;
    }).catch(function (err) {
      if (noRetry) throw err;
      return post(apiUrl, body);  // the ONE automatic retry
    });
  };

  // ── Early start ────────────────────────────────────────────────────
  try {
    var h = String(location.hash || '').replace(/^#/, '');
    var data = new URLSearchParams(h).get('tgWebAppData') || '';
    var sp = data ? (new URLSearchParams(data).get('start_param') || '') : '';
    var s = L.parseStart(sp);
    var meta = document.querySelector('meta[name=miniapp-api-url]');
    var api = meta ? meta.content.trim() : '';
    if (s && data && api) {
      var p = post(api, { id: s.id, tenant: s.tenant, _auth: data });
      p.catch(function () {});  // handled by whoever consumes it
      L.early = { id: s.id, tenant: s.tenant, _auth: data, p: p };
    }
  } catch (e) {}
})();
