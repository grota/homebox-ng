import { BlockList, isIP } from 'node:net'
import { eq } from 'drizzle-orm'
import { users } from '@homebox/db'
import type { DrizzleDb } from '@homebox/db'
import type { FastifyRequest } from 'fastify'
import type { SessionUser } from '../context.js'

// LAN access: a request that provably comes from the local network is signed in as
// one configured account, without a password. Off unless configured (ADR-0014).
export type LanAccess = {
  /** Email of the account LAN visitors are signed in as. */
  user: string
  networks: BlockList
  trustedProxies: BlockList
}

// The value of the `session` cookie for a LAN visitor. It is a marker, not a
// secret: it grants nothing by itself, because the network is checked again on
// every request that carries it. A real token is 64 hex characters, so the two
// cannot collide.
export const LAN_SESSION = 'lan'

// An IPv4 client on a dual-stack socket shows up as `::ffff:192.168.1.5`.
const plainAddress = (address: string): string => address.trim().replace(/^::ffff:(?=\d+\.)/i, '')

const contains = (list: BlockList, address: string): boolean => {
  const version = isIP(address)
  return version !== 0 && list.check(address, version === 6 ? 'ipv6' : 'ipv4')
}

// A comma-separated list of CIDR ranges; a bare address means that one address.
const parseNetworks = (name: string, value: string | undefined): { list: BlockList; empty: boolean } => {
  const list = new BlockList()
  const entries = (value ?? '').split(',').map((entry) => entry.trim()).filter(Boolean)
  for (const entry of entries) {
    const [address, prefix, ...rest] = entry.split('/')
    const version = isIP(address)
    const max = version === 6 ? 128 : 32
    const bits = prefix === undefined ? max : /^\d+$/.test(prefix) ? Number(prefix) : NaN
    if (version === 0 || rest.length > 0 || !(bits <= max)) {
      throw new Error(`Invalid ${name} entry "${entry}". Use CIDR ranges such as 192.168.1.0/24, separated by commas.`)
    }
    list.addSubnet(address, bits, version === 6 ? 'ipv6' : 'ipv4')
  }
  return { list, empty: entries.length === 0 }
}

// Reads the three LAN access variables. Empty counts as unset, as for every other
// optional variable. A half-configured feature fails the boot: silently staying off
// would look like a network problem, and guessing the networks would be unsafe.
export const parseLanAccess = (env: NodeJS.ProcessEnv): LanAccess | null => {
  const user = env.LAN_ACCESS_USER?.trim() ?? ''
  const networks = parseNetworks('LAN_ACCESS_NETWORKS', env.LAN_ACCESS_NETWORKS)
  const trustedProxies = parseNetworks('TRUSTED_PROXIES', env.TRUSTED_PROXIES)
  if (!user && networks.empty) return null
  if (!user) throw new Error('LAN_ACCESS_NETWORKS is set but LAN_ACCESS_USER is not. Set both, or neither.')
  if (networks.empty) throw new Error('LAN_ACCESS_USER is set but LAN_ACCESS_NETWORKS is not. Set both, or neither.')
  return { user, networks: networks.list, trustedProxies: trustedProxies.list }
}

// Why a request does not count as coming from the LAN, or null when it does.
//
// Behind a proxy, *every* address in X-Forwarded-For has to be on the LAN, not just
// the client's. The header is client-supplied except for what the proxy appends, so
// under this rule a forged entry can only take trust away. Fastify's `trustProxy`
// is not used because it skips over trusted hops: with the proxy's Docker subnet
// trusted, `192.168.1.5, <Docker gateway>` would resolve to the forged address.
export const lanRefusal = (lan: LanAccess, req: FastifyRequest): string | null => {
  const peer = plainAddress(req.socket.remoteAddress ?? '')
  const forwardedFor = req.headers['x-forwarded-for']
  if (forwardedFor === undefined) {
    if (contains(lan.trustedProxies, peer) || req.headers.forwarded || req.headers['x-real-ip']) {
      return `proxy ${peer} sent no X-Forwarded-For`
    }
    return contains(lan.networks, peer) ? null : `${peer} is not in LAN_ACCESS_NETWORKS`
  }
  if (!contains(lan.trustedProxies, peer)) return `proxy ${peer} is not in TRUSTED_PROXIES`
  const outsider = String(forwardedFor).split(',').map(plainAddress).find((address) => !contains(lan.networks, address))
  return outsider === undefined ? null : `${outsider} is not in LAN_ACCESS_NETWORKS`
}

// The LAN account when this request qualifies for it. A refusal is logged with the
// address the server saw, which is what an admin needs to get the ranges right.
export const getLanUser = (req: FastifyRequest, db: DrizzleDb): SessionUser | null => {
  const lan = req.server.lanAccess
  if (!lan) return null
  const refusal = lanRefusal(lan, req)
  if (refusal) {
    req.log.info(`LAN access refused: ${refusal}`)
    return null
  }
  const user = db.select({ id: users.id, role: users.role }).from(users).where(eq(users.email, lan.user)).get()
  if (!user) {
    req.log.warn('LAN access refused: no account has the email in LAN_ACCESS_USER')
    return null
  }
  return { ...user, viaLan: true }
}

declare module 'fastify' {
  interface FastifyInstance {
    lanAccess: LanAccess | null
  }
}
