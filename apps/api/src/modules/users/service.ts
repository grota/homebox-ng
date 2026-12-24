import { TRPCError } from '@trpc/server'
import type { DrizzleDb } from '@homebox/db'
import type { UserInput, UserUpdateInput } from '@homebox/shared'
import { hashPassword } from '../../auth/password.js'
import { invalidateUserSessions } from '../../auth/sessions.js'
import * as repo from './repo.js'
import type { Role, UserRow } from './repo.js'

export type UserDto = { id: number; name: string; email: string; role: Role; mustChangePassword: boolean }

const toDto = (row: UserRow): UserDto => ({ id: row.id, name: row.name, email: row.email, role: row.role, mustChangePassword: row.mustChangePassword })

export const listUsers = (db: DrizzleDb): UserDto[] => repo.listUsers(db).map(toDto)

export const createUser = async (db: DrizzleDb, input: UserInput): Promise<UserDto> => {
  if (repo.findByEmail(db, input.email)) throw new TRPCError({ code: 'CONFLICT' })
  const row = repo.createUser(db, {
    name: input.name,
    email: input.email,
    passwordHash: await hashPassword(input.password),
    role: input.role,
    mustChangePassword: true,
  })
  return toDto(row)
}

export const updateUser = async (db: DrizzleDb, id: number, input: UserUpdateInput): Promise<UserDto> => {
  const existing = repo.findById(db, id)
  if (!existing) throw new TRPCError({ code: 'NOT_FOUND' })
  if (input.email && input.email !== existing.email && repo.findByEmail(db, input.email)) {
    throw new TRPCError({ code: 'CONFLICT' })
  }

  const data: repo.UpdateUserData = {}
  if (input.name !== undefined) data.name = input.name
  if (input.email !== undefined) data.email = input.email
  if (input.role !== undefined) data.role = input.role
  if (input.password !== undefined) {
    data.passwordHash = await hashPassword(input.password)
    data.mustChangePassword = true
  }

  // After the hash above, which awaits: nothing can change the admins between this
  // check and the write.
  if (input.role === 'user') requireOtherAdmin(db, id)

  const row = db.transaction((tx) => {
    const t = tx as unknown as DrizzleDb
    // Whoever knew the old password may still be signed in with it.
    if (data.passwordHash !== undefined) invalidateUserSessions(t, id)
    return Object.keys(data).length > 0 ? repo.updateUser(t, id, data) : existing
  })
  return toDto(row)
}

// Without an admin nobody can reach the admin pages again, and setup does not
// reopen while any user exists. Returns another admin's id.
const requireOtherAdmin = (db: DrizzleDb, id: number): number => {
  const other = repo.findOtherAdminId(db, id)
  if (other === undefined) {
    throw new TRPCError({ code: 'CONFLICT', message: 'This is the only admin. Make someone else an admin first.' })
  }
  return other
}

// The user's items are kept and handed to a remaining admin: `items.created_by` is
// required and has no ON DELETE action, so a row still naming the user blocks the
// delete.
export const deleteUser = (db: DrizzleDb, id: number): { ok: true } => {
  if (!repo.findById(db, id)) throw new TRPCError({ code: 'NOT_FOUND' })
  const heir = requireOtherAdmin(db, id)
  db.transaction((tx) => {
    const t = tx as unknown as DrizzleDb
    repo.reassignItems(t, id, heir)
    repo.deleteUser(t, id)
  })
  return { ok: true }
}
