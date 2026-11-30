import { Resolver } from 'node:dns/promises'
import { request as httpsRequest } from 'node:https'
import { BlockList, isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { checkServerIdentity } from 'node:tls'

const maxBytes = 256 * 1024
const maxRedirects = 3
const redirects = new Set([301, 302, 303, 307, 308])
const denied = new BlockList()
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')
// IANA special-purpose ranges, plus IPv4 multicast. IPv6 outside global unicast is denied separately.
for (const [address, length] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.31.196.0', 24], ['192.52.193.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['192.175.48.0', 24], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) denied.addSubnet(address, length, 'ipv4')
for (const [address, length] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['2620:4f:8000::', 48], ['3fff::', 20],
]) denied.addSubnet(address, length, 'ipv6')

export class PublicFetchError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

function publicAddress(address) {
  const family = isIP(address)
  if (family === 4) return !denied.check(address, 'ipv4')
  return family === 6 && !address.includes('%') && globalV6.check(address, 'ipv6') && !denied.check(address, 'ipv6')
}

function localAddresses(interfaces) {
  const addresses = new BlockList()
  for (const entries of Object.values(interfaces())) {
    for (const { address } of entries ?? []) {
      const literal = address.split('%', 1)[0]
      if (publicAddress(literal)) addresses.addAddress(literal, isIP(literal) === 4 ? 'ipv4' : 'ipv6')
    }
  }
  return addresses
}

function targetUrl(input, base) {
  if (typeof input !== 'string' || input.length > 2048 || /[\x00-\x20\x7f\\]/u.test(input)) {
    throw new PublicFetchError('FETCH_DESTINATION_DENIED')
  }
  const url = URL.parse(input, base)
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password) {
    throw new PublicFetchError('FETCH_DESTINATION_DENIED')
  }
  url.hash = ''
  const hostname = url.hostname.replace(/^\[|\]$/gu, '').replace(/\.$/u, '')
  if (!isIP(hostname) && (!hostname.includes('.') || /\.(?:localhost|local|internal|invalid|test)$/u.test(hostname))) {
    throw new PublicFetchError('FETCH_DESTINATION_DENIED')
  }
  return { url, hostname }
}

async function resolveAddresses(hostname, signal) {
  const resolver = new Resolver({ timeout: 1500, tries: 1 })
  const cancel = () => resolver.cancel()
  signal.throwIfAborted()
  signal.addEventListener('abort', cancel, { once: true })
  const missingFamily = error => {
    if (error.code === 'ENODATA') return []
    throw error
  }
  try {
    // A trailing dot makes the DNS name absolute and avoids search-domain suffixes.
    const name = hostname + '.'
    const results = await Promise.all([resolver.resolve4(name).catch(missingFamily), resolver.resolve6(name).catch(missingFamily)])
    return results.flat()
  } finally {
    cancel()
    signal.removeEventListener('abort', cancel)
  }
}

function pinnedResponse(request, url, hostname, address, signal) {
  return new Promise((resolve, reject) => {
    const outgoing = request({
      protocol: 'https:', hostname: address, family: isIP(address), port: 443,
      path: url.pathname + url.search, method: 'GET', agent: false, signal,
      servername: isIP(hostname) ? '' : hostname, rejectUnauthorized: true, minVersion: 'TLSv1.2',
      checkServerIdentity: (_name, certificate) => checkServerIdentity(hostname, certificate),
      maxHeaderSize: 8192,
      headers: { host: url.host, accept: 'text/*, application/json, application/xml', 'accept-encoding': 'identity' },
    }, resolve)
    outgoing.once('error', reject)
    outgoing.end()
  })
}

async function readText(response) {
  const contentType = response.headers['content-type']?.split(';')[0].trim().toLowerCase()
  const encoding = response.headers['content-encoding']
  if (!contentType || !/^(?:text\/[a-z0-9.+-]+|application\/(?:json|xml|[a-z0-9.+-]+\+(?:json|xml)))$/u.test(contentType) ||
      (encoding !== undefined && encoding.toLowerCase() !== 'identity')) throw new PublicFetchError('FETCH_CONTENT_UNSUPPORTED')
  if (Number(response.headers['content-length']) > maxBytes) throw new PublicFetchError('FETCH_LIMIT')
  const chunks = []
  let length = 0
  for await (const chunk of response) {
    length += chunk.length
    if (length > maxBytes) throw new PublicFetchError('FETCH_LIMIT')
    chunks.push(chunk)
  }
  try {
    return { status: response.statusCode, contentType,
      text: new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, length)) }
  } catch {
    throw new PublicFetchError('FETCH_CONTENT_UNSUPPORTED')
  }
}

export function createPublicFetch({ request = httpsRequest, resolve = resolveAddresses,
  interfaces = networkInterfaces, timeoutMs = 5000 } = {}) {
  return async function fetchPublic(input, accessSignal) {
    const deadline = AbortSignal.timeout(timeoutMs)
    const signal = accessSignal ? AbortSignal.any([deadline, accessSignal]) : deadline
    let target = targetUrl(input)
    try {
      for (let hops = 0; ; hops++) {
        signal.throwIfAborted()
        const { url, hostname } = target
        let addresses
        try {
          addresses = isIP(hostname) ? [hostname] : await resolve(hostname, signal)
        } catch {
          throw new PublicFetchError('FETCH_DNS_UNAVAILABLE')
        }
        signal.throwIfAborted()
        const local = localAddresses(interfaces)
        if (!addresses.length || addresses.length > 32 || addresses.some(address =>
          !publicAddress(address) || local.check(address, isIP(address) === 4 ? 'ipv4' : 'ipv6'))) {
          throw new PublicFetchError('FETCH_DESTINATION_DENIED')
        }
        const response = await pinnedResponse(request, url, hostname, addresses[0], signal)
        try {
          if (!redirects.has(response.statusCode)) {
            if (response.statusCode < 200 || response.statusCode > 299) throw new PublicFetchError('FETCH_HTTP_ERROR')
            return await readText(response)
          }
          if (hops >= maxRedirects) throw new PublicFetchError('FETCH_LIMIT')
          target = targetUrl(response.headers.location, url)
        } finally {
          response.destroy()
        }
      }
    } catch (error) {
      if (accessSignal?.aborted) throw new PublicFetchError('FETCH_CANCELED')
      if (deadline.aborted) throw new PublicFetchError('FETCH_TIMEOUT')
      if (error instanceof PublicFetchError) throw error
      throw new PublicFetchError('FETCH_UNAVAILABLE')
    }
  }
}
