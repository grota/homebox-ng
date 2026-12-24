import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { eq } from 'drizzle-orm'
import { buildApp } from '../src/server'
import { createDb, runMigrations, users } from '@homebox/db'

let app: ReturnType<typeof buildApp>
let db: ReturnType<typeof createDb>

beforeAll(async () => {
  process.env.SESSION_SECRET = 'test-secret'
  db = createDb(':memory:')
  runMigrations(db)
  app = buildApp({ db })
  await app.ready()
})
afterAll(() => app?.close())

describe('auth procedures', () => {
  it('bootstraps the admin, logs in, and returns /me', async () => {
    const setup = await app.inject({ method: 'POST', url: '/trpc/auth.setup', payload: { name: 'Admin', email: 'a@b.co', password: 'password123' } })
    expect(setup.statusCode).toBe(200)

    const login = await app.inject({ method: 'POST', url: '/trpc/auth.login', payload: { email: 'a@b.co', password: 'password123' } })
    // Fastify's inject returns a single `set-cookie` header as a plain string.
    const setCookie = login.headers['set-cookie'] as unknown as string
    expect(setCookie).toContain('session=')

    // The bootstrapped admin is NOT forced to change their password (setup keeps
    // the DB default `false`), but the field is surfaced on both login and /me.
    expect(login.json()?.result?.data?.mustChangePassword).toBe(false)

    const me = await app.inject({ method: 'GET', url: '/trpc/auth.me', headers: { cookie: setCookie } })
    expect(me.json()?.result?.data?.email).toBe('a@b.co')
    expect(me.json()?.result?.data?.mustChangePassword).toBe(false)
  })

  it('returns null for /me when unauthenticated', async () => {
    const me = await app.inject({ method: 'GET', url: '/trpc/auth.me' })
    expect(me.statusCode).toBe(200)
    expect(me.json()?.result?.data).toBeNull()
  })

  it('rejects setup when a user already exists', async () => {
    const res = await app.inject({ method: 'POST', url: '/trpc/auth.setup', payload: { name: 'Other', email: 'other@b.co', password: 'password123' } })
    expect(res.statusCode).toBe(403)
    expect(res.json()?.error?.data?.code).toBe('FORBIDDEN')
  })

  it('rejects bad credentials', async () => {
    const res = await app.inject({ method: 'POST', url: '/trpc/auth.login', payload: { email: 'a@b.co', password: 'wrongpassword' } })
    expect(res.statusCode).toBe(401)
    expect(res.json()?.error?.data?.code).toBe('UNAUTHORIZED')
  })

  it('logs out, clears the cookie, and the session is no longer valid', async () => {
    const login = await app.inject({ method: 'POST', url: '/trpc/auth.login', payload: { email: 'a@b.co', password: 'password123' } })
    const setCookie = login.headers['set-cookie'] as unknown as string

    // logout is a mutation with no input; POST with an empty JSON body.
    const logout = await app.inject({ method: 'POST', url: '/trpc/auth.logout', headers: { cookie: setCookie }, payload: {} })
    expect(logout.statusCode).toBe(200)
    expect(logout.headers['set-cookie'] as unknown as string).toContain('session=;')

    const me = await app.inject({ method: 'GET', url: '/trpc/auth.me', headers: { cookie: setCookie } })
    expect(me.json()?.result?.data).toBeNull()
  })

  it('forces a created user to change their password, then clears the flag on success', async () => {
    // Admin creates a user -> the user is forced to change their password.
    const aLogin = await app.inject({ method: 'POST', url: '/trpc/auth.login', payload: { email: 'a@b.co', password: 'password123' } })
    const adminCookie = aLogin.headers['set-cookie'] as unknown as string
    const create = await app.inject({ method: 'POST', url: '/trpc/users.create', headers: { cookie: adminCookie }, payload: { name: 'X', email: 'x@x.co', password: 'password123', role: 'user' } })
    expect(create.json()?.result?.data?.mustChangePassword).toBe(true)

    const login = await app.inject({ method: 'POST', url: '/trpc/auth.login', payload: { email: 'x@x.co', password: 'password123' } })
    const cookie = login.headers['set-cookie'] as unknown as string
    expect(login.json()?.result?.data?.mustChangePassword).toBe(true)

    const me = await app.inject({ method: 'GET', url: '/trpc/auth.me', headers: { cookie } })
    expect(me.json()?.result?.data?.mustChangePassword).toBe(true)

    // Wrong current password -> FORBIDDEN.
    const wrong = await app.inject({ method: 'POST', url: '/trpc/auth.changePassword', headers: { cookie }, payload: { current: 'wrongwrong', next: 'newpassword123' } })
    expect(wrong.statusCode).toBe(403)
    expect(wrong.json()?.error?.data?.code).toBe('FORBIDDEN')

    // Correct current password -> clears the flag and reports success.
    const ok = await app.inject({ method: 'POST', url: '/trpc/auth.changePassword', headers: { cookie }, payload: { current: 'password123', next: 'newpassword123' } })
    expect(ok.json()?.result?.data).toEqual({ ok: true })

    const me2 = await app.inject({ method: 'GET', url: '/trpc/auth.me', headers: { cookie } })
    expect(me2.json()?.result?.data?.mustChangePassword).toBe(false)
  })

  describe('sessions and temporary passwords', () => {
    const post = (proc: string, cookie: string, payload: object = {}) =>
      app.inject({ method: 'POST', url: `/trpc/${proc}`, headers: { cookie }, payload })
    const get = (url: string, cookie: string) => app.inject({ method: 'GET', url, headers: { cookie } })
    const login = async (email: string, password: string) =>
      (await app.inject({ method: 'POST', url: '/trpc/auth.login', payload: { email, password } })).headers['set-cookie'] as string
    const signedIn = async (cookie: string) => (await get('/trpc/auth.me', cookie)).json().result.data !== null
    const invite = async (email: string, role = 'user') => {
      const res = await post('users.create', await login('a@b.co', 'password123'), { name: 'Y', email, password: 'temporary1', role })
      return res.json().result.data.id as number
    }

    // An admin account, so that what refuses it is the temporary password alone.
    it('lets a temporary password do nothing but replace itself', async () => {
      await invite('temp@x.co', 'admin')
      const cookie = await login('temp@x.co', 'temporary1')
      const refused = async () => [
        (await get('/trpc/items.list?input=%7B%7D', cookie)).statusCode,
        (await get('/trpc/users.list', cookie)).statusCode,
        (await get('/backups', cookie)).statusCode,
        (await get('/file/uploads/originals/none.png', cookie)).statusCode,
        (await app.inject({ method: 'POST', url: '/upload/image', headers: { cookie } })).statusCode,
      ]
      expect(await refused()).toEqual([403, 403, 401, 401, 401])
      expect(await signedIn(cookie)).toBe(true)

      expect((await post('auth.changePassword', cookie, { current: 'temporary1', next: 'permanent1' })).statusCode).toBe(200)
      expect(await refused()).toEqual([200, 200, 200, 404, 406])
    })

    it('signs a user out everywhere when an admin resets their password', async () => {
      const id = await invite('reset@x.co')
      const [phone, laptop] = [await login('reset@x.co', 'temporary1'), await login('reset@x.co', 'temporary1')]
      const admin = await login('a@b.co', 'password123')

      expect((await post('users.update', admin, { id, name: 'Renamed' })).statusCode).toBe(200)
      expect(await signedIn(phone)).toBe(true)

      expect((await post('users.update', admin, { id, password: 'replaced1' })).statusCode).toBe(200)
      expect([await signedIn(phone), await signedIn(laptop), await signedIn(admin)]).toEqual([false, false, true])
    })

    it('signs out the other devices, not this one, when a user changes their own password', async () => {
      await invite('own@x.co')
      const [phone, laptop] = [await login('own@x.co', 'temporary1'), await login('own@x.co', 'temporary1')]

      expect((await post('auth.changePassword', laptop, { current: 'wrong-one', next: 'permanent1' })).statusCode).toBe(403)
      expect(await signedIn(phone)).toBe(true)

      expect((await post('auth.changePassword', laptop, { current: 'temporary1', next: 'permanent1' })).statusCode).toBe(200)
      expect([await signedIn(phone), await signedIn(laptop)]).toEqual([false, true])
    })
  })

  it('treats a corrupted stored hash as a failed login, not a 500', async () => {
    // Corrupt the admin's stored hash directly, then attempt login.
    db.update(users).set({ passwordHash: 'not-a-valid-hash' }).where(eq(users.email, 'a@b.co')).run()

    const res = await app.inject({ method: 'POST', url: '/trpc/auth.login', payload: { email: 'a@b.co', password: 'password123' } })
    expect(res.statusCode).toBe(401)
    expect(res.json()?.error?.data?.code).toBe('UNAUTHORIZED')
  })
})
