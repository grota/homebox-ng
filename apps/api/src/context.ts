import type { FastifyRequest, FastifyReply } from 'fastify'
import type { CreateFastifyContextOptions } from '@trpc/server/adapters/fastify'
import type { DrizzleDb } from '@homebox/db'
import { identify } from './auth/authenticate.js'
import { getLanUser, LAN_SESSION } from './auth/lanAccess.js'
import type { Maintenance } from './modules/system/maintenance.js'

// `viaLan` marks a visitor signed in by LAN access rather than with a password.
// `mustChangePassword` is never set for one: they do not have the password.
export type SessionUser = { id: number; role: 'admin' | 'user'; mustChangePassword?: boolean; viaLan?: boolean }
export type Context = { db: DrizzleDb; user: SessionUser | null; req: FastifyRequest; res: FastifyReply; dataDir: string; maintenance: Maintenance }
// Holds the live (swappable) DB. Restore swaps `holder.current` for a fresh
// connection, so per-request consumers (tRPC context, upload routes) must read
// the handle at request time rather than capture the original instance.
export type DbHolder = { current: DrizzleDb }

// Pulls the raw `session=<token>` value out of a Cookie/Set-Cookie header. The
// header may carry extra attributes (`; HttpOnly; SameSite=Lax; Path=/`), so we
// scan the `;`-separated parts and return the token for the `session` key.
export const parseSessionCookie = (cookieHeader: string | undefined): string | null => {
  if (!cookieHeader) return null
  for (const part of cookieHeader.split(';')) {
    const [key, ...rest] = part.trim().split('=')
    if (key === 'session') return rest.join('=')
  }
  return null
}

// A context factory bound to a DB holder. Called by the tRPC Fastify adapter for
// every request with `{ req, res, info }`. Resolves the current user from the `session`
// cookie (signed by SESSION_SECRET); unauthenticated requests get `user: null`,
// unless LAN access applies.
// The live DB is read from `holder.current` at call time so a restore that swaps
// the connection takes effect on the next request. `dataDir` locates the image
// store so detection/download handlers resolve relative paths against it.
// `maintenance` is the app's shared state for long-running admin work.
export const createContext = (holder: DbHolder, dataDir: string, maintenance: Maintenance) => async ({ req, res, info }: CreateFastifyContextOptions): Promise<Context> => {
  const db = holder.current
  let user = identify(req, db)
  // A LAN visitor with no valid session is signed in here, on the queries every page
  // load starts with. Never on a mutation: that must already carry the cookie, so
  // another website cannot make a LAN browser change anything (it is SameSite=Lax).
  // The procedure type decides, not the HTTP method, which a client may override.
  if (!user && info.type === 'query' && parseSessionCookie(req.headers.cookie) !== LAN_SESSION) {
    user = getLanUser(req, db)
    if (user) res.header('Set-Cookie', `session=${LAN_SESSION}; HttpOnly; SameSite=Lax; Path=/`)
  }
  return { db, user, req, res, dataDir, maintenance }
}
