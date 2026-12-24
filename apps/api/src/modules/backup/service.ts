import { existsSync, renameSync, rmSync } from 'node:fs'
import { cp, copyFile, mkdir, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { createDb, runMigrations, instanceSettings, items, users } from '@homebox/db'
import type { DrizzleDb } from '@homebox/db'
import type { DbHolder } from '../../context.js'

const exec = promisify(execFile)

// Access the raw better-sqlite3 driver the drizzle wrapper hides (needed for
// `.backup()`, `.close()`, `.pragma()`).
const rawDb = (db: DrizzleDb) =>
  (db as unknown as { $client: { backup: (d: string) => Promise<void>; close: () => void; pragma: (s: string) => void } }).$client

// Stage the dump and an uploads copy in a disposable temp dir, then tar the two
// entries (layout = `homebox.db` + `uploads/`) straight to `destPath`. Staging
// is removed on every exit path, so nothing leaks into tmp. `destPath` must be
// absolute — `tar` runs with the staging dir as its cwd.
export const createBackup = async (db: DrizzleDb, dataDir: string, destPath: string): Promise<void> => {
  const staging = await mkdtemp(join(tmpdir(), 'homebox-backup-'))
  try {
    const dump = join(staging, 'homebox.db')
    await rawDb(db).backup(dump) // safe: handles WAL, produces a standalone file
    // A fresh install may have no uploads tree, and that is the only thing skipped:
    // any other copy failure (a full disk, an unreadable photo) must fail the
    // backup, or it would be marked completed with photos missing.
    const uploads = join(dataDir, 'uploads')
    if (existsSync(uploads)) await cp(uploads, join(staging, 'uploads'), { recursive: true })
    // Guarantee `staging/uploads` exists so `tar` never fails on a backup whose
    // live uploads tree is absent (a fresh install) — an empty dir keeps the
    // layout stable.
    await mkdir(join(staging, 'uploads'), { recursive: true }).catch(() => {})
    await exec('tar', ['-czf', destPath, 'homebox.db', 'uploads'], { cwd: staging })
  } catch (err) {
    // All-or-nothing: a partial archive (tar failed mid-write — ENOSPC, say)
    // must not survive at `destPath` for a later reader.
    await rm(destPath, { force: true }).catch(() => {})
    throw err
  } finally {
    // Best-effort: the archive is already at `destPath`, so a staging cleanup
    // failure must not fail the backup.
    await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}

// Reject an archive whose members would escape `destDir`. GNU and BSD tar strip
// absolute/`..` members inconsistently, so safety cannot rely on tar's defaults.
// We pre-list members with `tar -tzf` and inspect names before extracting: a
// member is unsafe if it is absolute, contains a `..` segment, a backslash, or a
// null byte. Runs before any filesystem write, so the live tree is never touched
// and a rejected archive is surfaced as a client error (the route's 400 path).
const assertArchiveMembersSafe = async (archivePath: string): Promise<void> => {
  // A real instance can hold tens of thousands of uploads, so the member list
  // can exceed execFile's default 1 MiB maxBuffer — a larger list must not be
  // killed mid-list (which would surface as a misleading "invalid archive" 400).
  const { stdout } = await exec('tar', ['-tzf', archivePath], { maxBuffer: 64 * 1024 * 1024 })
  for (const raw of stdout.split('\n')) {
    const member = raw.trim().replace(/\/$/, '')
    if (!member) continue
    if (member.startsWith('/') || member.includes('\\') || member.includes('\0') || member.split('/').includes('..')) {
      throw new Error(`unsafe archive member: ${raw.trim()}`)
    }
  }
}

// Validate an uploaded archive by extracting to `destDir` and opening the dump;
// applies nothing. Returns a preview + a restoreId the route keeps in a Map.
export const validateBackup = async (archivePath: string, destDir: string) => {
  // Path-traversal guard: reject an archive whose members would escape `destDir`
  // before we touch the filesystem (see `assertArchiveMembersSafe`).
  await assertArchiveMembersSafe(archivePath)
  await rm(destDir, { recursive: true, force: true })
  await mkdir(destDir, { recursive: true })
  await exec('tar', ['-xzf', archivePath, '-C', destDir])
  const dump = join(destDir, 'homebox.db')
  const check = createDb(dump)
  try {
    const integrity = check.prepare('PRAGMA integrity_check').get() as { integrity_check: string }
    if (integrity?.integrity_check !== 'ok') throw new Error('invalid backup: db integrity check failed')
    const is = check.select().from(instanceSettings).limit(1).get()
    const userCount = (check.prepare('select count(*) as n from users').get() as { n: number }).n
    const itemCount = (check.prepare('select count(*) as n from items').get() as { n: number }).n
    return {
      preview: {
        dbBytes: (await stat(dump)).size,
        uploadCount: await countFiles(join(destDir, 'uploads')),
        maxUploadMb: is?.maxUploadMb ?? 10,
        userCount: Number(userCount),
        itemCount: Number(itemCount),
      },
      restoreId: randomUUID(),
    }
  } finally {
    rawDb(check).close()
  }
}

// Apply a validated extraction (already at `destDir`) to the live data. The instance
// becomes exactly the backup. `dbPath` is optional (typed `string | undefined`)
// because uploads routes thread it through from an optional `BuildAppOptions`; a
// falsy value is rejected up front.
//
// Everything that can fail for an ordinary reason (no space, an unreadable file, a
// migration) happens first, on copies beside the live data. The swap is then only
// renames, and it is synchronous, so no request ever sees half of it.
export const applyRestore = async (holder: DbHolder, destDir: string, dbPath: string | undefined, dataDir: string): Promise<void> => {
  if (!dbPath) throw new Error('restore requires a file-backed database path')
  const uploads = join(dataDir, 'uploads')
  const tag = randomUUID()
  const incoming = { db: `${dbPath}.restore-${tag}`, uploads: `${uploads}.restore-${tag}` }
  const previous = { db: `${dbPath}.previous-${tag}`, uploads: `${uploads}.previous-${tag}` }

  try {
    await copyFile(join(destDir, 'homebox.db'), incoming.db)
    // A backup may have no `uploads/` (a fresh install).
    if (existsSync(join(destDir, 'uploads'))) await cp(join(destDir, 'uploads'), incoming.uploads, { recursive: true })
    else await mkdir(incoming.uploads, { recursive: true })
    const staged = createDb(incoming.db)
    try { runMigrations(staged) } finally { rawDb(staged).close() }

    swapLiveData(holder, dbPath, uploads, incoming, previous)
  } catch (err) {
    await removeRestoreFiles(incoming)
    throw err
  }
  await removeRestoreFiles(previous)
}

type RestoreFiles = { db: string; uploads: string }

const swapLiveData = (holder: DbHolder, dbPath: string, uploads: string, incoming: RestoreFiles, previous: RestoreFiles): void => {
  const moved: [from: string, to: string][] = []
  const move = (from: string, to: string) => {
    renameSync(from, to)
    moved.push([from, to])
  }
  rawDb(holder.current).pragma('wal_checkpoint(TRUNCATE)')
  rawDb(holder.current).close()
  try {
    move(dbPath, previous.db)
    // Already checkpointed into the main file, and a leftover would be replayed
    // into the restored database.
    for (const ext of ['-wal', '-shm']) rmSync(dbPath + ext, { force: true })
    if (existsSync(uploads)) move(uploads, previous.uploads)
    move(incoming.db, dbPath)
    move(incoming.uploads, uploads)
    holder.current = createDb(dbPath)
  } catch (err) {
    // Whatever opening the restored database left behind belongs to that file, not to
    // the one going back in its place.
    for (const ext of ['-wal', '-shm']) rmSync(dbPath + ext, { force: true })
    for (const [from, to] of moved.reverse()) renameSync(to, from)
    holder.current = createDb(dbPath)
    throw err
  }
}

// Best-effort: the outcome is already decided, so a leftover only costs space.
const removeRestoreFiles = async (files: RestoreFiles): Promise<void> => {
  for (const path of [files.db, `${files.db}-wal`, `${files.db}-shm`, files.uploads]) {
    await rm(path, { recursive: true, force: true }).catch(() => {})
  }
}

const countFiles = async (dir: string): Promise<number> => {
  try {
    const { readdir } = await import('node:fs/promises')
    return (await readdir(dir, { recursive: true })).length
  } catch {
    return 0
  }
}
