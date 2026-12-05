// node test-early.js — checks early.js (early start, 8 s limit, one retry).
const vm = require('vm'), fs = require('fs'), assert = require('assert');
function load(hash, fetchImpl, timeout) {
  const calls = [];
  const win = {};
  const ctx = {
    window: win, location: { hash }, URLSearchParams, setTimeout, clearTimeout, console,
    AbortController, Promise, JSON, String, parseInt,
    document: { querySelector: () => ({ content: 'https://api.test' }) },
    fetch: (u, o) => { calls.push(JSON.parse(o.body)); return fetchImpl(calls.length, o); },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(__dirname + '/early.js', 'utf8'), ctx);
  if (timeout) win.MiniLoad.TIMEOUT_MS = timeout;
  return { L: win.MiniLoad, calls };
}
const ok = (b) => Promise.resolve({ status: 200, json: () => Promise.resolve(b) });
const hang = (n, o) => new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(new Error('abort'))));
const hash = '#tgWebAppData=' + encodeURIComponent('user=1&start_param=byd-israel_42&hash=x');
(async () => {
  // 1. early request fires at load and is reused (one fetch only)
  let t = load(hash, () => ok({ ok: true }));
  assert.strictEqual(t.calls.length, 1);
  assert.deepStrictEqual(t.calls[0], { id: 42, tenant: 'byd-israel', _auth: 'user=1&start_param=byd-israel_42&hash=x' });
  let r = await t.L.draftView('https://api.test', { id: 42, tenant: 'byd-israel', _auth: t.calls[0]._auth });
  assert.strictEqual(r.body.ok, true); assert.strictEqual(t.calls.length, 1);
  // 2. no fragment data: no early fetch; fresh request on demand
  t = load('', () => ok({ ok: true }));
  assert.strictEqual(t.calls.length, 0);
  await t.L.draftView('https://api.test', { id: 1, tenant: 'a', _auth: 'z' });
  assert.strictEqual(t.calls.length, 1);
  // 3. timeout then ONE retry that succeeds (early=timeout, retry=ok)
  t = load(hash, (n, o) => n === 1 ? hang(n, o) : ok({ ok: true }), 50);
  r = await t.L.draftView('https://api.test', { id: 42, tenant: 'byd-israel', _auth: t.calls[0]._auth });
  assert.strictEqual(r.body.ok, true); assert.strictEqual(t.calls.length, 2);
  // 4. both attempts hang: rejects after exactly 2 fetches
  t = load(hash, hang, 50);
  await assert.rejects(t.L.draftView('https://api.test', { id: 42, tenant: 'byd-israel', _auth: t.calls[0]._auth }));
  assert.strictEqual(t.calls.length, 2);
  // 5. fragment initData differs from the SDK's: early is not reused, ONE fresh
  //    request with the SDK's initData (no re-post of the same body)
  t = load(hash, () => ok({ ok: true }));
  r = await t.L.draftView('https://api.test', { id: 42, tenant: 'byd-israel', _auth: 'sdk-string' });
  assert.strictEqual(r.body.ok, true);
  assert.strictEqual(t.calls.length, 2); assert.strictEqual(t.calls[1]._auth, 'sdk-string');
  // 6. an invalid_init_data answer is returned as is (no hidden second POST)
  t = load('', () => ok({ ok: false, reason: 'invalid_init_data' }));
  r = await t.L.draftView('https://api.test', { id: 1, tenant: 'a', _auth: 'z' });
  assert.strictEqual(r.body.reason, 'invalid_init_data'); assert.strictEqual(t.calls.length, 1);
  console.log('early.js: all checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
