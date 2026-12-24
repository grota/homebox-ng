import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { buildApp } from '../src/server'
import { createDb, runMigrations } from '@homebox/db'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The live database stays open while a restore copies its files, so other requests
// are answered during one. Holding the copy open is the only way to land inside that
// window on purpose; everything else here is the real thing.
const hold = vi.hoisted(() => ({ release: () => {}, calls: 0 }))
vi.mock('../src/modules/backup/service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/modules/backup/service')>()),
  applyRestore: vi.fn(() => {
    hold.calls++
    return new Promise<void>((resolve) => { hold.release = resolve })
  }),
}))

let app: ReturnType<typeof buildApp>
let cookie: string
let rootDir: string

beforeAll(async () => {
  process.env.SESSION_SECRET = 'test-secret'
  rootDir = mkdtempSync(join(tmpdir(), 'homebox-overlap-'))
  const dataDir = join(rootDir, 'data')
  mkdirSync(dataDir, { recursive: true })
  const dbPath = join(rootDir, 'overlap.db')
  const db = createDb(dbPath)
  runMigrations(db)
  app = buildApp({ db, dataDir, dbPath })
  await app.ready()
  await app.inject({ method: 'POST', url: '/trpc/auth.setup', payload: { name: 'Admin', email: 'admin@o.co', password: 'password123' } })
  const login = await app.inject({ method: 'POST', url: '/trpc/auth.login', payload: { email: 'admin@o.co', password: 'password123' } })
  cookie = login.headers['set-cookie'] as string
})

afterAll(async () => {
  await app?.close()
  rmSync(rootDir, { recursive: true, force: true })
})

const post = (url: string, payload?: object) => app.inject({ method: 'POST', url, headers: { cookie }, payload })

describe('while a restore is running', () => {
  it('refuses a second restore and a new backup, and accepts a backup once it is done', async () => {
    const { id } = (await post('/backups')).json().backup
    await expect.poll(async () => (await post(`/backups/${id}/restore`)).statusCode).toBe(200)
    const { restoreId } = (await post(`/backups/${id}/restore`)).json()

    const running = post('/backup/restore', { restoreId })
    await expect.poll(() => hold.calls).toBe(1)

    const second = await post('/backup/restore', { restoreId })
    expect([second.statusCode, second.json()]).toEqual([409, { error: 'restore_in_progress' }])
    const backup = await post('/backups')
    expect([backup.statusCode, backup.json()]).toEqual([409, { error: 'restore_in_progress' }])

    hold.release()
    expect((await running).statusCode).toBe(200)
    expect((await post('/backups')).statusCode).toBe(200)
  })
})
