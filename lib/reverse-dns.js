// Reverse DNS Match: the hostname the visitor's address resolves to
// (its PTR record) compared with the name of the network that owns the
// address.
//
//   PASS         a hostname exists and shares a name with the network owner
//   FAIL         a hostname exists and shares nothing with the owner
//   NO_RECORD    the address has no hostname (most mobile networks)
//   NOT_CHECKED  the lookup failed or timed out
//
// The lookup is a DNS-over-HTTPS query, made at most once an hour per
// address (kept in the cache). It is informational: it adds no risk points.
const fetch = require('node-fetch')
const cache = require('./cache')

const DOH_URL = 'https://cloudflare-dns.com/dns-query'
const TIMEOUT_MS = 1500
const CACHE_SECONDS = 3600

let injected = null
const setDeps = (d) => { injected = d }

// ---- reverse names -------------------------------------------------------
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/

const expandV6 = (ip) => {
  let v = String(ip).toLowerCase().replace(/%.*$/, '')
  if (v.includes('.')) return null
  const halves = v.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  let groups
  if (halves.length === 2) {
    const gap = 8 - head.length - tail.length
    if (gap < 1) return null
    groups = [...head, ...Array(gap).fill('0'), ...tail]
  } else groups = head
  if (groups.length !== 8 || !groups.every(g => /^[0-9a-f]{1,4}$/.test(g))) return null
  return groups.map(g => g.padStart(4, '0')).join('')
}

const reverseName = (ip) => {
  let v = String(ip || '').trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (v.startsWith('::ffff:') && IPV4.test(v.slice(7))) v = v.slice(7)
  if (IPV4.test(v)) return v.split('.').reverse().join('.') + '.in-addr.arpa'
  if (v.includes(':')) {
    const hex = expandV6(v)
    if (!hex) return null
    return hex.split('').reverse().join('.') + '.ip6.arpa'
  }
  return null
}

// ---- the lookup ----------------------------------------------------------
const lookupPtr = async (ip) => {
  const name = reverseName(ip)
  if (!name) return { status: 'error' }
  const cacheImpl = (injected && injected.cacheImpl) || cache
  const fetchImpl = (injected && injected.fetchImpl) || fetch
  const key = 'rdns:' + name

  try {
    const hit = await cacheImpl.get(key)
    if (hit && (hit.status === 'ok' || hit.status === 'none')) return hit
  } catch (e) { /* fall through */ }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), TIMEOUT_MS) : null
  let out = { status: 'error' }
  try {
    const res = await fetchImpl(
      DOH_URL + '?name=' + name + '&type=PTR',
      { headers: { accept: 'application/dns-json' }, ...(controller ? { signal: controller.signal } : {}) }
    )
    if (res && res.ok) {
      const j = await res.json()
      if (j && j.Status === 0) {
        const hosts = (j.Answer || [])
          .filter(a => a && a.type === 12 && a.data)
          .map(a => String(a.data).toLowerCase().replace(/\.$/, ''))
        out = hosts.length ? { status: 'ok', hostnames: hosts } : { status: 'none' }
      } else if (j && j.Status === 3) {
        out = { status: 'none' }
      }
    }
  } catch (e) { /* stays error */ } finally { if (timer) clearTimeout(timer) }

  if (out.status !== 'error') {
    try { await cacheImpl.set(key, out, CACHE_SECONDS) } catch (e) { /* ignore */ }
  }
  return out
}

// ---- comparing the hostname with the owner's name ------------------------
// Words that say what kind of address it is, not who owns it
const HOST_GENERIC = new Set([
  'com', 'net', 'org', 'edu', 'gov', 'int', 'info', 'biz', 'www', 'host', 'hosts', 'hosting',
  'static', 'dynamic', 'dyn', 'dhcp', 'pool', 'ip', 'ipv4', 'ipv6', 'client', 'clients',
  'customer', 'customers', 'cust', 'broadband', 'adsl', 'dsl', 'cable', 'mobile', 'user',
  'users', 'nat', 'pppoe', 'res', 'residential', 'server', 'servers', 'node', 'vps', 'cloud',
  'compute', 'internal', 'local', 'rev', 'ptr', 'dns', 'mail', 'smtp', 'gw', 'gateway',
  'router', 'dial', 'dialup', 'wireless', 'wifi', 'lte', 'umts', 'fixed', 'access', 'core',
  'edge', 'cdn', 'vm', 'dedicated', 'colo', 'lan', 'wan', 'cpe', 'ftth', 'fttx', 'ont', 'olt'
])
// Words in a company name that do not identify it
const ORG_STOP = new Set([
  'inc', 'llc', 'ltd', 'limited', 'gmbh', 'corp', 'corporation', 'company', 'the', 'and', 'of',
  'communications', 'communication', 'telecom', 'telecommunications', 'telekom', 'networks',
  'network', 'services', 'service', 'internet', 'online', 'group', 'holding', 'holdings', 'plc',
  'pty', 'srl', 'sas', 'technologies', 'technology', 'systems', 'solutions', 'international',
  'global', 'data', 'center', 'centre', 'hosting', 'cloud', 'com', 'net', 'org', 'asn', 'broadband'
])

const split = (s) => String(s).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)

const hostTokens = (hostname) => {
  const labels = hostname.split('.').filter(Boolean)
  const second = ['co', 'com', 'net', 'org', 'ac', 'edu', 'gov', 'or', 'ne', 'go']
  const n = labels.length
  const base = (n >= 3 && labels[n - 1].length === 2 && second.includes(labels[n - 2]))
    ? labels.slice(-3) : labels.slice(-2)
  const out = []
  for (const l of base) for (const t of split(l)) {
    if (t.length >= 3 && !HOST_GENERIC.has(t) && !/^\d+$/.test(t)) out.push(t)
  }
  return out
}

const orgTokens = (org) =>
  split(org).filter(t => t.length >= 3 && !ORG_STOP.has(t) && !/^\d+$/.test(t))

const sameName = (a, b) => {
  if (a === b) return true
  const [s, l] = a.length <= b.length ? [a, b] : [b, a]
  if (s.length < 3) return false
  // a short name must start the longer one (mtn / mtnonline); a longer one may sit inside it
  return s.length === 3 ? l.startsWith(s) : l.includes(s)
}

const hostnameMatchesOwner = (hostname, org) => {
  const h = hostTokens(hostname)
  const o = orgTokens(org)
  return h.some(x => o.some(y => sameName(x, y)))
}

// ---- entry point ---------------------------------------------------------
const check = async (ip, orgName) => {
  const r = await lookupPtr(ip)
  if (r.status === 'none') return { value: 'NO_RECORD', hostname: null }
  if (r.status !== 'ok') return { value: 'NOT_CHECKED', hostname: null }
  const matched = (r.hostnames || []).find(h => hostnameMatchesOwner(h, orgName || ''))
  return matched
    ? { value: 'PASS', hostname: matched }
    : { value: 'FAIL', hostname: r.hostnames[0] }
}

module.exports = { check, lookupPtr, reverseName, hostnameMatchesOwner, hostTokens, orgTokens, setDeps }
