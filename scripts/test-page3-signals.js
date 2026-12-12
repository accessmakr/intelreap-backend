// Tests for the row fixes behind panel 3 (VPN, Proxy & Routing).
//   node scripts/test-page3-signals.js      (offline; Tor list and reverse DNS stubbed)
const assert = require('assert')
require('../lib/runtime').isWorkers = true
const torExits = require('../lib/tor-exits'); const rd = require('../lib/reverse-dns')
torExits.isExit = async (ip) => ip === '171.25.193.20'
rd.check = async () => ({ value: 'NO_RECORD' })
const eng = require('../lib/proxy-engine')
let pass = 0, fail = 0
const t = async (name, fn) => { try { await fn(); pass++; console.log('PASS', name) } catch (e) { fail++; console.log('FAIL', name, '-', e.message) } }
const run = (ip, cc, asn, org, sig) => eng.detect(ip, cc, asn, org, sig)
const fs = require('fs')
const MTN = ['102.91.92.155', 'NG', '29465', 'MTN NIGERIA Communication limited']
;(async () => {
  await t('timezone and language in the tables still PASS and FAIL', async () => {
    const a = await run(...MTN, { timezone: 'Africa/Lagos', language: 'en-US' })
    assert.strictEqual(a.timezoneMatch, 'PASS'); assert.strictEqual(a.languageMatch, 'PASS')
    const b = await run(...MTN, { timezone: 'Europe/Berlin', language: 'fr' })
    assert.strictEqual(b.timezoneMatch, 'FAIL'); assert.strictEqual(b.languageMatch, 'FAIL')
  })
  await t('a timezone or language that names no country is Not Applicable, never PASS or UNKNOWN', async () => {
    const a = await run(...MTN, { timezone: 'Pacific/Nowhere', language: 'xx' })
    assert.strictEqual(a.timezoneMatch, 'Not Applicable'); assert.strictEqual(a.languageMatch, 'Not Applicable')
    assert.ok(!a.detectionFlags.some(f => /timezone|language/.test(f)))
  })
  await t('every timezone name a browser can report is compared (none left uncomparable)', async () => {
    const zones = Intl.supportedValuesOf('timeZone')
    const unresolved = zones.filter(z => !eng.TIMEZONE_COUNTRY_MAP[z])
    assert.deepStrictEqual(unresolved, [])
  })
  await t('a visitor in each country passes with that country\'s own zones (zone.tab)', async () => {
    const dir = '/usr/share/zoneinfo/zone.tab'
    if (!fs.existsSync(dir)) return console.log('  (skipped: no zone.tab on this machine)')
    const rows = fs.readFileSync(dir, 'utf8').split('\n').filter(l => l && !l.startsWith('#')).map(l => l.split('\t'))
    let checked = 0
    for (const [cc, , name] of rows) {
      for (const c of cc.split(',')) {
        const r = eng.detectTimezoneMismatch(c, name)
        assert.ok(r.checked && !r.mismatch, name + ' with ' + c)
        checked++
      }
    }
    console.log('  ' + checked + ' country and zone pairs compared')
  })
  await t('shared and merged zones: Cameroon on Africa/Lagos, Ghana on Africa/Abidjan, Denmark on Europe/Berlin', async () => {
    assert.strictEqual((await run('1.1.1.1', 'CM', '1', 'X', { timezone: 'Africa/Lagos', language: 'en' })).timezoneMatch, 'PASS')
    assert.strictEqual((await run('1.1.1.1', 'GH', '1', 'X', { timezone: 'Africa/Abidjan', language: 'en' })).timezoneMatch, 'PASS')
    assert.strictEqual((await run('1.1.1.1', 'DK', '1', 'X', { timezone: 'Europe/Berlin', language: 'en' })).timezoneMatch, 'PASS')
  })
  await t('a real mismatch is still a FAIL (Rwanda IP, Caracas time)', async () => {
    assert.strictEqual((await run('1.1.1.1', 'RW', '1', 'X', { timezone: 'America/Caracas', language: 'en' })).timezoneMatch, 'FAIL')
  })
  await t('UTC and Etc zones name no country: Not Applicable, and no flag', async () => {
    for (const z of ['UTC', 'Etc/UTC', 'Etc/GMT']) {
      const r = await run('1.1.1.1', 'NG', '1', 'X', { timezone: z, language: 'en' })
      assert.strictEqual(r.timezoneMatch, 'Not Applicable'); assert.ok(!r.detectionFlags.some(f => /timezone/.test(f)))
    }
  })
  await t('languages: Amharic in Ethiopia passes and in Nigeria fails; tl, no and iw aliases work', async () => {
    const L = (cc, lang) => eng.detectLanguageMismatch(cc, lang)
    assert.strictEqual(L('ET', 'am-ET').mismatch, false); assert.strictEqual(L('NG', 'am').mismatch, true)
    assert.strictEqual(L('PH', 'tl-PH').mismatch, false); assert.strictEqual(L('NO', 'no').mismatch, false); assert.strictEqual(L('IL', 'iw').mismatch, false)
    assert.strictEqual(L('NG', 'yo-NG').mismatch, false); assert.strictEqual(L('NG', 'ha').mismatch, false); assert.strictEqual(L('NG', 'ig').mismatch, false)
  })
  await t('Asia/Calcutta (still reported by browsers) is compared with India', async () => {
    assert.strictEqual((await run('1.1.1.1', 'IN', '55836', 'Reliance Jio Infocomm Limited', { timezone: 'Asia/Calcutta', language: 'en' })).timezoneMatch, 'PASS')
    assert.strictEqual((await run('1.1.1.1', 'NG', '29465', 'MTN', { timezone: 'Asia/Calcutta', language: 'en' })).timezoneMatch, 'FAIL')
  })
  await t('a cloud host shows Datacenter in every row that describes it', async () => {
    const r = await run('3.3.3.3', 'US', '16509', 'Amazon.com, Inc.', { timezone: 'America/New_York', language: 'en-US' })
    assert.strictEqual(r.ipClassification, 'Datacenter'); assert.strictEqual(r.datacenterDetected, 'yes')
    assert.strictEqual(r.asnOwnershipType, 'Datacenter')
  })
  await t('score inputs are unchanged for the cloud host (fraud 40, trust 60)', async () => {
    const r = await run('3.3.3.3', 'US', '16509', 'Amazon.com, Inc.', { timezone: 'America/New_York', language: 'en-US' })
    assert.strictEqual(r.fraudScore, 40); assert.strictEqual(r.trustScore, 60)
  })
  await t('a named VPN provider is Proxy/VPN, not Residential ISP', async () => {
    const r = await run('5.5.5.5', 'NL', '9009', 'NordVPN', { timezone: 'Europe/Amsterdam', language: 'nl' })
    assert.strictEqual(r.asnOwnershipType, 'Proxy/VPN'); assert.strictEqual(r.vpnDetected, 'yes')
  })
  await t('no flag text names an outside service', async () => {
    const r = await run('5.5.5.5', 'NL', '9009', 'NordVPN', { timezone: 'Africa/Lagos', language: 'en' })
    assert.ok(r.detectionFlags.includes('VPN or proxy provider matched by name'))
    assert.ok(!r.detectionFlags.some(f => /ip-api|maxmind|cloudflare|ipify/i.test(f)))
  })
  await t('a Tor exit is Tor, and not also a VPN', async () => {
    const r = await run('171.25.193.20', 'SE', '198093', 'Foreningen for digitala fri- och rattigheter', { timezone: 'Europe/Stockholm', language: 'sv' })
    assert.strictEqual(r.torDetected, 'yes'); assert.strictEqual(r.ipClassification, 'TOR'); assert.strictEqual(r.vpnDetected, 'no')
    assert.strictEqual(r.routeClassification, 'High Risk')
  })
  await t('confidence: high on a list or class match, medium on bare absence, low with no owner', async () => {
    assert.strictEqual((await run(...MTN, { timezone: 'Africa/Lagos', language: 'en' })).confidence, 'high')
    assert.strictEqual((await run('8.8.4.4', 'GB', '999999999', 'Plain Example Broadband Ltd', { timezone: 'Europe/London', language: 'en' })).confidence, 'medium')
    assert.strictEqual((await run('9.9.9.9', 'US', null, null, { timezone: 'America/New_York', language: 'en' })).confidence, 'low')
  })
  await t('Bot Detected follows the request check, not the risk total', async () => {
    const vpn = await run('5.5.5.5', 'NL', '9009', 'NordVPN', { timezone: 'Africa/Lagos', language: 'en' })
    assert.strictEqual(vpn.fraudScore, 100); assert.strictEqual(vpn.botDetected, 'no')
    assert.strictEqual((await run(...MTN, { timezone: 'Africa/Lagos', language: 'en', botFlagged: true })).botDetected, 'yes')
  })
  await t('a clean mobile connection stays clean (trust 100, Clean)', async () => {
    const r = await run(...MTN, { timezone: 'Africa/Lagos', language: 'en-US' })
    assert.strictEqual(r.trustScore, 100); assert.strictEqual(r.routeClassification, 'Clean'); assert.strictEqual(r.vpnDetected, 'no')
  })
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
})()
