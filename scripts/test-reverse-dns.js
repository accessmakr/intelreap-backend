// Tests for lib/reverse-dns.js.
//   node scripts/test-reverse-dns.js          (offline, mocked DNS answers)
//   LIVE=1 node scripts/test-reverse-dns.js   (also asks the real resolver)
const assert = require('assert')
const rd = require('../lib/reverse-dns.js')
let pass = 0, fail = 0
const t = async (name, fn) => { try { await fn(); pass++; console.log('PASS', name) } catch (e) { fail++; console.log('FAIL', name, '-', e.message) } }
const mkCache = () => { const m = new Map(); return { get: async (k) => m.get(k) || null, set: async (k, v) => { m.set(k, v); return true }, m } }
const answer = (hosts) => ({ ok: true, json: async () => ({ Status: 0, Answer: hosts.map(h => ({ name: 'x', type: 12, TTL: 60, data: h + '.' })) }) })
const nodata = { ok: true, json: async () => ({ Status: 0 }) }
const nx = { ok: true, json: async () => ({ Status: 3 }) }
const servfail = { ok: true, json: async () => ({ Status: 2 }) }
const withFetch = (resp) => { const calls = []; rd.setDeps({ fetchImpl: async (u) => { calls.push(u); if (resp instanceof Error) throw resp; return resp }, cacheImpl: mkCache() }); return calls }

;(async () => {
  await t('reverse names for IPv4 and IPv6', async () => {
    assert.strictEqual(rd.reverseName('102.91.92.155'), '155.92.91.102.in-addr.arpa')
    assert.ok(rd.reverseName('2001:db8::1').endsWith('8.b.d.0.1.0.0.2.ip6.arpa'))
    assert.strictEqual(rd.reverseName('2001:db8::1').split('.').length, 34)
    assert.strictEqual(rd.reverseName('::ffff:1.2.3.4'), '4.3.2.1.in-addr.arpa')
    assert.strictEqual(rd.reverseName('nope'), null)
  })
  const M = rd.hostnameMatchesOwner
  await t('same network owner matches (mobile, cloud, brand TLD)', async () => {
    assert.ok(M('host-102-91-92-155.mtnonline.com', 'MTN NIGERIA Communication limited'))
    assert.ok(M('ec2-3-4-5-6.compute-1.amazonaws.com', 'Amazon.com, Inc.'))
    assert.ok(M('dns.google', 'Google LLC'))
  })
  await t('unrelated owner does not match; address-type words are ignored', async () => {
    assert.strictEqual(M('static.5.6.7.8.clients.your-server.de', 'Hetzner Online GmbH'), false)
    assert.strictEqual(M('dynamic-pool-1.broadband.example.net', 'Broadband Pool Networks Ltd'), false)
    assert.strictEqual(M('mail.example.org', 'Operator Sector Ltd'), false)
  })
  await t('three-letter names must start the other name (no accidental inside matches)', async () => {
    assert.strictEqual(M('host.telephone.example', 'One Ltd'), false)
    assert.ok(M('x.mtnbusiness.ng', 'MTN NIGERIA Communication limited'))
  })
  await t('a PTR answer gives PASS or FAIL', async () => {
    withFetch(answer(['host-1.mtnonline.com']))
    assert.strictEqual((await rd.check('102.91.92.155', 'MTN NIGERIA Communication limited')).value, 'PASS')
    withFetch(answer(['static.1.2.3.4.clients.your-server.de']))
    assert.strictEqual((await rd.check('1.2.3.4', 'Hetzner Online GmbH')).value, 'FAIL')
  })
  await t('no hostname (NXDOMAIN or empty answer) gives NO_RECORD', async () => {
    withFetch(nx); assert.strictEqual((await rd.check('102.91.92.155', 'MTN')).value, 'NO_RECORD')
    withFetch(nodata); assert.strictEqual((await rd.check('102.91.92.155', 'MTN')).value, 'NO_RECORD')
  })
  await t('lookup failure, timeout, HTTP error and bad answer give NOT_CHECKED, never an accusation', async () => {
    for (const r of [servfail, new Error('network down'), { ok: false, json: async () => ({}) }, { ok: true, json: async () => { throw new Error('bad json') } }]) {
      withFetch(r); assert.strictEqual((await rd.check('102.91.92.155', 'MTN')).value, 'NOT_CHECKED')
    }
  })
  await t('the answer is cached; a failure is not', async () => {
    const c = mkCache(); let n = 0
    rd.setDeps({ fetchImpl: async () => { n++; return answer(['host-1.mtnonline.com']) }, cacheImpl: c })
    await rd.check('102.91.92.155', 'MTN'); await rd.check('102.91.92.155', 'MTN')
    assert.strictEqual(n, 1)
    const c2 = mkCache(); let m = 0
    rd.setDeps({ fetchImpl: async () => { m++; return servfail }, cacheImpl: c2 })
    await rd.check('1.1.1.1', 'x'); await rd.check('1.1.1.1', 'x')
    assert.strictEqual(m, 2)
  })
  await t('broken cache does not break the check', async () => {
    rd.setDeps({ fetchImpl: async () => answer(['host-1.mtnonline.com']), cacheImpl: { get: async () => { throw new Error('x') }, set: async () => { throw new Error('y') } } })
    assert.strictEqual((await rd.check('102.91.92.155', 'MTN NIGERIA Communication limited')).value, 'PASS')
  })
  await t('detect(): the engine returns the value and it adds no risk points', async () => {
    require('../lib/runtime').isWorkers = true
    const e = require('../lib/proxy-engine.js')
    withFetch(answer(['static.1.2.3.4.clients.your-server.de']))
    const a = await e.detect('102.91.92.155', 'NG', 29465, 'MTN NIGERIA Communication limited', { timezone: 'Africa/Lagos', language: 'en-US' })
    withFetch(nx)
    const b = await e.detect('102.91.92.155', 'NG', 29465, 'MTN NIGERIA Communication limited', { timezone: 'Africa/Lagos', language: 'en-US' })
    assert.strictEqual(a.reverseDnsMatch, 'FAIL'); assert.strictEqual(b.reverseDnsMatch, 'NO_RECORD')
    assert.strictEqual(a.trustScore, b.trustScore); assert.strictEqual(a.fraudScore, b.fraudScore)
  })
  if (process.env.LIVE) {
    rd.setDeps(null)
    const rows = [['8.8.8.8', 'Google LLC'], ['1.1.1.1', 'Cloudflare, Inc.'], ['9.9.9.9', 'Quad9'], ['102.91.92.155', 'MTN NIGERIA Communication limited'],
      ['102.92.40.139', 'MTN NIGERIA Communication limited'], ['2c0f:f5c0:542:1f85:7ae9:2bad:a35d:7b41', 'MTN NIGERIA Communication limited'],
      ['52.95.110.1', 'Amazon.com, Inc.'], ['142.250.80.46', 'Google LLC'], ['157.240.1.35', 'Facebook, Inc.'], ['171.25.193.25', 'DFRI'], ['5.9.0.1', 'Hetzner Online GmbH']]
    for (const [ip, org] of rows) {
      const r = await rd.check(ip, org); const raw = await rd.lookupPtr(ip)
      console.log('LIVE', ip.padEnd(40), r.value.padEnd(11), (raw.hostnames || []).slice(0, 2).join(', ') || '-', '|', org)
    }
  }
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
})()
