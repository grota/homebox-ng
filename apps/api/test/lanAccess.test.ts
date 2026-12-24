import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { eq } from 'drizzle-orm'
import { createDb, runMigrations, users } from '@homebox/db'
import { buildApp } from '../src/server'
import { parseLanAccess } from '../src/auth/lanAccess'

const LAN = '192.168.1.50'
const PROXY = '172.18.0.5'
const GATEWAY = '172.18.0.1'
const INTERNET = '203.0.113.7'

const config = (overrides: NodeJS.ProcessEnv = {}) =>
  parseLanAccess({
    LAN_ACCESS_USER: 'home@b.co',
    LAN_ACCESS_NETWORKS: '192.168.1.0/24, fd00::/8',
    TRUSTED_PROXIES: '172.18.0.0/16',
    ...overrides,
  })

const buildWith = async (lanAccess: ReturnType<typeof config> | undefined) => {
  const db = createDb(':memory:')
  runMigrations(db)
  const app = buildApp({ db, lanAccess })
  await app.ready()
  await app.inject({ method: 'POST', url: '/trpc/auth.setup', payload: { name: 'Admin', email: 'admin@b.co', password: 'password123' } })
  db.insert(users).values({ name: 'Home', email: 'home@b.co', passwordHash: 'unused', role: 'user', mustChangePassword: true }).run()
  return { app, db }
}

let app: ReturnType<typeof buildApp>
let db: ReturnType<typeof createDb>

beforeAll(async () => {
  process.env.SESSION_SECRET = 'test-secret'
  ;({ app, db } = await buildWith(config()))
})
afterAll(() => app.close())

type From = { peer: string; headers?: Record<string, string> }
const me = async ({ peer, headers = {} }: From, target = app) => {
  const res = await target.inject({ method: 'GET', url: '/trpc/auth.me', remoteAddress: peer, headers })
  return { user: res.json().result.data, setCookie: res.headers['set-cookie'] as string | undefined }
}

describe('who counts as a LAN visitor', () => {
  it.each<[string, From]>([
    ['a direct LAN peer', { peer: LAN }],
    ['an IPv4 peer on a dual-stack socket', { peer: `::ffff:${LAN}` }],
    ['an IPv6 LAN peer', { peer: 'fd00::5' }],
    ['a LAN client behind the trusted proxy', { peer: PROXY, headers: { 'x-forwarded-for': LAN } }],
  ])('signs in %s', async (_name, from) => {
    const { user, setCookie } = await me(from)
    expect(user).toMatchObject({ email: 'home@b.co', viaLan: true })
    expect(setCookie).toBe('session=lan; HttpOnly; SameSite=Lax; Path=/')
  })

  it.each<[string, From]>([
    ['a direct internet peer', { peer: INTERNET }],
    ['an internet client behind the proxy', { peer: PROXY, headers: { 'x-forwarded-for': INTERNET } }],
    ['a forged entry ahead of the real address', { peer: PROXY, headers: { 'x-forwarded-for': `${LAN}, ${INTERNET}` } }],
    // What Fastify's own `trustProxy` would let through: the gateway is inside the
    // trusted subnet, so it is skipped and the forged address becomes the client.
    ['a forged entry ahead of the Docker gateway', { peer: PROXY, headers: { 'x-forwarded-for': `${LAN}, ${GATEWAY}` } }],
    ['a header sent straight from the internet', { peer: INTERNET, headers: { 'x-forwarded-for': LAN } }],
    ['a proxy nobody listed, even on the LAN', { peer: LAN, headers: { 'x-forwarded-for': LAN } }],
    ['the trusted proxy without a forwarding header', { peer: PROXY }],
    ['a LAN proxy that only sends X-Real-IP', { peer: LAN, headers: { 'x-real-ip': INTERNET } }],
    ['an unparseable address', { peer: PROXY, headers: { 'x-forwarded-for': 'unknown' } }],
    ['an empty header', { peer: PROXY, headers: { 'x-forwarded-for': '' } }],
  ])('refuses %s', async (_name, from) => {
    const { user, setCookie } = await me(from)
    expect(user).toBeNull()
    expect(setCookie).toBeUndefined()
  })
})

describe('the LAN session', () => {
  const cookie = 'session=lan'

  it('works on the LAN, and stops as soon as the device leaves it', async () => {
    expect((await me({ peer: LAN, headers: { cookie } })).user).toMatchObject({ email: 'home@b.co' })
    expect((await me({ peer: INTERNET, headers: { cookie } })).user).toBeNull()
  })

  it('covers photos', async () => {
    const photo = (peer: string) => app.inject({ method: 'GET', url: '/file/uploads/originals/none.png', remoteAddress: peer, headers: { cookie } })
    expect((await photo(LAN)).statusCode).toBe(404)
    expect((await photo(INTERNET)).statusCode).toBe(401)
  })

  it('covers the raw upload and backup routes', async () => {
    const upload = (peer: string, headers = {}) => app.inject({ method: 'POST', url: '/upload/image', remoteAddress: peer, headers })
    // 401 is the auth gate; anything else means the request got past it.
    expect((await upload(LAN, { cookie })).statusCode).not.toBe(401)
    expect((await upload(INTERNET, { cookie })).statusCode).toBe(401)
    // The LAN account here is a plain user, so an admin route says 403, not 401.
    const backups = (peer: string) => app.inject({ method: 'GET', url: '/backups', remoteAddress: peer, headers: { cookie } })
    expect((await backups(LAN)).statusCode).toBe(403)
    expect((await backups(INTERNET)).statusCode).toBe(401)
  })

  // The cookie is SameSite=Lax, so requiring it is what stops another website from
  // using a LAN browser to write.
  it('is required for writes: being on the LAN is not enough', async () => {
    const post = (headers = {}) => app.inject({ method: 'POST', url: '/trpc/tags.create', remoteAddress: LAN, headers, payload: { name: 'tools' } })
    expect((await post()).statusCode).toBe(401)
    expect((await app.inject({ method: 'POST', url: '/upload/image', remoteAddress: LAN })).statusCode).toBe(401)
    expect((await post({ cookie })).statusCode).toBe(200)
  })

  it('does not let a write through as a GET, which needs no cookie', async () => {
    const res = await app.inject({ method: 'GET', url: `/trpc/tags.create?input=${encodeURIComponent('{"name":"blind"}')}`, remoteAddress: LAN })
    expect(res.statusCode).toBe(405)
    const list = await app.inject({ method: 'GET', url: '/trpc/tags.list', remoteAddress: LAN })
    expect(JSON.stringify(list.json())).not.toContain('blind')
  })

  it('carries admin rights when the account is an admin, on the LAN only', async () => {
    const admin = await buildWith(config({ LAN_ACCESS_USER: 'admin@b.co' }))
    for (const url of ['/trpc/users.list', '/backups']) {
      const from = (remoteAddress: string) => admin.app.inject({ method: 'GET', url, remoteAddress, headers: { cookie } })
      expect((await from(LAN)).statusCode).toBe(200)
      expect((await from(INTERNET)).statusCode).toBe(401)
    }
    await admin.app.close()
  })

  it('does not force a password change on someone who never had the password', async () => {
    expect((await me({ peer: LAN })).user.mustChangePassword).toBe(false)
  })

  it('gives way to a password sign-in, and takes over from a dead session', async () => {
    const login = await app.inject({ method: 'POST', url: '/trpc/auth.login', remoteAddress: LAN, headers: { cookie }, payload: { email: 'admin@b.co', password: 'password123' } })
    const own = login.headers['set-cookie'] as string
    const signedIn = await me({ peer: LAN, headers: { cookie: own } })
    expect(signedIn.user).toMatchObject({ email: 'admin@b.co', viaLan: false })
    expect(signedIn.setCookie).toBeUndefined()

    expect((await me({ peer: LAN, headers: { cookie: 'session=expired' } })).user).toMatchObject({ email: 'home@b.co' })
  })
})

describe('when LAN access does not apply', () => {
  it('is off by default, marker cookie included', async () => {
    const off = await buildWith(undefined)
    expect((await me({ peer: LAN }, off.app)).user).toBeNull()
    expect((await me({ peer: LAN, headers: { cookie: 'session=lan' } }, off.app)).user).toBeNull()
    await off.app.close()
  })

  it('refuses cleanly when the configured account does not exist', async () => {
    db.update(users).set({ email: 'renamed@b.co' }).where(eq(users.email, 'home@b.co')).run()
    expect((await me({ peer: LAN })).user).toBeNull()
    db.update(users).set({ email: 'home@b.co' }).where(eq(users.email, 'renamed@b.co')).run()
  })
})

describe('parseLanAccess', () => {
  it('is off when unset, and treats empty as unset', () => {
    expect(parseLanAccess({})).toBeNull()
    expect(parseLanAccess({ LAN_ACCESS_USER: '', LAN_ACCESS_NETWORKS: '', TRUSTED_PROXIES: '' })).toBeNull()
  })

  it('refuses half a configuration', () => {
    expect(() => config({ LAN_ACCESS_NETWORKS: '' })).toThrowError(/LAN_ACCESS_NETWORKS is not/)
    expect(() => config({ LAN_ACCESS_USER: '' })).toThrowError(/LAN_ACCESS_USER is not/)
  })

  it.each(['192.168.1.0/33', '192.168.1.0/', '192.168.1/24', 'lan', '10.0.0.0/8/8'])('rejects the range %s', (range) => {
    expect(() => config({ LAN_ACCESS_NETWORKS: range })).toThrowError(`Invalid LAN_ACCESS_NETWORKS entry "${range}"`)
  })

  it('takes a bare address as that one address', async () => {
    const one = await buildWith(config({ LAN_ACCESS_NETWORKS: LAN }))
    expect((await me({ peer: LAN }, one.app)).user).not.toBeNull()
    expect((await me({ peer: '192.168.1.51' }, one.app)).user).toBeNull()
    await one.app.close()
  })
})
