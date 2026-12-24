import type { DrizzleDb } from '@homebox/db'
import type { FastifyRequest } from 'fastify'
import { parseSessionCookie, type SessionUser } from '../context.js'
import { getLanUser, LAN_SESSION } from './lanAccess.js'
import { getSessionUser } from './sessions.js'

// The user behind a request's `session` cookie, or null. Shared by tRPC and the raw
// routes, so all of them accept the same sessions.
export const identify = (req: FastifyRequest, db: DrizzleDb): SessionUser | null => {
  const token = parseSessionCookie(req.headers.cookie)
  if (!token) return null
  if (token === LAN_SESSION) return getLanUser(req, db)
  return getSessionUser(db, token, process.env.SESSION_SECRET ?? '')
}

// What a raw route (uploads, photos, backups) uses: the user, unless they still have
// to replace a temporary password. tRPC applies the same rule in `protectedProcedure`.
export const authenticate = (req: FastifyRequest, db: DrizzleDb): SessionUser | null => {
  const user = identify(req, db)
  return user?.mustChangePassword ? null : user
}
