import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { createDb, runMigrations, instanceSettings, users } from '../src/index'

let db: ReturnType<typeof createDb>
beforeAll(() => {
  db = createDb(':memory:')
  runMigrations(db)
})

describe('db schema', () => {
  it('creates the core tables', () => {
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]
    const set = new Set(names.map(n => n.name))
    expect(['users','sessions','locations','item_types','items','tags','item_tags','images','user_settings'].every(t => set.has(t))).toBe(true)
  })
  it('enforces a non-null item name', () => {
    expect(() => db.prepare('INSERT INTO items (name) VALUES (NULL)').run()).toThrow()
  })
  it('new migration adds instance_settings + users.must_change_password', () => {
    const db = createDb(':memory:')
    runMigrations(db)
    // instance_settings row is not auto-seeded here (the api layer seeds it); the
    // table is just queryable.
    expect(() => db.select().from(instanceSettings).all()).not.toThrow()
    const name = 'Alice'
    const email = 'alice@example.com'
    const passwordHash = 'a'.repeat(64)
    const insert = db.insert(users).values({ name, email, passwordHash, role: 'user' }).returning().get()
    expect(insert.mustChangePassword).toBe(false)
  })
  it('re-keys an existing search index by item id', () => {
    const db = createDb(':memory:')
    runMigrations(db)
    // Rows as they were before 0013: a rowid that has nothing to do with the item.
    const insert = db.prepare("INSERT INTO items_fts (item_id, name, description, tags, custom_fields, type_name, location_path) VALUES (?, ?, '', '', '', '', '')")
    insert.run(41, 'lamp')
    insert.run(7, 'chair')

    const migration = readFileSync(new URL('../drizzle/0013_key_items_fts_by_rowid.sql', import.meta.url), 'utf8')
    for (const statement of migration.split('--> statement-breakpoint')) db.prepare(statement).run()

    expect(db.prepare('SELECT rowid, item_id, name FROM items_fts ORDER BY rowid').all()).toEqual([
      { rowid: 7, item_id: 7, name: 'chair' },
      { rowid: 41, item_id: 41, name: 'lamp' },
    ])
    expect(db.prepare("SELECT rowid FROM items_fts WHERE items_fts MATCH 'lamp'").all()).toEqual([{ rowid: 41 }])
  })
  it('indexes the custom-field value lookups', () => {
    // `tbl_name` is part of the assertion, not decoration: index names are global
    // in SQLite, so a correctly-named index on the WRONG table would otherwise
    // pass while leaving `WHERE field_id = ?` a scan — which is the whole point of
    // the migration.
    const rows = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name = 'item_custom_field_values'").all() as { name: string }[]
    const set = new Set(rows.map(n => n.name))
    // `field_id` answers "how many values does this field hold", which gates
    // every destructive field operation; `item_id` answers the per-item read.
    expect(set.has('idx_icfv_field_id')).toBe(true)
    expect(set.has('idx_icfv_item_id')).toBe(true)
  })
})
