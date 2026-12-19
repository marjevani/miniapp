// Leader — improvement-round approval page (Mini App).
// Renders only the JSON of /api/round_view; sends /api/round_answer.
// SEC-24: every server string goes through textContent / .value — never innerHTML.
(function () {
  'use strict';

  var TENANT_RE = /^[a-z][a-z0-9-]*[a-z0-9]$/;
  var ROUND_RE = /^round-\d{4}-\d{2}-\d{2}(-\d{1,2})?$/;
  var root = document.getElementById('root');

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function show(node) { clear(root); root.appendChild(node); }
  function oneLine(text, cls) { show(el('div', 'msg' + (cls ? ' ' + cls : ''), text)); }

  var tg = window.Telegram && window.Telegram.WebApp;
  var qs = new URLSearchParams(window.location.search);
  var tenant = qs.get('t') || '';
  var round = qs.get('r') || '';
  var demo = qs.get('demo') === '1';

  if (!tg || !tg.initData) { oneLine('יש לפתוח מתוך טלגרם', 'err'); return; }
  if (!TENANT_RE.test(tenant) || !ROUND_RE.test(round)) {
    oneLine('הקישור אינו תקין. פתחו שוב מההודעה בצ׳אט.', 'err'); return;
  }
  var apiMeta = document.querySelector('meta[name=miniapp-api-url]');
  var apiUrl = apiMeta ? apiMeta.content.trim() : '';
  if (!apiUrl) { oneLine('תצורה חסרה. פנו למפתח.', 'err'); return; }

  try { tg.ready(); tg.expand(); } catch (e) {}
  // The page's own colours (amber, buttons) follow Telegram's theme, not the system one.
  function syncScheme() {
    var dark = tg && tg.colorScheme ? tg.colorScheme === 'dark'
      : !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.setAttribute('data-scheme', dark ? 'dark' : 'light');
  }
  syncScheme();
  try { tg.onEvent('themeChanged', syncScheme); } catch (e) {}
  function syncBottomOffset() {
    var layoutVH = document.documentElement.clientHeight || window.innerHeight || 0;
    var tgVH = tg.viewportStableHeight || tg.viewportHeight || layoutVH;
    document.documentElement.style.setProperty('--tg-bottom-offset', Math.max(0, layoutVH - tgVH) + 'px');
  }
  syncBottomOffset();
  try { tg.onEvent('viewportChanged', syncBottomOffset); } catch (e) {}

  var STORE_KEY = 'leader_round_' + tenant + '_' + round + (demo ? '_demo' : '');
  var data = null;          // last view payload
  var marks = {};           // id -> 'approve'|'drop'|null
  var comments = {};        // id -> string
  var announcement = '';
  var sending = false;

  // ── storage ────────────────────────────────────────────────────────
  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({ marks: marks, comments: comments, ann: announcement }));
    } catch (e) {}
  }
  function loadSaved() {
    try {
      var s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
      return s && typeof s === 'object' ? s : null;
    } catch (e) { return null; }
  }
  function clearSaved() { try { localStorage.removeItem(STORE_KEY); } catch (e) {} }

  // ── network ────────────────────────────────────────────────────────
  // Resolves {status, body}; rejects only on a network failure.
  function post(path, extra) {
    var b = { tenant: tenant, round: round, _auth: tg.initData };
    if (demo) b.demo = true;
    for (var k in extra) b[k] = extra[k];
    return fetch(apiUrl + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(b)
    }).then(function (r) {
      var bad = false;
      return r.json().catch(function () { bad = true; return {}; }).then(function (j) {
        return { status: r.status, body: j || {}, badJson: bad };
      });
    });
  }

  function reasonText(code) {
    var map = {
      bad_items: 'הבחירות לא תואמות לסבב. פתחו שוב מההודעה בצ׳אט.',
      too_long: 'אחת ההערות או ההודעה ארוכה מדי. קצרו ונסו שוב.',
      bad_announcement: 'ההודעה לקבוצה אינה תקינה. תקנו ונסו שוב.',
      no_such_tenant: 'הקבוצה לא נמצאה.',
      no_such_round: 'הסבב לא נמצא.',
      internal: 'תקלה בשרת. נסו שוב בעוד דקה.'
    };
    return map[code] || 'הבקשה נדחתה (' + String(code || 'שגיאה').slice(0, 40) + ').';
  }
  // Error text for the codes shared by view and answer; null when not shared.
  function commonError(res) {
    var code = res.body && res.body.reason;
    if (res.status === 401 && code === 'not_operator') return 'רק בעל המערכת יכול לאשר סבב';
    if (res.status === 400 && (code === 'invalid_body' || code === 'invalid_tenant'))
      return 'הקישור אינו תקין. פתחו שוב מההודעה בצ׳אט.';
    if (res.status === 400 && (code === 'stale_init_data' || code === 'invalid_init_data'))
      return 'פתחו שוב מההודעה בצ׳אט. הבחירות שלך נשמרו.';
    return null;
  }

  // ── load ───────────────────────────────────────────────────────────
  function load() {
    oneLine('טוען…');
    post('/api/round_view', {}).then(function (res) {
      if (res.status === 200 && res.body && res.body.ok) { data = res.body; init(); return; }
      if (isInternal(res)) { networkFailure(load, reasonText('internal')); return; }
      var msg = commonError(res);
      if (!msg) msg = res.status === 404 ? reasonText(res.body.reason === 'no_such_tenant' ? 'no_such_tenant' : 'no_such_round')
                                         : reasonText(res.body.reason);
      oneLine(msg, 'err');
    }, function () { networkFailure(load); });
  }
  function isInternal(res) {
    return res.status >= 500 || res.badJson === true || (res.body && res.body.reason === 'internal');
  }
  function networkFailure(retryFn, text) {
    var box = el('div', 'msg err', text || 'אין חיבור כרגע.');
    var b = el('button', 'retry', 'ניסיון חוזר');
    b.type = 'button';
    b.addEventListener('click', retryFn);
    box.appendChild(el('br'));
    box.appendChild(b);
    show(box);
  }

  function allItems() {
    var out = [];
    (data.sections || []).forEach(function (s) { (s.items || []).forEach(function (it) { out.push(it); }); });
    return out;
  }

  function init() {
    var answerable = !!(data.round && data.round.answerable);
    marks = {}; comments = {}; announcement = data.announcement || '';
    if (!answerable) clearSaved();
    var saved = answerable ? loadSaved() : null;
    allItems().forEach(function (it) {
      marks[it.id] = it.default === 'approve' || it.default === 'drop' ? it.default : null;
      comments[it.id] = '';
      if (saved && saved.marks && Object.prototype.hasOwnProperty.call(saved.marks, it.id)) {
        var m = saved.marks[it.id];
        marks[it.id] = (m === 'approve' || m === 'drop') ? m : null;
      }
      if (saved && saved.comments && typeof saved.comments[it.id] === 'string')
        comments[it.id] = saved.comments[it.id].slice(0, 1000);
    });
    if (saved && typeof saved.ann === 'string') announcement = saved.ann.slice(0, 1500);
    render(answerable, null);
  }

  // ── render ─────────────────────────────────────────────────────────
  var countsEl = null, sendBtn = null, bannerHolder = null;

  function choiceLabel(c) {
    if (c === 'approve') return ['אושר', 'ok'];
    if (c === 'drop') return ['נדחה', 'no'];
    if (c === 'defer') return ['יחזור בסבב הבא', ''];
    return ['לא נענה', ''];
  }

  function render(answerable, bannerText, bannerErr) {
    clear(root);
    var r = data.round || {};
    var wrap = el('div', 'wrap' + (answerable ? '' : ' ro'));
    root.appendChild(wrap);

    wrap.appendChild(el('h1', '', (r.demo ? 'סבב הדגמה · ' : 'סבב שיפור · ') + (r.name || '')));
    var subText;
    if (answerable) subText = (r.date || '') + ' · בתוקף עד ' + (r.expires || '');
    else subText = (r.date || '') + ' · ' + (r.status === 'expired' || r.status === 'awaiting_approval' ? 'פג תוקף' : 'נענה');
    wrap.appendChild(el('p', 'sub', subText));
    if (data.affiliate_warning) wrap.appendChild(el('div', 'warnline', data.affiliate_warning));
    bannerHolder = el('div');
    wrap.appendChild(bannerHolder);
    if (bannerText) setBanner(bannerText, bannerErr);

    (data.sections || []).forEach(function (s) {
      if (!s.items || !s.items.length) return;
      wrap.appendChild(el('h2', s.warn ? 'warn' : '', s.title));
      s.items.forEach(function (it) { wrap.appendChild(buildCard(it, answerable)); });
    });

    if (data.info && data.info.length) {
      var ib = el('div', 'infoblk');
      ib.appendChild(el('b', '', 'לידיעה'));
      data.info.forEach(function (l) { ib.appendChild(el('div', '', l)); });
      wrap.appendChild(ib);
    }

    if (answerable) {
      var ann = el('div', 'ann');
      ann.appendChild(el('h2', '', 'ההודעה לקבוצה'));
      ann.appendChild(el('p', 'hint', 'אפשר לערוך. רק היא נשלחת לקבוצה.'));
      var ta = el('textarea', 'big');
      ta.id = 'ann';
      ta.maxLength = 1500;
      ta.setAttribute('aria-label', 'ההודעה לקבוצה');
      ta.value = announcement;
      ta.addEventListener('input', function () { announcement = ta.value; save(); });
      ann.appendChild(ta);
      wrap.appendChild(ann);

      var bar = el('div', 'bar');
      var inner = el('div', 'bar-in');
      countsEl = el('div', 'counts');
      sendBtn = el('button', 'send', 'שליחה');
      sendBtn.type = 'button';
      sendBtn.addEventListener('click', onSend);
      inner.appendChild(countsEl);
      inner.appendChild(sendBtn);
      bar.appendChild(inner);
      root.appendChild(bar);
      updateCounts();
    }
  }

  function setBanner(text, isErr) {
    if (!bannerHolder) return;
    clear(bannerHolder);
    if (text) bannerHolder.appendChild(el('div', 'banner' + (isErr ? ' err' : ''), text));
  }

  function buildCard(it, answerable) {
    var card = el('div', 'card');
    var top = el('div', 'card-top');
    if (it.tag) top.appendChild(el('span', 'chip' + (it.warn ? ' warn' : ''), it.tag));
    if (!answerable) {
      var cl = choiceLabel(it.choice);
      top.appendChild(el('span', 'chip ' + cl[1], cl[0]));
    }
    card.appendChild(top);
    card.appendChild(el('div', 'title', it.title));
    if (it.sub) card.appendChild(el('div', 'csub', it.sub));

    var detail = el('div', 'detail');
    detail.hidden = true;
    (it.rows || []).forEach(function (row) {
      var rw = el('div', 'row');
      rw.appendChild(el('span', 'k', row.k));
      if (typeof row.href === 'string' && /^https:\/\//.test(row.href)) {
        var a = el('a', 'lnk', row.v);
        a.href = row.href;
        a.addEventListener('click', function (ev) {
          ev.preventDefault();
          try { tg.openLink(row.href); } catch (e) { window.open(row.href, '_blank', 'noopener'); }
        });
        var v = el('span', 'v'); v.appendChild(a); rw.appendChild(v);
      } else {
        rw.appendChild(el('span', 'v' + (row.pre ? ' pre' : ''), row.v));
      }
      detail.appendChild(rw);
    });

    if (answerable) {
      var cid = 'c-' + it.id;
      var lab = el('label', 'cl', 'הערה (לא חובה)');
      lab.setAttribute('for', cid);
      var ta = el('textarea');
      ta.id = cid; ta.maxLength = 1000; ta.value = comments[it.id] || '';
      ta.addEventListener('input', function () { comments[it.id] = ta.value; save(); });
      detail.appendChild(lab);
      detail.appendChild(ta);
    } else if (it.comment) {
      detail.appendChild(el('div', 'rocomment', 'הערה: ' + it.comment));
    }
    card.appendChild(detail);

    var tbtn = el('button', 'toggle', 'פרטים');
    tbtn.type = 'button';
    tbtn.setAttribute('aria-expanded', 'false');
    tbtn.addEventListener('click', function () {
      detail.hidden = !detail.hidden;
      tbtn.textContent = detail.hidden ? 'פרטים' : 'סגירה';
      tbtn.setAttribute('aria-expanded', detail.hidden ? 'false' : 'true');
    });
    top.appendChild(tbtn);

    if (answerable) {
      var acts = el('div', 'acts');
      var ap = el('button', 'ap', 'אישור');
      var dr = el('button', 'dr', 'דחייה');
      ap.type = 'button'; dr.type = 'button';
      function paint() {
        ap.setAttribute('aria-pressed', marks[it.id] === 'approve' ? 'true' : 'false');
        dr.setAttribute('aria-pressed', marks[it.id] === 'drop' ? 'true' : 'false');
      }
      function setMark(v) {
        marks[it.id] = marks[it.id] === v ? null : v;
        paint(); save(); updateCounts();
      }
      ap.addEventListener('click', function () { setMark('approve'); });
      dr.addEventListener('click', function () { setMark('drop'); });
      paint();
      acts.appendChild(ap); acts.appendChild(dr);
      card.appendChild(acts);
    }
    return card;
  }

  function tally() {
    var a = 0, d = 0, u = 0;
    allItems().forEach(function (it) {
      var m = marks[it.id];
      if (m === 'approve') a++; else if (m === 'drop') d++; else u++;
    });
    return { a: a, d: d, u: u };
  }
  function updateCounts() {
    if (!countsEl) return;
    var t = tally();
    countsEl.textContent = 'אושרו ' + t.a + ' · נדחו ' + t.d + ' · לא סומנו ' + t.u;
  }

  // ── send ───────────────────────────────────────────────────────────
  function onSend() {
    if (sending) return;
    var t = tally();
    if (t.u > 0) {
      var q = t.u === 1 ? 'פריט אחד לא סומן ויחזור בסבב הבא. לשלוח?'
        : t.u + ' פריטים לא סומנו ויחזרו בסבב הבא. לשלוח?';
      try { tg.showConfirm(q, function (ok) { if (ok) doSend(); }); }
      catch (e) { if (window.confirm(q)) doSend(); }
    } else doSend();
  }

  function doSend() {
    if (sending) return;
    sending = true;
    sendBtn.disabled = true;
    sendBtn.textContent = 'שולח…';
    var answers = {};
    allItems().forEach(function (it) {
      answers[it.id] = { status: marks[it.id] || 'defer', comment: (comments[it.id] || '').trim() };
    });
    post('/api/round_answer', { answers: answers, announcement: announcement })
      .then(function (res) {
        var code = res.body && res.body.reason;
        if (res.status === 200 && res.body && res.body.ok) { success(res.body, t0()); return; }
        sending = false;
        sendBtn.disabled = false; sendBtn.textContent = 'שליחה';
        if (res.status === 409) { reloadReadOnly(); return; }
        if (res.status === 410) { expiredNow(); return; }
        setBanner(isInternal(res) ? reasonText('internal') : (commonError(res) || reasonText(code)), true);
        window.scrollTo(0, 0);
      }, function () {
        sending = false;
        sendBtn.disabled = false; sendBtn.textContent = 'שליחה';
        setBanner('אין חיבור כרגע. הבחירות נשמרו - אפשר לנסות שוב.', true);
        window.scrollTo(0, 0);
      });
  }
  function t0() { return tally(); }

  function success(body, t) {
    clearSaved();
    var a = typeof body.approved === 'number' ? body.approved : t.a;
    var d = typeof body.dropped === 'number' ? body.dropped : t.d;
    var u = typeof body.deferred === 'number' ? body.deferred : t.u;
    var box = el('div', 'done', 'התקבל ✔︎');
    box.appendChild(el('div', '', 'אושרו ' + a + ' · נדחו ' + d + ' · יחזרו בסבב הבא ' + u));
    show(box);
    setTimeout(function () { try { tg.close(); } catch (e) {} }, 1500);
  }

  function reloadReadOnly() {
    post('/api/round_view', {}).then(function (res) {
      if (res.status === 200 && res.body && res.body.ok) {
        data = res.body;
        clearSaved();
        render(false, 'הסבב כבר נענה. אפשר רק לצפות.', false);
      } else if (isInternal(res)) networkFailure(reloadReadOnly, reasonText('internal'));
      else oneLine(commonError(res) || reasonText(res.body.reason), 'err');
    }, function () { networkFailure(reloadReadOnly); });
  }
  function expiredNow() {
    data.round.answerable = false;
    data.round.status = 'awaiting_approval';
    allItems().forEach(function (it) { it.choice = null; it.comment = ''; });
    render(false, 'פג תוקף · שום דבר לא השתנה', true);
  }

  load();
})();
