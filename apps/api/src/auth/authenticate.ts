import type { DrizzleDb } from '@homebox/db'
import type { FastifyRequest } from 'fastify'
import { parseSessionCookie, type SessionUser } from '../context.js'
import { getLanUser, LAN_SESSION } from './lanAccess.js'
import { getSessionUser } from './sessions.js'

// The user behind a request's `session` cookie, or null. Shared by tRPC and the raw
// upload and backup routes, so all of them accept the same sessions.
export const authenticate = (req: FastifyRequest, db: DrizzleDb): SessionUser | null => {
  const token = parseSessionCookie(req.headers.cookie)
  if (!token) return null
  if (token === LAN_SESSION) return getLanUser(req, db)
  return getSessionUser(db, token, process.env.SESSION_SECRET ?? '')
}
