// One-off, read-only: what do the Tor Project's published lists look like?
const net = require('net')
const maxmind = require('maxmind')
const get = async (url) => {
  const t0 = Date.now()
  const r = await fetch(url, { headers: { 'User-Agent': 'intelreap-probe/1.0 (read-only check)' } })
  const text = await r.text()
  return { status: r.status, ms: Date.now() - t0, bytes: Buffer.byteLength(text), headers: Object.fromEntries([...r.headers].filter(([k]) => /last-modified|cache-control|date|content-type|etag|expires/i.test(k))), text }
}
;(async () => {
  console.log('=== 1. Bulk exit list: https://check.torproject.org/torbulkexitlist')
  const a = await get('https://check.torproject.org/torbulkexitlist')
  const aLines = a.text.split('\n').map(s => s.trim()).filter(Boolean)
  const aV4 = aLines.filter(l => net.isIPv4(l)), aV6 = aLines.filter(l => net.isIPv6(l)), aOther = aLines.filter(l => !net.isIP(l))
  console.log('HTTP', a.status, '|', a.ms, 'ms |', a.bytes, 'bytes |', JSON.stringify(a.headers))
  console.log('lines:', aLines.length, '| IPv4:', aV4.length, '| IPv6:', aV6.length, '| other lines:', aOther.length, aOther.slice(0, 3))
  console.log('first 3:', aV4.slice(0, 3).join(' '))

  console.log('\n=== 2. Onionoo (exit relays that are running): https://onionoo.torproject.org/details')
  const b = await get('https://onionoo.torproject.org/details?flag=Exit&running=true&fields=fingerprint,exit_addresses,or_addresses,last_seen,country')
  let j; try { j = JSON.parse(b.text) } catch (e) { console.log('not JSON', b.status, b.text.slice(0, 120)); j = null }
  console.log('HTTP', b.status, '|', b.ms, 'ms |', b.bytes, 'bytes |', JSON.stringify(b.headers))
  if (j) {
    const relays = j.relays || []
    const exitAddr = new Set(), orAddr = new Set()
    for (const r of relays) {
      for (const x of (r.exit_addresses || [])) exitAddr.add(x.replace(/^\[|\](:\d+)?$/g, ''))
      for (const x of (r.or_addresses || [])) orAddr.add(x.replace(/^\[(.*)\]:\d+$/, '$1').replace(/:\d+$/, ''))
    }
    const v4 = [...exitAddr].filter(net.isIPv4), v6 = [...exitAddr].filter(net.isIPv6)
    const orV4 = [...orAddr].filter(net.isIPv4), orV6 = [...orAddr].filter(net.isIPv6)
    console.log('version:', j.version, '| build:', j.build_revision, '| relays_published:', j.relays_published, '| running exit relays:', relays.length)
    console.log('exit_addresses (address traffic leaves from) -> IPv4:', v4.length, '| IPv6:', v6.length)
    console.log('or_addresses (address relay listens on)      -> IPv4:', orV4.length, '| IPv6:', orV6.length)
    const inList = new Set(aV4)
    console.log('exit IPv4 also in bulk list:', v4.filter(x => inList.has(x)).length, 'of', v4.length, '| bulk IPv4 not in onionoo exit set:', aV4.filter(x => !new Set(v4).has(x)).length)
    const notExit = [...orAddr].filter(x => net.isIPv4(x) && !exitAddr.has(x)).length
    console.log('relay listen addresses that are NOT exit addresses (would be extra matches if used):', notExit)
    console.log('size if saved as a plain list (IPv4+IPv6 exit addresses):', Buffer.byteLength([...exitAddr].join('\n')), 'bytes')
  }

  console.log('\n=== 3. The addresses from your screenshots, against the lists')
  const set = new Set(aLines)
  for (const ip of ['102.91.92.155', '102.92.40.139', '102.91.104.110', '102.90.99.140', '2c0f:f5c0:542:1f85:7ae9:2bad:a35d:7b41', '8.8.8.8']) console.log(ip.padEnd(40), 'in bulk list:', set.has(ip))

  console.log('\n=== 4. Where do the listed exits sit (ASN owners), to see what the old name check would catch')
  try {
    const asn = await maxmind.open('data/geoip/GeoLite2-ASN.mmdb')
    const owners = {}
    for (const ip of aV4) { const r = asn.get(ip); const o = r ? r.autonomous_system_organization : '(none)'; owners[o] = (owners[o] || 0) + 1 }
    const top = Object.entries(owners).sort((x, y) => y[1] - x[1]).slice(0, 8)
    console.log('top owners of listed exits:', JSON.stringify(top))
    const withTor = Object.keys(owners).filter(o => /tor/i.test(o))
    console.log('owners of listed exits whose name contains "tor":', withTor.length, JSON.stringify(withTor.slice(0, 6)))
  } catch (e) { console.log('asn lookup skipped:', e.message) }
})().catch(e => { console.error('ERR', e); process.exit(1) })
