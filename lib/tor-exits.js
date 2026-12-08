// Is this address a Tor exit relay?
//
// Source: the Tor Project's own bulk exit list
// (https://check.torproject.org/torbulkexitlist), updated hourly by them.
// Each data center refreshes it at most once an hour and keeps it in the
// Cloudflare cache, so a visit never waits for it and the Tor Project is
// asked about once an hour per location, not once per visit.
// If the list cannot be fetched, the copy committed in data/ is used.
const fetch = require('node-fetch')
const cache = require('./cache')

const LIST_URL = 'https://check.torproject.org/torbulkexitlist'
const CACHE_KEY = 'tor:exits'
const REFRESH_SECONDS = 3600
const MEMORY_MS = 10 * 60 * 1000
const FETCH_TIMEOUT_MS = 3000
// The real list holds over a thousand addresses; a much shorter answer
// means something is wrong, so it is not trusted
const MIN_ENTRIES = 500

let snapshot = { addresses: [], fetchedAt: null }
try { snapshot = require('../data/tor-exit-nodes.json') } catch (e) { /* empty */ }

let mem = null // { set, fetchedAt, source, loadedAt }
let inflight = null

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/
const IPV6 = /^[0-9a-f:]+$/

const normalize = (ip) => {
  let v = String(ip || '').trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (v.startsWith('::ffff:') && IPV4.test(v.slice(7))) v = v.slice(7)
  return v
}

const parse = (text) => {
  const out = []
  for (const line of String(text || '').split('\n')) {
    const v = normalize(line)
    if (IPV4.test(v) || (v.includes(':') && IPV6.test(v))) out.push(v)
  }
  return out
}

const fromList = (addresses, fetchedAt, source) => ({
  set: new Set(addresses),
  fetchedAt: fetchedAt || null,
  source: source,
  loadedAt: Date.now()
})

const fetchOfficial = async (fetchImpl) => {
  const controller = typeof AbortController !== 'undefined'
    ? new AbortController() : null
  const timer = controller
    ? setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS) : null
  try {
    const res = await fetchImpl(LIST_URL, controller ? { signal: controller.signal } : {})
    if (!res || !res.ok) return null
    const addresses = parse(await res.text())
    if (addresses.length < MIN_ENTRIES) return null
    return addresses
  } catch (e) {
    return null
  } finally {
    if (timer) clearTimeout(timer)
  }
}

const refresh = async (deps) => {
  const fetchImpl = (deps && deps.fetchImpl) || fetch
  const cacheImpl = (deps && deps.cacheImpl) || cache

  // 1. the copy this data center already holds
  try {
    const hit = await cacheImpl.get(CACHE_KEY)
    if (hit && Array.isArray(hit.addresses) && hit.addresses.length >= MIN_ENTRIES) {
      return fromList(hit.addresses, hit.fetchedAt, 'cache')
    }
  } catch (e) { /* fall through */ }

  // 2. the Tor Project's list
  const fresh = await fetchOfficial(fetchImpl)
  if (fresh) {
    const fetchedAt = new Date().toISOString()
    try { await cacheImpl.set(CACHE_KEY, { addresses: fresh, fetchedAt }, REFRESH_SECONDS) } catch (e) { /* ignore */ }
    return fromList(fresh, fetchedAt, 'tor-project')
  }

  // 3. the last good copy in memory, then the committed snapshot
  if (mem) return { ...mem, loadedAt: Date.now() }
  return fromList(snapshot.addresses || [], snapshot.fetchedAt, 'snapshot')
}

const load = async (deps) => {
  if (mem && Date.now() - mem.loadedAt < MEMORY_MS) return mem
  if (!inflight) {
    inflight = refresh(deps)
      .then((r) => { mem = r; return r })
      .finally(() => { inflight = null })
  }
  return inflight
}

// true only when the address is on the current Tor exit list
const isExit = async (ip, deps) => {
  const v = normalize(ip)
  if (!v) return false
  const list = await load(deps)
  return list.set.has(v)
}

const status = async (deps) => {
  const list = await load(deps)
  return { entries: list.set.size, source: list.source, fetchedAt: list.fetchedAt }
}

const _reset = () => { mem = null; inflight = null }

module.exports = { isExit, status, parse, normalize, _reset, LIST_URL, MIN_ENTRIES }
