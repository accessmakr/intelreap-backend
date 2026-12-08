// Writes data/tor-exit-nodes.json from the Tor Project's bulk exit list.
// This copy is only the fallback: the Worker refreshes the list itself
// every hour. Run by hand or from a workflow when the fallback gets old:
//   node scripts/sync-tor-exits.js
const fs = require('fs')
const path = require('path')
const torExits = require('../lib/tor-exits.js')

;(async () => {
  const res = await fetch(torExits.LIST_URL)
  if (!res.ok) throw new Error('HTTP ' + res.status)
  const addresses = [...new Set(torExits.parse(await res.text()))].sort()
  if (addresses.length < torExits.MIN_ENTRIES) {
    throw new Error('only ' + addresses.length + ' addresses; refusing to write')
  }
  const out = {
    source: torExits.LIST_URL,
    fetchedAt: new Date().toISOString(),
    count: addresses.length,
    addresses
  }
  fs.writeFileSync(path.join(__dirname, '..', 'data', 'tor-exit-nodes.json'), JSON.stringify(out) + '\n')
  console.log('wrote data/tor-exit-nodes.json:', addresses.length, 'addresses')
})().catch((e) => { console.error('ERR', e.message); process.exit(1) })
