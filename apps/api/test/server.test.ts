import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { buildApp } from '../src/server'
import { createDb, runMigrations } from '@homebox/db'

let app: ReturnType<typeof buildApp>
beforeAll(async () => {
  const db = createDb(':memory:'); runMigrations(db)
  app = buildApp({ db }); await app.ready()
})
afterAll(() => app.close())

describe('server', () => {
  it('serves /health', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ ok: true, version: 'dev' })
  })

  // The release image bakes the git tag in as APP_VERSION, so /health is how a
  // self-hosted instance answers "which build am I running?" without anyone
  // reading image labels off the host.
  it('reports the version it was built with', async () => {
    const tagged = buildApp({ db: createDb(':memory:'), version: 'v1.2.3' })
    await tagged.ready()
    const res = await tagged.inject({ method: 'GET', url: '/health' })
    expect(res.json()).toEqual({ ok: true, version: 'v1.2.3' })
    await tagged.close()
  })

  it('serves the tRPC ping procedure over the /trpc transport', async () => {
    // ping is a query: the HTTP transport serves queries via GET at /trpc/<proc>
    const res = await app.inject({ method: 'GET', url: '/trpc/ping' })
    expect(res.statusCode).toBe(200)
    expect(res.json().result.data).toBe('pong')
  })

  // A batch is one path segment, and the router refuses a long one by default.
  it('serves a batch whose procedure names pass 100 characters', async () => {
    const names = Array(12).fill('auth.requiresSetup').join(',')
    expect(names.length).toBeGreaterThan(100)
    const res = await app.inject({ method: 'GET', url: `/trpc/${names}?batch=1&input=%7B%7D` })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toHaveLength(12)
  })

  it('serves a query sent as a POST, which is how the web app sends a large one', async () => {
    const res = await app.inject({ method: 'POST', url: '/trpc/ping', payload: {} })
    expect(res.statusCode).toBe(200)
    expect(res.json().result.data).toBe('pong')
  })
})
