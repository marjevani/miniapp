// fb-classifier Mini App — Phase 6 manual-send + Phase 9 reject-reason.
//
// TWO MODES, selected by the start_param suffix:
//   <tenant>_<id>          → manual-send (Phase 6)
//   <tenant>_<id>_reason   → reject-reason form (Phase 9, 2026-06-06)
//
// ── Manual-send (Phase 6) O2 architecture ──────────────────────────
//   In Telegram Android WebView the async Clipboard API is blocked
//   (missing RESOURCE_CLIPBOARD_WRITE grant). The sync
//   document.execCommand('copy') path works because it only needs a
//   Chromium "transient activation" from a real in-page <button> click
//   (MainButton's postMessage tap does NOT create that activation).
//   So: draft is a visible <textarea>, primary action is an in-page
//   <button>; its click handler runs copy + openLink synchronously inside
//   the gesture, then a keepalive fetch (manual_send) and closes once it
//   settles (sendBeacon-at-close was dropped on Telegram Desktop — 2026-06-14).
//
// ── Reject-reason (Phase 9, extended Phase 10 2026-07-01) ──────────
//   A simple form: radio category + free-text textarea + submit. Not
//   time-critical (no clipboard gesture constraint), so submit uses
//   fetch() with a VISIBLE success/error result. POSTs to
//   /api/reject_reason.
//   Phase 10: the ❌ דחה - שגוי (wrong-match) draft button opens this
//   form on a PENDING draft — submitting COMMITS the reject there
//   (pending → rejected + code + text). It still serves the Phase-9
//   annotate case (an already-rejected row from an old keyboard).
//   operator_choice ("לא בעיה במערכת") is no longer a category here —
//   it's the dedicated 👍 דחה - תקין button (committed via callback).
//
// SEC-24: this file is loaded via <script src> so the CSP can drop
// `script-src 'unsafe-inline'`. All user text goes through
// textContent / textarea.value / createElement — never innerHTML.

(function () {
  'use strict';

  // ── Safe DOM helpers (SEC-24) ──────────────────────────────────────
  function clearChildren(el) { while (el.firstChild) el.removeChild(el.firstChild); }
  function makeEl(tag, attrs, textContent) {
    const e = document.createElement(tag);
    if (attrs) {
      for (const k in attrs) {
        if (k === 'className') e.className = attrs[k];
        else if (k === 'style') { for (const sk in attrs.style) e.style[sk] = attrs.style[sk]; }
        else e.setAttribute(k, attrs[k]);
      }
    }
    if (textContent !== undefined) e.textContent = String(textContent);
    return e;
  }
  function showError(msg) {
    clearChildren(document.body);
    const box = makeEl('div', { className: 'err-box' });
    String(msg).split('\n').forEach(function (line, i) {
      if (i > 0) box.appendChild(makeEl('br'));
      box.appendChild(document.createTextNode(line));
    });
    document.body.appendChild(box);
  }

  // ── SDK guard ──────────────────────────────────────────────────────
  const tg = window.Telegram && window.Telegram.WebApp;
  if (!tg) {
    showError('דף זה נועד להיפתח דרך טלגרם.\nאפשר לחזור להתראה וללחוץ על הכפתור.');
    return;
  }

  // ── Resolve approval context + MODE ────────────────────────────────
  // start_param: <tenant>_<id> (send) or <tenant>_<id>_reason (reason).
  let tenant = '', approvalId = '', mode = 'send';
  const startParam = (tg.initDataUnsafe && tg.initDataUnsafe.start_param) || '';
  if (startParam) {
    const m = startParam.match(/^([a-z0-9-]+)_(\d+)(?:_([a-z]+))?$/);
    if (m) { tenant = m[1]; approvalId = m[2]; if (m[3]) mode = m[3]; }
  }
  if (!tenant || !approvalId) {
    const qs = new URLSearchParams(window.location.search);
    tenant = qs.get('tenant') || '';
    approvalId = qs.get('id') || '';
    if (qs.get('mode2')) mode = qs.get('mode2');  // legacy/test override
  }
  if (!tenant || !approvalId) {
    showError('בקישור חסרים פרטי ההתראה.\nאפשר לחזור להתראה ולפתוח אותה מחדש.');
    return;
  }

  // ── API base URL ──────────────────────────────────────────────────
  const apiMeta = document.querySelector('meta[name=miniapp-api-url]');
  const apiUrl = apiMeta ? apiMeta.content.trim() : '';
  if (!apiUrl) { showError('תצורה חסרה (api-url). פנה למפתח.'); return; }

  // ── Telegram chrome (shared) ───────────────────────────────────────
  tg.ready();
  function syncBottomOffset() {
    const layoutVH = document.documentElement.clientHeight || window.innerHeight || 0;
    const tgVH = tg.viewportStableHeight || tg.viewportHeight || layoutVH;
    document.documentElement.style.setProperty('--tg-bottom-offset', Math.max(0, layoutVH - tgVH) + 'px');
  }
  syncBottomOffset();
  try { tg.onEvent('viewportChanged', syncBottomOffset); } catch (e) {}
  window.addEventListener('resize', syncBottomOffset);
  tg.BackButton.show();
  // A mode may set `backGuard` (2026-10-30, editable send sheet): it returns
  // true when it took over the tap (e.g. to confirm discarding an edit).
  let backGuard = null;
  tg.BackButton.onClick(function () {
    if (backGuard && backGuard()) return;
    tg.close();
  });
  tg.MainButton.hide();

  // Manual-send (send mode) opens COMPACT (half-height) — no expand(), the
  // lighter sheet is the intended UX. Best-effort: call disableVerticalSwipes()
  // to block the swipe-down minimize. It was verified INEFFECTIVE on a compact
  // sheet on iOS (2026-07-03) but is kept because it MAY work on Android, and
  // it's a harmless no-op where unsupported (version-guarded). It can't block
  // the tap-outside/backdrop minimize regardless (no Telegram API for that), so
  // a compact sheet stays minimizable — accepted, since a minimize is harmless
  // (doesn't close; owner can still send on restore) and the short claim TTL
  // (db.CLAIM_TTL_SECONDS) auto-releases any stray lock. Full-screen is the only
  // truly minimize-proof mode; operator chose compact. reason/edit expand().
  //
  // 🌐 (`_browser`, 2026-10-15) runs the SAME send sheet and must behave the
  // same (operator 2026-10-30: the two buttons "operate differently"). It was
  // missing here, so on 🌐 a drag or a scroll in the expanded edit sheet pulled
  // the whole sheet down while 📤 stayed put. The ONLY intended difference
  // between the two is server-side: 🌐 gets a permalink that opens in the
  // browser instead of the Facebook app (`_browser_open_url`).
  if (mode === 'send' || mode === 'browser' || mode === 'weekly') {
    try {
      if (tg.isVersionAtLeast && tg.isVersionAtLeast('7.7') && tg.disableVerticalSwipes) {
        tg.disableVerticalSwipes();
      }
    } catch (e) { console.warn('send swipe-disable failed (non-fatal):', e); }
  }

  // ── Shared auth body ───────────────────────────────────────────────
  function authBody(extra) {
    const b = { id: parseInt(approvalId, 10), tenant: tenant, _auth: tg.initData || '' };
    if (extra) for (const k in extra) b[k] = extra[k];
    return b;
  }

  // ── draft_view loader (stage 2) ────────────────────────────────────
  // 8 s limit + ONE automatic retry (MiniLoad, early.js); the early request
  // started before Telegram's SDK loaded is reused. draft_view is a read plus
  // an idempotent claim, so it may be retried (every mode, the WhatsApp edit
  // too); SUBMITS are never retried. The skeleton (body.loading) ends when
  // the answer, or the final failure, arrives.
  const OFFLINE_TEXT = 'אין כרגע חיבור. אפשר לנסות שוב מאוחר יותר.';  // W14
  // Telegram Web A shows the page only after it hears web_app_ready; on a fast
  // (cached) load the first ready() can land before Web A listens, leaving the
  // page invisible (found in the Simulator, 2026-12-06). ready() is idempotent,
  // so say it again once the draft is in and at window load.
  function sayReady() { try { tg.ready(); } catch (e) {} }
  window.addEventListener('load', sayReady);
  function endLoading() { document.body.classList.remove('loading'); sayReady(); }
  function loadDraft() {
    return window.MiniLoad.draftView(apiUrl, authBody())
      .then(function (x) { endLoading(); return x; },
            function (e) { endLoading(); throw e; });
  }
  // W04: the colleague's first name when the backend sent one (textContent
  // / .value only, never innerHTML).
  function holderText(body, fallback) {
    var n = body && typeof body.locked_by_name === 'string' ? body.locked_by_name.trim().slice(0, 30) : '';
    return n ? 'ההתראה פתוחה עכשיו אצל ' + n + '. אפשר לנסות שוב בעוד כדקה.' : fallback;
  }

  // D29: the alert number is the last line of every sheet (it is no longer on
  // the card). Not for the demonstration (id 0) and not for the weekly post
  // (a promo id is a timestamp, not an alert number).
  const PROMO_ID_BASE = 1000000000;
  function isWeeklyId() { return mode === 'weekly' || parseInt(approvalId, 10) >= PROMO_ID_BASE; }
  (function showAlertId() {
    const el = document.getElementById('alert-id');
    if (!el || approvalId === '0' || isWeeklyId()) return;
    el.textContent = 'התראה ' + parseInt(approvalId, 10);
    el.hidden = false;
  })();

  // ── Per-person choices (D03): Telegram CloudStorage, falling back to
  // localStorage. Keys are prefixed `leader_`. ───────────────────────────
  function prefGet(key) {
    return new Promise(function (resolve) {
      var done = false;
      function fin(v) { if (done) return; done = true; resolve(v === undefined ? null : v); }
      function local() { try { return localStorage.getItem(key); } catch (e) { return null; } }
      try {
        if (tg.CloudStorage && tg.isVersionAtLeast && tg.isVersionAtLeast('6.9')) {
          tg.CloudStorage.getItem(key, function (err, v) { fin(!err && v ? v : local()); });
          setTimeout(function () { fin(local()); }, 1500);
          return;
        }
      } catch (e) {}
      fin(local());
    });
  }
  function prefSet(key, value) {
    try { localStorage.setItem(key, value); } catch (e) {}
    try {
      if (tg.CloudStorage && tg.isVersionAtLeast && tg.isVersionAtLeast('6.9')) {
        tg.CloudStorage.setItem(key, value, function () {});
      }
    } catch (e) {}
  }
  const NO_UL = '#no_universal_links';
  function isFbUrl(u) { return /^https:\/\/(www\.|m\.)?facebook\.com\//.test(u || ''); }
  // The link mark that keeps Facebook in the browser; the backend adds it for
  // an old `_browser` link, the page adds or removes it for the person's choice.
  function withBrowserChoice(u, on) {
    if (!isFbUrl(u)) return u;
    var hasMark = u.slice(-NO_UL.length) === NO_UL;
    if (on) return (hasMark || u.indexOf('#') !== -1) ? u : u + NO_UL;
    return hasMark ? u.slice(0, -NO_UL.length) : u;
  }

  // ── Dispatch by mode ───────────────────────────────────────────────
  if (mode === 'reason') { initReasonMode(); }
  else if (mode === 'edit') { initEditMode(); }
  else if (mode === 'send' || mode === 'browser' || mode === 'weekly') { initSendMode(); }
  else {
    // An unknown start-param mode (e.g. a retired `_waedit`) must never fall
    // through to send mode.
    console.warn('unknown mode:', mode);
    showError('הקישור הזה אינו תקף עוד.\nחזרו להתראה ופתחו אותה מחדש.');
  }


  // ═══════════════════════════════════════════════════════════════════
  // MANUAL-SEND MODE (Phase 6) — preserved verbatim from the O2 design.
  // ═══════════════════════════════════════════════════════════════════
  // F8 (2026-12-05): a refusal is shown as a plain sentence, never as a code.
  // The code still goes to the console for debugging.
  function reasonText(code) {
    console.warn('refused:', code);
    switch (code) {
      case 'no_such_approval': case 'not_found': case 'no_such_promo':
        return 'ההתראה הזו כבר לא זמינה.';
      case 'already_handled': case 'already_decided':
        return 'ההתראה כבר טופלה.';
      case 'locked_by_other': case 'edit_in_progress':
        return 'מישהו אחר מטפל בהתראה כרגע.';
      case 'invalid_init_data':
        return 'פג תוקף החלון. סגרו ופתחו שוב מהכפתור בטלגרם.';
      case 'user_not_authorized':
        return 'הגישה פתוחה לחברי הקבוצה. הצטרפתם עכשיו? נסו שוב בעוד דקה.';  // W03
      case 'membership_unavailable': return 'אפשר לנסות שוב מאוחר יותר.';  // W14
      case 'too_long': return 'הטקסט ארוך מדי.';
      case 'empty': case 'invalid_text': return 'הטקסט ריק.';
      case 'cap': return 'הגעתם למכסת השליחה היומית.';
      default: return 'משהו השתבש אצלנו. סגרו ופתחו שוב את ההתראה.';
    }
  }

  function initSendMode() {
    document.getElementById('send-form').hidden = false;
    document.getElementById('reason-form').hidden = true;

    const card = document.getElementById('draft-card');
    const ta = document.getElementById('draft-text-display');
    const btn = document.getElementById('send-btn');
    const hint = document.getElementById('draft-hint');
    const resetBtn = document.getElementById('draft-reset');
    const weekly = isWeeklyId();
    // W13: the weekly post opens the group, not a post.
    // Stage 5A (D31): a WhatsApp card's page has the group's words too.
    const GROUP_LABEL = 'העתקה ומעבר לקבוצה';
    let SEND_LABEL = weekly ? GROUP_LABEL : btn.textContent;
    btn.textContent = SEND_LABEL;
    let EDITED_LABEL = SEND_LABEL;  // the button keeps its words while editing
    let waSource = false;           // set from draft_view `source: "whatsapp"`
    let waOpenUrl = null;           // where a WhatsApp send goes after the copy
    let waClose = false;            // after a t.me open the button only closes this page
    const waIsTme = function () { return !!waOpenUrl && /^https:\/\/t\.me\//.test(waOpenUrl); };
    const WA_COPIED = 'התגובה הועתקה. עכשיו עונים בקבוצת הוואטסאפ.';  // W11
    const browserRow = document.getElementById('browser-row');
    const browserToggle = document.getElementById('browser-toggle');
    const cardLabel = card.querySelector('.card-label');
    // Remembered per group, and apart for the weekly post (owner 2026-12-06): a
    // choice made on a draft must not switch it on in another group or on the
    // weekly post. The server's `browser_button` is the default: on for BYD's
    // drafts and, since 2026-12-10, for BYD's weekly post too.
    const BROWSER_KEY = 'leader_browser_' + tenant + (weekly ? '_weekly' : '');
    let browserOn = (mode === 'browser');  // an old `_browser` link opens with it on
    let isDemo = false;
    const DEMO_MARK = '🧪 (הדגמה)';
    const DEMO_NOTICE = 'זו הדגמה. הכפתור מעתיק את התגובה, והפוסט לא נפתח.';
    const demoDone = 'זו הדגמה: התגובה מוכנה להדבקה, והפוסט לא נפתח. בהתראה אמיתית הוא נפתח בפייסבוק, ושם מדביקים ומפרסמים.';
    // Stage 5: the WhatsApp practice card's own sentences (nothing opens either).
    const DEMO_NOTICE_WA = 'זו הדגמה. הכפתור מעתיק את התגובה, והקבוצה לא נפתחת.';
    const demoDoneWa = 'זו הדגמה: התגובה מוכנה להדבקה, והקבוצה לא נפתחת. בהתראה אמיתית נפתחת קבוצת הוואטסאפ, ושם מדביקים ושולחים.';
    const prefP = (mode === 'browser') ? Promise.resolve(null) : prefGet(BROWSER_KEY);
    if (weekly && cardLabel) cardLabel.textContent = 'הפוסט השבועי';
    const WEEKLY_NOTICE = 'אחרי ההעתקה הקבוצה נפתחת בפייסבוק. שם יוצרים פוסט חדש, מדביקים ומפרסמים.';
    const WEEKLY_HANDLED = 'ייתכן שכבר פורסם.';

    // The row under the button (MA-12): iPhone only (the link mark is an iOS
    // thing), for an FB link, never for the demonstration. Remembered per
    // person and group (BROWSER_KEY), not for an old `_browser` link. Until the
    // person changes it, the server's `browser_button` default decides. The default is applied FIRST, so a send
    // tapped before the stored choice has loaded uses it, not `false`.
    function setupBrowserRow(body) {
      const plat = String(tg.platform || '');
      if (mode !== 'browser') browserOn = (body.browser_button === true);
      if (isDemo || !isFbUrl(fbUrl) || plat !== 'ios') return Promise.resolve();
      return prefP.then(function (v) {
        if (mode !== 'browser') {
          if (v === '1') browserOn = true;
          else if (v === '0') browserOn = false;
        }
        browserToggle.checked = browserOn;
        browserRow.hidden = false;
      });
    }
    browserToggle.addEventListener('change', function () {
      browserOn = browserToggle.checked;
      if (mode !== 'browser') prefSet(BROWSER_KEY, browserOn ? '1' : '0');
    });
    let fbUrl = '';
    let isHandled = false;

    // ── Editable sheet (2026-10-30, docs/MANUAL_SEND_EDIT_PLAN.md) ────────
    // Only when draft_view says `editable` (server-side preview gate). The box
    // is editable from the start: no extra tap. The first tap into the text
    // expands the sheet and moves the send button into the flow under the card
    // (body.editing) so the keyboard can't hide it. Otherwise this mode behaves
    // exactly as before.
    let editable = false;
    let editing = false;     // body.editing applied (stays until close)
    let copying = false;     // the send gesture's own focus() is not an edit
    let loadedDraft = '';
    let heartbeat = null;
    const openedAt = Date.now();
    // initData expires 300 s after open (INIT_DATA_MAX_AGE_S): a POST after
    // that is refused, so the send would never be recorded. Stop short of it.
    const SESSION_MS = 240 * 1000;
    const storeKey = 'fbc_edit_' + tenant + '_' + approvalId;

    function isChanged() {
      return editable && ta.value.trim() !== loadedDraft.trim();
    }
    function setClosingGuard(on) {
      try {
        if (!(tg.isVersionAtLeast && tg.isVersionAtLeast('6.2'))) return;
        if (on) tg.enableClosingConfirmation(); else tg.disableClosingConfirmation();
      } catch (e) {}
    }
    function saveLocal() {
      try {
        localStorage.setItem(storeKey, JSON.stringify(
          { text: ta.value, base: loadedDraft, at: Date.now() }));
      } catch (e) {}
    }
    function clearLocal() { try { localStorage.removeItem(storeKey); } catch (e) {} }
    function loadLocal() {
      try {
        const v = JSON.parse(localStorage.getItem(storeKey) || 'null');
        if (v && v.base === loadedDraft && typeof v.text === 'string'
            && Date.now() - (v.at || 0) < 24 * 3600 * 1000) return v.text;
      } catch (e) {}
      return null;
    }
    function refreshEditState() {
      if (!editable || isHandled) return;
      const changed = isChanged();
      resetBtn.hidden = !changed;
      if (!ta.value.trim()) {
        btn.disabled = true;
        btn.textContent = 'הטקסט ריק';
      } else {
        btn.disabled = false;
        btn.textContent = changed ? EDITED_LABEL : SEND_LABEL;
      }
      setClosingGuard(changed);
      if (changed) saveLocal(); else clearLocal();
    }


    function lockSheet(message) {
      isHandled = true;
      ta.readOnly = true;
      resetBtn.hidden = true;
      btn.style.display = 'none';
      browserRow.hidden = true;  // no button to tap, no choice to make
      hint.hidden = false;
      hint.className = 'hint warn';
      hint.textContent = message;
      setClosingGuard(false);
      stopHeartbeat();
    }

    // The claim on this draft (db.CLAIM_TTL_SECONDS = 60) is what stops a
    // second operator from sending it too. Editing can take longer than that,
    // so re-open the draft every 25 s while editing — draft_view re-claims for
    // the same operator. Stops at the session limit.
    // Review fix (2026-10-30): the heartbeat starts as soon as an editable
    // draft loads, not at the first tap — reading before typing used to let
    // the 60 s claim lapse — and beats at once when the sheet comes back from
    // the background (iOS pauses timers while it is minimized).
    function beat() {
      if (!heartbeat) return;
      if (isHandled || Date.now() - openedAt > SESSION_MS) { stopHeartbeat(); return; }
      fetch(apiUrl + '/api/draft_view', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify(authBody()),
      })
      .then(function (r) { return r.json(); })
      .then(function (b) {
        if (isHandled) return;
        if (b && b.locked_by_other) lockSheet('🔒 הטיוטה עברה למפעיל אחר — לא לשלוח');
        else if (b && b.already_handled) lockSheet('⚠ הטיוטה כבר טופלה (' + (b.decision || '?') + ')');
      })
      .catch(function () {});  // a blip: the next beat retries
    }
    function startHeartbeat() {
      if (heartbeat || approvalId === '0') return;  // the demo holds no claim
      heartbeat = setInterval(beat, 25 * 1000);
    }
    function stopHeartbeat() { if (heartbeat) { clearInterval(heartbeat); heartbeat = null; } }
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') beat();
    });
    try { tg.onEvent('activated', beat); } catch (e) {}

    // Edit mode = ONE instant layout, set in the tap's own frame, that the
    // keyboard does not change afterwards (operator 2026-10-30: "simple, super
    // fast, responsive").
    //
    // What Telegram does (measured from the operator's iPhone recordings): it
    // expands the sheet, the keyboard rises OVER the page, and ~0.3 s after
    // the keyboard lands Telegram SHRINKS the page to the space above it. Any
    // layout in viewport units (vh) therefore jumps at that moment; any layout
    // that waits for the keyboard is late. So the box gets a height in PIXELS,
    // computed for the page height that holds once the keyboard is up
    // ("keyboard-up height"): the box and the button then sit above the
    // keyboard before AND after Telegram's shrink, and nothing moves.
    //
    // The keyboard-up height is remembered per device (localStorage) from the
    // first real measurement; until then it is estimated from the screen
    // height, and the first open on a new device may make ONE instant
    // correction when the measurement arrives. Closing the keyboard changes
    // nothing either (the box keeps its height; space opens below it).
    const KB_KEY = 'fbc_kbup_h_' + (window.screen ? screen.height : 0);
    // keyboard-up page height / screen height. Measured on the operator's
    // iPhone (874pt screen): page 132..546pt = 414pt = 0.474. Rounded DOWN so a
    // first open errs toward a slightly smaller box, never a button under the
    // keyboard (the learned value then corrects it, if off by more than 6px).
    const KB_ESTIMATE = 0.47;
    const MIN_EDIT_PX = 96;
    let kbUpHeight = 0;         // the keyboard-up height the box is sized for
    let tallest = window.innerHeight || 0;
    function rememberedKbUpHeight() {
      try {
        const v = parseInt(localStorage.getItem(KB_KEY) || '', 10);
        if (v > 200) return v;
      } catch (e) {}
      return Math.round(((window.screen && screen.height) || 800) * KB_ESTIMATE);
    }
    function sizeBox(pageHeight) {
      kbUpHeight = pageHeight;
      // Everything below the box's top edge, in page pixels: the card's
      // bottom padding, the gap, the button, and a margin above the keyboard.
      const below = (card.getBoundingClientRect().bottom - ta.getBoundingClientRect().bottom)
                    + 4 + btn.offsetHeight + 12
                    + (browserRow.hidden ? 0 : browserRow.offsetHeight + 4);
      const top = ta.getBoundingClientRect().top + (window.scrollY || 0);
      ta.style.height = Math.max(MIN_EDIT_PX, Math.floor(pageHeight - top - below)) + 'px';
    }
    window.addEventListener('resize', function () {
      const h = window.innerHeight || 0;
      if (h > tallest) tallest = h;
      if (!editing || isHandled) return;
      // A page clearly shorter than its tallest = the keyboard is up. Learn
      // its real height; re-size only if the estimate was off (first open).
      if (h < tallest - 150) {
        try { localStorage.setItem(KB_KEY, String(h)); } catch (e) {}
        if (Math.abs(h - kbUpHeight) > 6) sizeBox(h);
      }
    });

    function enterEditing() {
      if (editing) return;
      editing = true;
      document.body.classList.add('editing');
      hint.hidden = true;  // the box is in use: give its line to the text
      sizeBox(rememberedKbUpHeight());  // same frame as the class: no jump
      try { tg.expand(); } catch (e) {}
      startHeartbeat();
    }

    ta.addEventListener('focus', function () {
      if (!editable || copying || isHandled) return;
      enterEditing();
    });
    ta.addEventListener('input', refreshEditState);
    resetBtn.addEventListener('click', function () {
      ta.value = loadedDraft;
      refreshEditState();
    });
    backGuard = function () {
      if (!isChanged() || isHandled) return false;
      try {
        if (tg.isVersionAtLeast && tg.isVersionAtLeast('6.2') && tg.showConfirm) {
          tg.showConfirm('לצאת בלי לשלוח? הנוסח הערוך יישמר לפתיחה הבאה.', function (ok) {
            if (ok) { setClosingGuard(false); tg.close(); }
          });
          return true;
        }
      } catch (e) {}
      return false;
    };

    loadDraft()
    .then(function (x) {
      const status = x.status, body = x.body;
      if (status !== 200 || !body.ok) {
        ta.value = (body && body.reason === 'locked_by_other') ? holderText(body, reasonText('locked_by_other')) : reasonText((body && body.reason) || 'unknown_error');
        btn.style.display = 'none';
        return;
      }
      isDemo = body.demo === true || approvalId === '0';
      ta.value = body.draft || '';
      if (isDemo && ta.value.indexOf(DEMO_MARK) !== 0) ta.value = DEMO_MARK + ' ' + ta.value;  // S03/W19
      fbUrl = body.fb_url || '';
      if (body.source === 'whatsapp') {
        // Stage 5A: same copy screen, no browser row; after the copy the group
        // screen (open_url, possibly null) opens instead of a post.
        waSource = true;
        waOpenUrl = body.open_url || null;
        fbUrl = '';
        SEND_LABEL = GROUP_LABEL; EDITED_LABEL = GROUP_LABEL;
        btn.textContent = SEND_LABEL;
      }
      // Multi-operator lock (v18, 2026-07-03): another operator opened this
      // draft first and owns it. Don't reveal a copyable draft or a send
      // button — that's how a duplicate FB comment would happen.
      if (body.locked_by_other) {
        ta.value = holderText(body, '🔒 הטיוטה מטופלת כרגע על ידי מפעיל אחר');
        isHandled = true;
        btn.style.display = 'none';
        return;
      }
      if (body.already_handled) {
        lockSheet(weekly ? WEEKLY_HANDLED : reasonText('already_handled'));  // W13
        return;
      }
      if (body.editable === true) {
        editable = true;
        loadedDraft = ta.value;  // includes the demonstration prefix: the demo opens unedited
        ta.readOnly = false;
        card.classList.add('editable');
        // s4: the caption says it can be edited (no masculine hint line).
        if (!weekly && cardLabel) cardLabel.textContent = 'טיוטת תגובה · אפשר לערוך כאן';
        hint.hidden = true;
        // An edit left behind by an earlier open (expired window, back out):
        // bring it back.
        const kept = loadLocal();
        if (kept !== null && kept.trim() !== loadedDraft.trim()) {
          ta.value = kept;
          hint.hidden = false;
          hint.textContent = 'זו העריכה שלכם מהפעם הקודמת.';
        }
        refreshEditState();
        startHeartbeat();
      } else {
        btn.disabled = false;
      }
      // Sentences under the box: the demonstration's (W19) and the weekly
      // post's (W13) own; the editable hint keeps its line otherwise.
      if (isDemo) { hint.hidden = false; hint.className = 'hint'; hint.textContent = waSource ? DEMO_NOTICE_WA : DEMO_NOTICE; }
      else if (weekly) { hint.hidden = false; hint.className = 'hint'; hint.textContent = WEEKLY_NOTICE; }
      return setupBrowserRow(body);
    })
    .catch(function (e) {
      console.warn('draft_view fetch failed:', e);
      ta.value = OFFLINE_TEXT;
      btn.style.display = 'none';
    });

    btn.addEventListener('click', function () {
      if (waClose) { tg.close(); return; }   // the `סגירה` key after the group opened
      if (isHandled || btn.disabled) return;
      if (editable && !ta.value.trim()) return;
      // Past the initData window the commit would be refused after the copy:
      // keep the text and ask for a fresh open instead of a send that is
      // never recorded.
      if (editable && Date.now() - openedAt > SESSION_MS) {
        if (isChanged()) saveLocal();
        setClosingGuard(false);
        lockSheet('⏱ החלון פתוח יותר מדי זמן. סגרו ופתחו שוב מהכפתור בטלגרם'
                  + (isChanged() ? ' — הנוסח שערכת יחכה שם.' : '.'));
        return;
      }
      const changed = isChanged();
      btn.disabled = true;
      btn.textContent = '⏳ מעתיק…';
      let copied = false;
      try {
        // Read-only for the copy: focus()+select() on an editable box would
        // raise the keyboard again (a read-only box is the proven copy path).
        copying = true;
        if (editable) ta.readOnly = true;
        ta.focus(); ta.select(); ta.setSelectionRange(0, ta.value.length);
        copied = document.execCommand('copy');
        if (editable) ta.blur();
      } catch (e) { console.warn('execCommand threw:', e); }
      copying = false;
      // Open FB NOW, inside the click gesture (Desktop blocks openLink after
      // an await); only when the copy worked — otherwise the operator pastes
      // manually from the textarea.
      if (copied && isDemo) {
        // Demonstration: copies, opens nothing, never closes. The record POST
        // is still sent ONCE (no retry, answer ignored): the backend stores
        // nothing for id 0 but folds the demonstration card in Telegram.
        try {
          fetch(apiUrl + '/api/manual_send', {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain' },
            body: JSON.stringify(authBody(changed ? { edited_text: ta.value.trim() } : undefined)),
            keepalive: true,
          }).catch(function (e) { console.warn('demo manual_send POST failed:', e); });
        } catch (e) { console.warn('demo manual_send threw:', e); }
        copying = false;
        btn.disabled = false;
        btn.textContent = SEND_LABEL;
        hint.hidden = false; hint.className = 'hint'; hint.textContent = waSource ? demoDoneWa : demoDone;
        if (editable) ta.readOnly = false;
        return;
      }
      if (copied) {
        // WhatsApp: the group opens AFTER the record (below), not here.
        if (!waSource) tg.openLink(withBrowserChoice(fbUrl, browserOn), { try_instant_view: false });
        // A non-t.me link opens INSIDE the tap (openLink needs the gesture);
        // a t.me link opens after the record (below), without closing us.
        else if (waOpenUrl && !waIsTme()) {
          try { tg.openLink(waOpenUrl, { try_instant_view: false }); } catch (e) { console.warn('open group failed:', e); }
        }
        btn.textContent = '⏳ שולח…';
      } else {
        btn.textContent = '⚠ ההעתקה לא הצליחה. אפשר לסמן את הטקסט ולהעתיק ידנית';
        btn.style.background = '#dc3545';
        btn.disabled = false;
        if (editable) ta.readOnly = false;  // the box stays editable
      }
      // Commit the manual-send. Was navigator.sendBeacon(...) fired the instant
      // before tg.close() — UNRELIABLE on Telegram Desktop: the POST was dropped
      // on webview teardown (amplified by VPN latency), so the backend never
      // recorded the send and the message never updated (2026-06-14). Fix: a
      // keepalive fetch (survives teardown) + close ONLY after it settles, with
      // a 2.5s fallback so a slow VPN can never hang the view.
      var settled = false;
      function onSettle() {
        if (settled) return;
        settled = true;
        stopHeartbeat();
        if (copied && waSource) {
          // W11: say it. A t.me link then opens the group's `📲 עבור לקבוצה`
          // screen and THIS page stays (closing could cancel the new Mini App;
          // if it shows again it has a `סגירה` key). Otherwise close as before.
          showRecording(WA_COPIED);
          if (waIsTme() && typeof tg.openTelegramLink === 'function') {
            setTimeout(function () {
              try { tg.openTelegramLink(waOpenUrl); } catch (e) { console.warn('open group failed:', e); }
              waClose = true;
              btn.disabled = false;
              btn.textContent = 'סגירה';
            }, 1200);
          } else {
            setTimeout(function () { tg.close(); }, 1200);
          }
        } else if (copied) {
          if (editable) { clearLocal(); setClosingGuard(false); }
          setTimeout(function () { tg.close(); }, 100);
        }
      }
      // Review fix (2026-10-30): read the reply. A refusal (another operator
      // sent it, already handled, expired session) used to close the sheet
      // like a success, so the operator pasted anyway — a duplicate comment.
      // Now it stays open with a blocking warning; the edit is kept. A network
      // failure or no reply within 2.5 s still closes as before.
      function onRefused(reason) {
        if (settled) return;
        settled = true;
        const msg = (reason === 'locked_by_other' || reason === 'edit_in_progress')
          ? '🔒 מפעיל אחר כבר מטפל בטיוטה — אל תדביקו ' + (waSource ? 'בקבוצה' : 'בפייסבוק')
          : reason === 'already_decided'
            ? '⚠ הטיוטה כבר טופלה — אל תדביקו ' + (waSource ? 'בקבוצה' : 'בפייסבוק')
            : '⚠ השליחה לא נרשמה: ' + reasonText(reason);
        lockSheet(msg);
      }
      // The edited text rides along only when the operator changed the draft.
      const extra = changed ? { edited_text: ta.value.trim() } : undefined;
      // F9 (2026-12-05): the record is retried until the server confirms it.
      // Before, a network failure or no reply within 2.5 s closed the sheet as
      // if it worked, and the card stayed yellow, so a colleague could answer
      // the same post. The server treats a repeat as done (already_processed),
      // so retrying is safe. Retries stop inside the signed-session window.
      var attempt = 0, DELAYS = [0, 2000, 4000, 8000];
      function showRecording(text) { hint.hidden = false; hint.className = 'hint'; hint.textContent = text; }
      function giveUp() {
        if (settled) return;
        settled = true;
        stopHeartbeat();
        if (editable) { saveLocal(); }
        lockSheet('⚠ התגובה הועתקה, אבל השליחה לא נרשמה. ההתראה נשארת ממתינה בטלגרם. אפשר לפתוח אותה שוב ולסמן.');
      }
      function record() {
        if (settled) return;
        if (Date.now() - openedAt > SESSION_MS) { giveUp(); return; }
        var ctrl = (typeof AbortController === 'function') ? new AbortController() : null;
        var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 8000);
        fetch(apiUrl + '/api/manual_send', {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain' },
          body: JSON.stringify(authBody(extra)),
          keepalive: true,
          signal: ctrl ? ctrl.signal : undefined,
        })
        .then(function (r) {
          return r.json().then(function (b) { return { status: r.status, body: b || {} }; },
                               function () { return { status: r.status, body: {} }; });
        })
        .then(function (x) {
          clearTimeout(timer);
          if (x.status === 200 && (x.body.ok || x.body.already_processed)) onSettle();
          else if (x.status >= 500) retry();
          else onRefused(x.body.reason || ('http_' + x.status));
        })
        .catch(function (e) { clearTimeout(timer); console.warn('manual_send POST failed:', e); retry(); });
      }
      function retry() {
        if (settled) return;
        attempt += 1;
        if (attempt >= DELAYS.length) { giveUp(); return; }
        if (copied) showRecording('⏳ התגובה הועתקה. רושמים את השליחה…');
        setTimeout(record, DELAYS[attempt]);
      }
      try { record(); } catch (e) { console.warn('manual_send fetch threw:', e); retry(); }
    });
  }


  // ═══════════════════════════════════════════════════════════════════
  // REJECT-REASON MODE (Phase 9, 2026-06-06)
  // ═══════════════════════════════════════════════════════════════════
  function initReasonMode() {
    // 2026-06-06: the reason form has more content than manual-send
    // (radios + textarea + submit), so open EXPANDED (full height)
    // instead of the compact bottom-sheet. This also gives the
    // textarea real room — the cramped compact sheet was likely why
    // typed text wasn't reliably captured. Manual-send stays compact.
    try { tg.expand(); } catch (e) {}

    document.getElementById('send-form').hidden = true;
    const form = document.getElementById('reason-form');
    form.hidden = false;

    // Element refs FIRST (these must exist before the keyboard handlers
    // below reference them — declaring them after would hit the const
    // temporal-dead-zone and abort initReasonMode: empty radios + dead
    // submit, the 2026-06-06 bug).
    const container = document.querySelector('.container');
    const radiosEl = document.getElementById('reason-radios');
    const textEl = document.getElementById('reason-text-input');
    const submitBtn = document.getElementById('reason-submit-btn');
    const radiosCard = document.getElementById('reason-radios-card');
    const postCard = document.getElementById('note-post-card');
    const draftCard = document.getElementById('note-draft-card');
    const noteHint = document.getElementById('reason-hint');
    const textLabel = document.getElementById('reason-text-label');
    // D04 / MA-14 / MA-15: on a CLOSED (rejected) alert this is the note form:
    // the post and the draft read-only, one note box, `שמירה`, no radios. The
    // stored reason code goes back unchanged. On a still-waiting alert (an OLD
    // `❌ דחה - שגוי` key) today's category form stays.
    let noteForm = false;
    let storedCode = '';
    const isDemoNote = (approvalId === '0');
    const DEMO_NOTE_NOTICE = 'זו הדגמה, ולכן שום דבר לא נשמר. בהתראה אמיתית זה מגיע לצוות Leader.';

    // 2026-06-06 (simple static approach): everything is in normal flow.
    // When the keyboard opens, scroll the page up by the keyboard height
    // so the textarea + submit sit just above the keyboard (categories
    // scroll off the top — acceptable per operator). No position:fixed
    // anywhere (that caused a black screen in the WebView).
    function keyboardHeight() {
      const layoutVH = window.innerHeight || document.documentElement.clientHeight || 0;
      const visibleVH = (window.visualViewport && window.visualViewport.height)
                        || tg.viewportHeight || layoutVH;
      return Math.max(0, layoutVH - visibleVH);  // dynamic per device
    }

    function liftAboveKeyboard() {
      const kb = keyboardHeight();
      if (kb <= 0) return;  // keyboard not (yet) reported as covering
      // Give the page enough scrollable room below the submit button…
      if (container) container.style.paddingBottom = (kb + 24) + 'px';
      // …then nudge so the submit's bottom sits just above the keyboard.
      const rect = submitBtn.getBoundingClientRect();
      const target = (window.innerHeight || 0) - kb - 10;
      const delta = rect.bottom - target;
      if (delta > 0) window.scrollBy({ top: delta, behavior: 'smooth' });
    }

    textEl.addEventListener('focus', function () {
      // Wait for the keyboard animation + visualViewport to settle.
      setTimeout(liftAboveKeyboard, 350);
    });
    textEl.addEventListener('blur', function () {
      if (container) container.style.paddingBottom = '16px';
    });
    if (window.visualViewport) {
      // Re-run if the keyboard height changes while typing.
      window.visualViewport.addEventListener('resize', function () {
        if (document.activeElement === textEl) liftAboveKeyboard();
      });
    }

    // Category options. value "" === אחר (stored NULL server-side).
    // 2026-06-06: the authoritative list is served by the backend
    // (draft_view → reason_options, sourced from common.reject_reasons)
    // so adding/renaming a category is a one-file edit server-side and
    // this page picks it up with no JS change. This hardcoded list is
    // only a FALLBACK for an older cached page / a backend that didn't
    // send options.
    let OPTIONS = [
      { value: 'not_a_request',   label: '🙅 לא ביקשו המלצה' },
      { value: 'wrong_product',   label: '📦 המוצר לא מתאים' },
      { value: 'not_appropriate', label: '🚫 לא נכון להמליץ כאן' },
      { value: '',                label: '❓ אחר' },
    ];
    let selected = '';  // default אחר

    function renderRadios() {
      clearChildren(radiosEl);
      OPTIONS.forEach(function (opt) {
        const row = makeEl('label', { className: 'reason-opt' + (opt.value === selected ? ' selected' : '') });
        const radio = makeEl('input', { type: 'radio', name: 'reason' });
        radio.checked = (opt.value === selected);
        radio.addEventListener('change', function () { selected = opt.value; renderRadios(); });
        row.appendChild(radio);
        row.appendChild(makeEl('span', null, opt.label));
        radiosEl.appendChild(row);
      });
    }
    renderRadios();

    // Load current draft + pre-select existing category / free text.
    loadDraft()
    .then(function (x) {
      const body = x.body || {};
      if (x.status !== 200 || !body.ok) {
        submitBtn.disabled = true;
        submitBtn.textContent = holderText(body.reason === 'locked_by_other' ? body : null, reasonText(body.reason || 'error'));
        return;
      }
      // Multi-operator lock (v18, 2026-07-03): another operator owns this
      // draft. A locked row is still 'pending' (soft-lock), so it would pass
      // the ALLOWED check below and wrongly render the form — check it FIRST.
      // (The backend also refuses the commit server-side.)
      if (body.locked_by_other) {
        submitBtn.disabled = true;
        submitBtn.textContent = holderText(body, '🔒 מטופל על ידי מפעיל אחר');
        return;
      }
      // Phase 10 (2026-07-01): the reason form now serves TWO states —
      //   • a PENDING draft (the ❌ דחה - שגוי wrong-match button opens
      //     this form on a live draft; submitting COMMITS the reject), and
      //   • an already-REJECTED draft (Phase-9 back-compat annotate).
      // Any other (terminal) state means it was actioned elsewhere.
      var ALLOWED = ['pending', 'edit_pending', 'edit_review', 'rejected'];
      if (body.decision && ALLOWED.indexOf(body.decision) === -1) {
        submitBtn.disabled = true;
        submitBtn.textContent = reasonText('already_handled');
        return;
      }
      // Backend-driven category list (one source of truth). Falls back
      // to the hardcoded OPTIONS above if the backend didn't send any.
      if (Array.isArray(body.reason_options) && body.reason_options.length) {
        OPTIONS = body.reason_options.map(function (o) {
          return { value: o.code || '', label: o.label };
        });
      }
      if (body.decision === 'rejected') {
        noteForm = true;
        storedCode = body.reject_reason_code || '';
        radiosCard.hidden = true;
        selected = storedCode;
        function fill(card, id, text) {
          if (typeof text !== 'string' || !text.trim()) return;
          document.getElementById(id).value = text;
          card.hidden = false;
        }
        fill(postCard, 'note-post-text', body.post_text);  // needs the backend field post_text
        fill(draftCard, 'note-draft-text', body.draft);
        textLabel.textContent = 'מה לא התאים';
        textEl.placeholder = 'כמה מילים על מה שלא התאים';
        noteHint.textContent = (isDemoNote || body.demo === true) ? DEMO_NOTE_NOTICE
          : 'כל הקבוצה רואה את ההערה, והיא מגיעה לצוות Leader.';
        noteHint.hidden = false;
        submitBtn.textContent = 'שמירה';
      } else {
        radiosCard.hidden = false;
        if (body.reject_reason_code) { selected = body.reject_reason_code; }
        renderRadios();
      }
      if (body.reject_reason_text) { textEl.value = body.reject_reason_text; }
      // Phase 10 (2026-07-01): jump STRAIGHT into the free-text box so the
      // phone keyboard opens and the operator can type immediately (the
      // category radios stay tappable above; the 'focus' handler lifts the
      // box above the keyboard). Programmatic focus is allowed here because
      // the Mini App itself was opened by a user tap. Small delay lets the
      // WebView finish expanding before we focus.
      setTimeout(function () { try { textEl.focus(); } catch (e) {} }, 300);
    })
    .catch(function (e) {
      console.warn('draft_view (reason) failed:', e);
      submitBtn.disabled = true;
      submitBtn.textContent = 'שגיאת רשת. אפשר לנסות שוב מאוחר יותר.';
    });

    submitBtn.addEventListener('click', function () {
      if (submitBtn.disabled) return;
      submitBtn.disabled = true;
      submitBtn.textContent = '⏳ שומר…';
      fetch(apiUrl + '/api/reject_reason', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify(authBody(noteForm
          // the note form sends the text only: the server keeps whatever code the row has now
          ? { note_only: true, reason_text: textEl.value || '' }
          : { reason_code: selected, reason_text: textEl.value || '' })),
      })
      .then(function (r) { return r.json().then(function (j) { return { status: r.status, body: j }; }); })
      .then(function (x) {
        const body = x.body || {};
        if (x.status === 200 && body.ok) {
          // demo: the hint above already says nothing is saved; the button only marks the demonstration
          submitBtn.textContent = (isDemoNote || body.demo === true) ? '🧪 הדגמה'
            : (noteForm ? '✓ נשמר' : '✓ נסגר ונשמר');
          submitBtn.style.background = '#28a745';
          setTimeout(function () { tg.close(); }, (isDemoNote || body.demo === true) ? 4000 : 250);  // the demonstration sentence needs time to be read
        } else {
          submitBtn.textContent = '⚠ ' + reasonText(body.reason || ('http_' + x.status));
          submitBtn.style.background = '#dc3545';
          submitBtn.disabled = false;
        }
      })
      .catch(function (e) {
        console.warn('reject_reason submit failed:', e);
        submitBtn.textContent = '⚠ אין כרגע חיבור ל-Leader. אפשר לנסות שוב';
        submitBtn.style.background = '#dc3545';
        submitBtn.disabled = false;
      });
    });
  }

  // ═══════════════════════════════════════════════════════════════════
  // EDIT MODE (2026-06-07) — edit the draft text in a box + Send. Replaces
  // the reply→confirm flow with one Mini App interaction. start_param
  // suffix `_edit`.
  // ═══════════════════════════════════════════════════════════════════
  function initEditMode() {
    try { tg.expand(); } catch (e) {}

    document.getElementById('send-form').hidden = true;
    const reasonForm = document.getElementById('reason-form');
    if (reasonForm) reasonForm.hidden = true;
    document.getElementById('edit-form').hidden = false;

    // Element refs FIRST (avoid the const TDZ the keyboard handlers below
    // would otherwise hit — same bug class fixed in initReasonMode).
    const container = document.querySelector('.container');
    const textEl = document.getElementById('edit-text-input');
    const submitBtn = document.getElementById('edit-submit-btn');

    // Auto-open the keyboard for edit (operator request 2026-06-07): focus
    // the textarea, cursor at end. A focus() fired too early (before the
    // Mini App's open animation + viewport settle) is ignored by some
    // Android WebViews, so we retry on a short ramp. iOS may still require
    // one tap — programmatic keyboard-open without a gesture is blocked
    // there by the platform — but the box is always immediately editable.
    function focusEnd() {
      try {
        textEl.focus();
        textEl.setSelectionRange(textEl.value.length, textEl.value.length);
      } catch (e) {}
    }

    // Keyboard-lift: scroll the page up by the keyboard height so the
    // textarea + Send stay visible (same approach as initReasonMode).
    function keyboardHeight() {
      const layoutVH = window.innerHeight || document.documentElement.clientHeight || 0;
      const visibleVH = (window.visualViewport && window.visualViewport.height)
                        || tg.viewportHeight || layoutVH;
      return Math.max(0, layoutVH - visibleVH);
    }
    function liftAboveKeyboard() {
      const kb = keyboardHeight();
      if (kb <= 0) return;
      if (container) container.style.paddingBottom = (kb + 24) + 'px';
      const rect = submitBtn.getBoundingClientRect();
      const target = (window.innerHeight || 0) - kb - 10;
      const delta = rect.bottom - target;
      if (delta > 0) window.scrollBy({ top: delta, behavior: 'smooth' });
    }
    textEl.addEventListener('focus', function () { setTimeout(liftAboveKeyboard, 350); });
    textEl.addEventListener('blur', function () {
      if (container) container.style.paddingBottom = '16px';
    });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', function () {
        if (document.activeElement === textEl) liftAboveKeyboard();
      });
    }

    // Focus immediately (empty box) so the keyboard starts opening without
    // waiting on the network; the fetch below fills the value + re-focuses
    // with the cursor at the end.
    focusEnd();

    // Load + pre-fill the current draft (prior edit if any, else original).
    loadDraft()
    .then(function (x) {
      const body = x.body || {};
      if (x.status !== 200 || !body.ok) {
        submitBtn.disabled = true;
        submitBtn.textContent = holderText(body.reason === 'locked_by_other' ? body : null, reasonText(body.reason || 'error'));
        return;
      }
      textEl.value = body.edited_text || body.draft || '';
      editIsWa = body.source === 'whatsapp';
      // Owner 2026-12-07: on a WhatsApp draft the button says where it sends
      // (the card's key is `✏️ עריכה ושליחה בוואטסאפ`; 📤 means by hand).
      if (editIsWa) submitBtn.textContent = '✅ שליחה בוואטסאפ';
      // Multi-operator lock (v18, 2026-07-03): another operator owns this
      // draft — don't let this one edit it in parallel.
      if (body.locked_by_other) {
        textEl.value = holderText(body, '🔒 הטיוטה מטופלת כרגע על ידי מפעיל אחר');
        textEl.disabled = true;
        submitBtn.disabled = true;
        submitBtn.textContent = holderText(body, '🔒 מטופל על ידי מפעיל אחר');
        return;
      }
      if (body.already_handled) {
        textEl.disabled = true;
        submitBtn.disabled = true;
        submitBtn.textContent = 'הטיוטה כבר טופלה';
        return;
      }
      // Focus once the draft is in, then retry on a short ramp to beat the
      // open-animation / viewport-settle window that swallows an early focus.
      focusEnd();
      setTimeout(focusEnd, 150);
      setTimeout(focusEnd, 400);
    })
    .catch(function (e) {
      console.warn('draft_view (edit) failed:', e);
      submitBtn.disabled = true;
      submitBtn.textContent = 'שגיאת רשת. אפשר לנסות שוב מאוחר יותר.';
    });

    let editIsWa = false;
    submitBtn.addEventListener('click', function () {
      if (submitBtn.disabled) return;
      const idleLabel = submitBtn.textContent;
      const text = (textEl.value || '').trim();
      if (!text) { textEl.focus(); return; }
      submitBtn.disabled = true;
      submitBtn.textContent = '⏳ שולח…';
      fetch(apiUrl + '/api/edit_send', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify(authBody({ edited_text: text })),
      })
      .then(function (r) { return r.json().then(function (j) { return { status: r.status, body: j }; }); })
      .then(function (x) {
        const body = x.body || {};
        if (x.status === 200 && body.ok) {
          // A WhatsApp reply is only queued here (the backend returns no time).
          submitBtn.textContent = editIsWa ? '⏳ בדרך לוואטסאפ' : '✓ נשלח';
          submitBtn.style.background = '#28a745';
          setTimeout(function () { tg.close(); }, 250);
        } else if (body.popup) {
          // A refusal with its own sentence (the daily limit, the answer window):
          // show it, keep the edit, leave the key ready again.
          try { tg.showAlert(body.popup); } catch (e) { console.warn('showAlert failed:', e); }
          submitBtn.textContent = idleLabel;
          submitBtn.disabled = false;
        } else {
          submitBtn.textContent = '⚠ ' + reasonText(body.reason || ('http_' + x.status));
          submitBtn.style.background = '#dc3545';
          submitBtn.disabled = false;
        }
      })
      .catch(function (e) {
        console.warn('edit_send failed:', e);
        submitBtn.textContent = '⚠ אין כרגע חיבור ל-Leader. אפשר לנסות שוב';
        submitBtn.style.background = '#dc3545';
        submitBtn.disabled = false;
      });
    });
  }
})();
