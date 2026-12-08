// Tests for lib/tor-exits.js and its use in the proxy engine.
//   node scripts/test-tor-exits.js           (offline, mocked list)
//   LIVE=1 node scripts/test-tor-exits.js    (also fetches the real list)
const assert = require('assert')
const torExits = require('../lib/tor-exits.js')
let pass = 0, fail = 0
const t = async (name, fn) => {
  try { await fn(); pass++; console.log('PASS', name) } catch (e) { fail++; console.log('FAIL', name, '-', e.message) }
}
const bigList = (extra) => {
  const a = []
  for (let i = 0; i < 700; i++) a.push(`198.51.${Math.floor(i / 250)}.${i % 250 + 1}`)
  return a.concat(extra || [])
}
const mkFetch = (text, ok = true) => { const f = async () => ({ ok, text: async () => text }); f.calls = 0; return async (...a) => { f.calls++; mkFetch.last = f; return f(...a) } }
const mkCache = () => { const m = new Map(); return { get: async (k) => m.get(k) || null, set: async (k, v) => { m.set(k, v); return true }, m } }

;(async () => {
  await t('parse keeps IPv4 and IPv6 lines, drops junk', async () => {
    assert.deepStrictEqual(torExits.parse('1.2.3.4\n\n  5.6.7.8 \nnot-an-ip\n2001:db8::1\n999.1.1.1\n'), ['1.2.3.4', '5.6.7.8', '2001:db8::1'])
  })
  await t('address on the fetched list is an exit; others are not', async () => {
    torExits._reset(); const c = mkCache()
    const deps = { fetchImpl: mkFetch(bigList(['171.25.193.25']).join('\n')), cacheImpl: c }
    assert.strictEqual(await torExits.isExit('171.25.193.25', deps), true)
    assert.strictEqual(await torExits.isExit('102.91.92.155', deps), false)
    assert.strictEqual(await torExits.isExit('::ffff:171.25.193.25', deps), true)
  })
  await t('a company name is never evidence (no name check exists)', async () => {
    const e = require('../lib/proxy-engine.js')
    const r = await e.detectFromASN(1234, 'Operator Sector Motorola Tesla Victor Doctor')
    assert.strictEqual(r.isTOR, false)
  })
  await t('list is stored in the cache and the next data center load uses it without fetching', async () => {
    torExits._reset(); const c = mkCache(); const f1 = mkFetch(bigList(['171.25.193.25']).join('\n'))
    await torExits.isExit('1.1.1.1', { fetchImpl: f1, cacheImpl: c })
    assert.ok(c.m.get('tor:exits') && c.m.get('tor:exits').addresses.length > 500)
    torExits._reset(); let calls = 0
    const f2 = async () => { calls++; return { ok: true, text: async () => '' } }
    assert.strictEqual(await torExits.isExit('171.25.193.25', { fetchImpl: f2, cacheImpl: c }), true)
    assert.strictEqual(calls, 0)
  })
  await t('inside the memory window there is no second fetch or cache read', async () => {
    torExits._reset(); const c = mkCache(); let calls = 0
    const f = async () => { calls++; return { ok: true, text: async () => bigList().join('\n') } }
    for (let i = 0; i < 20; i++) await torExits.isExit('9.9.9.9', { fetchImpl: f, cacheImpl: c })
    assert.strictEqual(calls, 1)
  })
  await t('twenty simultaneous first requests cause one fetch', async () => {
    torExits._reset(); const c = mkCache(); let calls = 0
    const f = async () => { calls++; await new Promise(r => setTimeout(r, 30)); return { ok: true, text: async () => bigList().join('\n') } }
    await Promise.all(Array.from({ length: 20 }, () => torExits.isExit('9.9.9.9', { fetchImpl: f, cacheImpl: c })))
    assert.strictEqual(calls, 1)
  })
  await t('too-short answer is not trusted; falls back to the snapshot', async () => {
    torExits._reset()
    const r = await torExits.isExit('1.2.3.4', { fetchImpl: mkFetch('1.2.3.4\n5.6.7.8'), cacheImpl: mkCache() })
    assert.strictEqual(r, false)   // the short list is ignored, so 1.2.3.4 is not an exit
    const s = await torExits.status({ fetchImpl: mkFetch(''), cacheImpl: mkCache() })
    assert.strictEqual(s.source, 'snapshot')
  })
  await t('fetch failure and HTTP error fall back to the committed snapshot without throwing', async () => {
    const snap = require('../data/tor-exit-nodes.json').addresses
    for (const f of [async () => { throw new Error('network down') }, async () => ({ ok: false, text: async () => '' })]) {
      torExits._reset()
      const deps = { fetchImpl: f, cacheImpl: mkCache() }
      assert.strictEqual((await torExits.status(deps)).source, 'snapshot')
      assert.strictEqual(await torExits.isExit('102.91.92.155', deps), false)
      if (snap.length) assert.strictEqual(await torExits.isExit(snap[0], deps), true)
    }
  })
  await t('broken cache does not break the check', async () => {
    torExits._reset()
    const bad = { get: async () => { throw new Error('x') }, set: async () => { throw new Error('y') } }
    assert.strictEqual(await torExits.isExit('171.25.193.25', { fetchImpl: mkFetch(bigList(['171.25.193.25']).join('\n')), cacheImpl: bad }), true)
  })
  await t('detect(): an exit address is reported as Tor with the risk points', async () => {
    require('../lib/runtime').isWorkers = true
    torExits._reset()
    // preload the list through the same module the engine uses
    await torExits.isExit('0.0.0.0', { fetchImpl: mkFetch(bigList(['171.25.193.25']).join('\n')), cacheImpl: mkCache() })
    const e = require('../lib/proxy-engine.js')
    const yes = await e.detect('171.25.193.25', 'DE', 1, 'Some Hosting GmbH', { timezone: 'Europe/Berlin', language: 'de' })
    const no = await e.detect('102.91.92.155', 'NG', 29465, 'MTN NIGERIA Communication limited', { timezone: 'Africa/Lagos', language: 'en-US' })
    assert.strictEqual(yes.torDetected, 'yes'); assert.strictEqual(yes.ipClassification, 'TOR')
    assert.strictEqual(no.torDetected, 'no')
  })
  if (process.env.LIVE) {
    await t('LIVE: the real Tor Project list parses, is large, and has no IPv6 surprises', async () => {
      torExits._reset()
      const r = await fetch(torExits.LIST_URL); assert.ok(r.ok, 'HTTP ' + r.status)
      const a = torExits.parse(await r.text())
      console.log('   live entries:', a.length, '| IPv6:', a.filter(x => x.includes(':')).length)
      assert.ok(a.length > 1000)
      torExits._reset()
      assert.strictEqual(await torExits.isExit(a[0], { cacheImpl: mkCache() }), true)   // through the real fetch path
      assert.strictEqual((await torExits.status({ cacheImpl: mkCache() })).source, 'tor-project')
    })
  }
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
})()
