const fetch = require('node-fetch')
const cache = require('./cache')
const torExits = require('./tor-exits')
const reverseDns = require('./reverse-dns')

// Timezone to country code mapping
// Used for timezone mismatch detection
const HAND_WRITTEN_TIMEZONES = {
  'Africa/Lagos': ['NG'],
  'Africa/Abidjan': ['CI', 'GH', 'GM', 'GN'],
  'Africa/Accra': ['GH'],
  'Africa/Nairobi': ['KE', 'ET', 'TZ', 'UG'],
  'Africa/Cairo': ['EG'],
  'Africa/Johannesburg': ['ZA', 'LS', 'SZ'],
  'Africa/Casablanca': ['MA'],
  'Africa/Tunis': ['TN'],
  'Africa/Algiers': ['DZ'],
  'Africa/Khartoum': ['SD'],
  'Africa/Addis_Ababa': ['ET'],
  'Africa/Dar_es_Salaam': ['TZ'],
  'Africa/Kampala': ['UG'],
  'Africa/Dakar': ['SN'],
  'Africa/Douala': ['CM'],
  'Africa/Luanda': ['AO'],
  'Africa/Lusaka': ['ZM'],
  'Africa/Harare': ['ZW'],
  'Africa/Maputo': ['MZ'],
  'Africa/Kinshasa': ['CD', 'CG'],
  'America/New_York': ['US'],
  'America/Chicago': ['US'],
  'America/Denver': ['US'],
  'America/Los_Angeles': ['US'],
  'America/Toronto': ['CA'],
  'America/Vancouver': ['CA'],
  'America/Sao_Paulo': ['BR'],
  'America/Mexico_City': ['MX'],
  'America/Buenos_Aires': ['AR'],
  'America/Bogota': ['CO'],
  'America/Lima': ['PE'],
  'America/Santiago': ['CL'],
  'Europe/London': ['GB'],
  'Europe/Paris': ['FR'],
  'Europe/Berlin': ['DE'],
  'Europe/Rome': ['IT'],
  'Europe/Madrid': ['ES'],
  'Europe/Amsterdam': ['NL'],
  'Europe/Brussels': ['BE'],
  'Europe/Zurich': ['CH'],
  'Europe/Vienna': ['AT'],
  'Europe/Warsaw': ['PL'],
  'Europe/Prague': ['CZ'],
  'Europe/Budapest': ['HU'],
  'Europe/Bucharest': ['RO'],
  'Europe/Stockholm': ['SE'],
  'Europe/Oslo': ['NO'],
  'Europe/Copenhagen': ['DK'],
  'Europe/Helsinki': ['FI'],
  'Europe/Athens': ['GR'],
  'Europe/Istanbul': ['TR'],
  'Europe/Moscow': ['RU'],
  'Europe/Kiev': ['UA'],
  'Asia/Dubai': ['AE'],
  'Asia/Riyadh': ['SA'],
  'Asia/Kuwait': ['KW'],
  'Asia/Qatar': ['QA'],
  'Asia/Bahrain': ['BH'],
  'Asia/Baghdad': ['IQ'],
  'Asia/Tehran': ['IR'],
  'Asia/Karachi': ['PK'],
  'Asia/Kolkata': ['IN'],
  'Asia/Dhaka': ['BD'],
  'Asia/Colombo': ['LK'],
  'Asia/Kathmandu': ['NP'],
  'Asia/Bangkok': ['TH', 'LA', 'KH', 'VN'],
  'Asia/Singapore': ['SG', 'MY'],
  'Asia/Kuala_Lumpur': ['MY'],
  'Asia/Jakarta': ['ID'],
  'Asia/Shanghai': ['CN'],
  'Asia/Hong_Kong': ['HK'],
  'Asia/Tokyo': ['JP'],
  'Asia/Seoul': ['KR'],
  'Asia/Manila': ['PH'],
  'Asia/Taipei': ['TW'],
  'Asia/Almaty': ['KZ'],
  'Asia/Tashkent': ['UZ'],
  'Australia/Sydney': ['AU'],
  'Australia/Melbourne': ['AU'],
  'Australia/Perth': ['AU'],
  'Pacific/Auckland': ['NZ'],
  'Pacific/Honolulu': ['US'],
  // Older names that browsers still report for the same places
  'Asia/Calcutta': ['IN'],
  'Asia/Saigon': ['VN'],
  'Asia/Ho_Chi_Minh': ['VN'],
  'Asia/Katmandu': ['NP'],
  'Asia/Rangoon': ['MM'],
  'Asia/Yangon': ['MM'],
  'Asia/Dacca': ['BD'],
  'Europe/Kyiv': ['UA'],
  'America/Argentina/Buenos_Aires': ['AR']
}

// Every time zone name the IANA database knows (generated, see
// scripts/build-timezone-countries.js), plus the hand-written entries
// above. Where both list a name the countries are combined, so a name
// is never stricter than before.
const GENERATED_TIMEZONES = require('./timezone-countries.js')
const TIMEZONE_COUNTRY_MAP = {}
for (const k of new Set([...Object.keys(GENERATED_TIMEZONES), ...Object.keys(HAND_WRITTEN_TIMEZONES)])) {
  TIMEZONE_COUNTRY_MAP[k] = [...new Set([...(GENERATED_TIMEZONES[k] || []), ...(HAND_WRITTEN_TIMEZONES[k] || [])])].sort()
}

// Language to country code mapping, used for language mismatch
// detection: the countries where each browser language is official
// or widely spoken, generated from Unicode CLDR
// (scripts/build-language-countries.js)
const LANGUAGE_COUNTRY_MAP = require('./language-countries.js')

// Known VPN and hosting provider
// IP range patterns
// These are CIDR notation prefixes
// that belong to known providers
const KNOWN_VPN_PROVIDERS = [
  'NordVPN', 'ExpressVPN', 'Surfshark',
  'CyberGhost', 'IPVanish', 'PureVPN',
  'ProtonVPN', 'Mullvad', 'Private Internet Access',
  'TunnelBear', 'Windscribe', 'HideMyAss',
  'VyprVPN', 'StrongVPN', 'HotspotShield'
]

// Fetch with timeout helper
const fetchWithTimeout = async (
  url,
  options = {},
  timeoutMs = 8000
) => {
  const controller = new AbortController()
  const timeout = setTimeout(
    () => controller.abort(),
    timeoutMs
  )
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        'User-Agent': 'IntelreapService/1.0',
        ...options.headers
      }
    })
    clearTimeout(timeout)
    return response
  } catch (error) {
    clearTimeout(timeout)
    throw error
  }
}

// Detect timezone mismatch
// Compares IP country with
// browser reported timezone
const detectTimezoneMismatch = (
  ipCountryCode,
  browserTimezone
) => {
  if (!ipCountryCode || !browserTimezone) {
    return {
      checked: false,
      mismatch: false,
      reason: 'Insufficient data'
    }
  }

  const expectedCountries =
    TIMEZONE_COUNTRY_MAP[browserTimezone]

  if (!expectedCountries) {
    // Not in the table: nothing can be compared, so this is not a
    // PASS (it shows as Not Applicable)
    return {
      checked: false,
      inconclusive: true,
      mismatch: false,
      reason: 'Timezone not in mapping — inconclusive',
      browserTimezone: browserTimezone,
      ipCountry: ipCountryCode
    }
  }

  const match = expectedCountries.includes(
    ipCountryCode.toUpperCase()
  )

  return {
    checked: true,
    mismatch: !match,
    result: match ? 'PASS' : 'FAIL',
    browserTimezone: browserTimezone,
    ipCountry: ipCountryCode,
    expectedCountries: expectedCountries,
    severity: !match ? 'medium' : 'none'
  }
}

// Detect language mismatch
// Compares IP country with
// browser reported language
const detectLanguageMismatch = (
  ipCountryCode,
  browserLanguage
) => {
  if (!ipCountryCode || !browserLanguage) {
    return {
      checked: false,
      mismatch: false,
      reason: 'Insufficient data'
    }
  }

  // A region in the tag (en-US, pt-BR, fr-CA) is a locale setting
  // and says nothing about where the visitor is, so only the base
  // language is used
  const baseLang = String(browserLanguage)
    .trim()
    .toLowerCase()
    .split(/[-_]/)[0]

  // English is used in nearly every country, so an English browser
  // is not evidence of location either way
  if (baseLang === 'en') {
    return {
      checked: true,
      mismatch: false,
      result: 'PASS',
      reason: 'English is used in nearly every country',
      browserLanguage: browserLanguage,
      ipCountry: ipCountryCode,
      severity: 'none'
    }
  }

  const expectedCountries = LANGUAGE_COUNTRY_MAP[baseLang]

  if (!expectedCountries) {
    // Not in the table: nothing can be compared, so this is not a
    // PASS (it shows as Not Applicable)
    return {
      checked: false,
      inconclusive: true,
      mismatch: false,
      reason: 'Language not in mapping — inconclusive',
      browserLanguage: browserLanguage,
      ipCountry: ipCountryCode
    }
  }

  const match = expectedCountries.includes(
    ipCountryCode.toUpperCase()
  )

  return {
    checked: true,
    mismatch: !match,
    result: match ? 'PASS' : 'FAIL',
    browserLanguage: browserLanguage,
    ipCountry: ipCountryCode,
    expectedCountries: expectedCountries,
    severity: !match ? 'low' : 'none'
  }
}

// Fetch ip-api.com proxy detection
// Uses the free proxy and hosting flags
// 45 requests per minute limit
// No monthly limit
const fetchIPAPIProxyData = async (ip, orgName, asnNumber) => {
  // On Workers the flags come from the network owner's
  // name, with no outside call.
  if (require('./runtime').isWorkers) {
    const f = require('./cf-geo').flagsFromOrg(orgName, asnNumber)
    return {
      proxy: f.proxy,
      hosting: f.hosting,
      mobile: f.mobile,
      isp: orgName || null,
      org: orgName || null,
      asn: null,
      countryCode: null,
      source: 'local-estimate'
    }
  }
  const cacheKey = `ipapi:proxy:${ip}`

  // Check cache first
  const cached = await cache.get(cacheKey)
  if (cached) return { ...cached, fromCache: true }

  try {
    const response = await fetchWithTimeout(
      `http://ip-api.com/json/${ip}?fields=proxy,hosting,mobile,isp,org,as,countryCode`,
      {},
      6000
    )

    if (!response.ok) {
      throw new Error(
        `ip-api.com proxy check failed: ${response.status}`
      )
    }

    const data = await response.json()

    if (data.status === 'fail') {
      throw new Error(
        `ip-api.com error: ${data.message}`
      )
    }

    const result = {
      proxy: data.proxy || false,
      hosting: data.hosting || false,
      mobile: data.mobile || false,
      isp: data.isp || null,
      org: data.org || null,
      asn: data.as || null,
      countryCode: data.countryCode || null,
      source: 'ip-api'
    }

    // Cache for 6 hours
    await cache.set(
      cacheKey,
      result,
      cache.TTL.PROXY_INTELLIGENCE
    )

    return result

  } catch (error) {
    return {
      proxy: null,
      hosting: null,
      mobile: null,
      error: error.message,
      source: 'ip-api-failed'
    }
  }
}

// ASN based proxy detection
// Uses MaxMind ASN data and
// our classification engine
const detectFromASN = async (
  asnNumber,
  orgName
) => {
  const asnDb = require('./asn-database')
  const org = (orgName || '').toLowerCase()

  // Get classification
  const classification =
    asnDb.classifyASNSync(asnNumber, orgName)

  const isDatacenter =
    classification.category === 'datacenter' ||
    classification.category === 'cdn'

  // Check for known VPN provider names
  const isKnownVPN = KNOWN_VPN_PROVIDERS.some(
    provider => org.includes(
      provider.toLowerCase()
    )
  )

  // Tor is decided from the Tor Project's exit list in detect(),
  // never from the network owner's name (a name containing "tor"
  // matched Operator, Sector and the like, and missed nearly every
  // real exit, whose owners have unrelated names)
  const isTOR = false
  // The weekly ASN class list (by number) is more reliable than the
  // owner's name, which is all the pattern check above sees. It is
  // used for what the panel shows; the score inputs stay as they were.
  let listCategory = null
  try {
    listCategory = require('./cf-geo').flagsFromOrg(orgName, asnNumber).category
  } catch (e) { listCategory = null }
  const listDatacenter = listCategory === 'datacenter' || listCategory === 'cdn'
  const LIST_TYPE = { datacenter: 'Datacenter', cdn: 'CDN Provider', mobile: 'Mobile Carrier' }
  const nameWasDefault = classification.category === 'residential'
  const shownType = (nameWasDefault && LIST_TYPE[listCategory])
    ? LIST_TYPE[listCategory]
    : classification.type
  return {
    shownDatacenter: isDatacenter || listDatacenter,
    shownType: shownType,
    isDatacenter: isDatacenter,
    isKnownVPN: isKnownVPN,
    isTOR: isTOR,
    asnType: classification.type,
    asnCategory: classification.category,
    provider: classification.provider
  }
}

// How much the verdict rests on. HIGH only when a list or class match
// decided it: the Tor Project exit list, a named VPN or proxy provider,
// or a network class (datacenter, CDN or mobile carrier). MEDIUM when
// nothing matched and the verdict is only the absence of signals, or
// rests on browser mismatches alone. LOW when the network owner is
// unknown, so there was nothing to classify.
const confidenceFor = (signals) => {
  if (signals.asnIsTOR || signals.asnIsKnownVPN || signals.ipAPIProxy === true ||
      signals.ipAPIHosting === true || signals.asnIsDatacenter ||
      signals.ipAPIMobile === true) return 'high'
  if (!signals.hasOwner) return 'low'
  return 'medium'
}

// Compute overall proxy risk score
// Based on all available signals
const computeProxyRiskScore = (signals) => {
  let score = 0
  const flags = []

  // ip-api.com proxy flag (most reliable)
  if (signals.ipAPIProxy === true) {
    score += 70
    flags.push('VPN or proxy provider matched by name')
  }

  // ip-api.com hosting flag
  if (signals.ipAPIHosting === true) {
    score += 40
    flags.push('hosting/datacenter IP detected')
  }

  // ASN based detection
  if (signals.asnIsDatacenter) {
    score += 30
    flags.push('ASN classified as datacenter')
  }

  if (signals.asnIsKnownVPN) {
    score += 80
    flags.push('known VPN provider ASN')
  }

  if (signals.asnIsTOR) {
    score += 90
    flags.push('TOR exit node detected')
  }

  // Mismatch signals
  if (signals.timezoneMismatch) {
    score += 20
    flags.push('timezone does not match IP location')
  }

  if (signals.languageMismatch) {
    score += 10
    flags.push('browser language does not match IP location')
  }

  // Mobile carrier reduces VPN suspicion
  if (signals.ipAPIMobile === true) {
    score = Math.max(0, score - 20)
  }

  // Cap at 100
  score = Math.min(100, score)

  // Determine classifications
  // Tor has its own row, so its points do not make a VPN verdict
  const vpnScore = signals.asnIsTOR ? Math.max(0, score - 90) : score
  const vpnDetected = vpnScore >= 70
    ? 'yes'
    : vpnScore >= 35
    ? 'maybe'
    : 'no'

  const torDetected = signals.asnIsTOR
    ? 'yes'
    : 'no'

  const proxyDetected = signals.ipAPIProxy
    ? 'yes'
    : score >= 50
    ? 'maybe'
    : 'no'

  const trustScore = Math.max(
    0,
    100 - score
  )

  const routeClassification = score >= 70
    ? 'High Risk'
    : score >= 35
    ? 'Suspect'
    : 'Clean'

  return {
    riskScore: score,
    trustScore: trustScore,
    vpnDetected: vpnDetected,
    proxyDetected: proxyDetected,
    torDetected: torDetected,
    routeClassification: routeClassification,
    flags: flags,
    confidence: confidenceFor(signals)
  }
}

// Main proxy detection engine
// Combines all available signals
const detect = async (
  ip,
  ipCountryCode,
  asnNumber,
  orgName,
  browserSignals
) => {
  const startTime = Date.now()

  // Run ip-api and ASN checks in parallel
  const [ipAPIData, asnData] =
    await Promise.all([
      fetchIPAPIProxyData(ip, orgName, asnNumber),
      detectFromASN(asnNumber, orgName)
    ])

  // Tor: is this address on the Tor Project's exit list
  asnData.isTOR = await torExits.isExit(ip)

  // Reverse DNS: the address's hostname against the owner's name
  // (informational, adds no risk points)
  const rdns = await reverseDns.check(ip, orgName)

  // Timezone mismatch detection
  const timezoneMismatch = detectTimezoneMismatch(
    ipCountryCode,
    browserSignals?.timezone
  )

  // Language mismatch detection
  const languageMismatch = detectLanguageMismatch(
    ipCountryCode,
    browserSignals?.language
  )

  // Compile all signals
  const signals = {
    ipAPIProxy: ipAPIData.proxy,
    ipAPIHosting: ipAPIData.hosting,
    ipAPIMobile: ipAPIData.mobile,
    asnIsDatacenter: asnData.isDatacenter,
    asnIsKnownVPN: asnData.isKnownVPN,
    asnIsTOR: asnData.isTOR,
    hasOwner: !!(orgName && String(orgName).trim()),
    timezoneMismatch: timezoneMismatch.mismatch,
    languageMismatch: languageMismatch.mismatch
  }

  // Compute risk score from all signals
  const riskAssessment =
    computeProxyRiskScore(signals)

  const responseTime = Date.now() - startTime

  return {
    // Core detection results
    vpnDetected: riskAssessment.vpnDetected,
    proxyDetected: riskAssessment.proxyDetected,
    torDetected: riskAssessment.torDetected,
    datacenterDetected:
      (asnData.shownDatacenter || ipAPIData.hosting === true) ? 'yes' : 'no',

    // Classification
    ipClassification: asnData.isTOR
      ? 'TOR'
      : asnData.isKnownVPN
      ? 'VPN'
      : ipAPIData.proxy
      ? 'Proxy'
      : ipAPIData.hosting
      ? 'Datacenter'
      : ipAPIData.mobile
      ? 'Mobile'
      : 'Residential',

    asnOwnershipType: (asnData.isKnownVPN || ipAPIData.proxy === true)
      ? 'Proxy/VPN'
      : (asnData.shownType || asnData.asnType),

    // Mismatch signals
    timezoneMatch: timezoneMismatch.checked
      ? (timezoneMismatch.mismatch ? 'FAIL' : 'PASS')
      : 'Not Applicable',
    languageMatch: languageMismatch.checked
      ? (languageMismatch.mismatch ? 'FAIL' : 'PASS')
      : 'Not Applicable',
    // PASS, FAIL, NO_RECORD (no hostname) or NOT_CHECKED (lookup failed)
    reverseDnsMatch: rdns.value,

    // Scores
    fraudScore: riskAssessment.riskScore,
    abuseScore: Math.round(
      riskAssessment.riskScore * 0.7
    ),
    trustScore: riskAssessment.trustScore,
    // From the request itself (user agent, origin, headers), the
    // same check that blocks automated callers. Requests it blocks
    // never reach this point, so 'yes' means flagged but let through.
    botDetected: browserSignals?.botFlagged ? 'yes' : 'no',

    // Route intelligence
    routeClassification:
      riskAssessment.routeClassification,

    // Supporting data
    detectionFlags: riskAssessment.flags,
    confidence: riskAssessment.confidence,
    ipAPIData: {
      proxy: ipAPIData.proxy,
      hosting: ipAPIData.hosting,
      mobile: ipAPIData.mobile,
      fromCache: ipAPIData.fromCache || false
    },
    asnAnalysis: {
      type: asnData.asnType,
      category: asnData.asnCategory,
      isDatacenter: asnData.isDatacenter,
      isKnownVPN: asnData.isKnownVPN,
      isTOR: asnData.isTOR
    },
    mismatchAnalysis: {
      timezone: timezoneMismatch,
      language: languageMismatch
    },

    // Meta
    source: 'proxy-engine',
    responseTime: responseTime + 'ms',
    detectedAt: new Date().toISOString()
  }
}

module.exports = {
  detect,
  detectTimezoneMismatch,
  detectLanguageMismatch,
  fetchIPAPIProxyData,
  detectFromASN,
  computeProxyRiskScore,
  TIMEZONE_COUNTRY_MAP,
  LANGUAGE_COUNTRY_MAP,
  KNOWN_VPN_PROVIDERS
}
