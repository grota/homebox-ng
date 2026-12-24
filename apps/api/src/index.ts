import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import fastifyStatic from '@fastify/static'
import { createDb, runMigrations } from '@homebox/db'
import { loadEnv } from './env.js'
import { assertWritableDataDir } from './dataDir.js'
import { buildApp } from './server.js'

// Resolve the built SPA regardless of whether we run from `src/` (tsx) or
// `dist/` (compiled `start`). `apps/api/{src|dist}/index.{ts,js}` two levels up
// lands in `apps/`, then `/web/dist`.
const webDist = join(fileURLToPath(new URL('.', import.meta.url)), '../../web/dist')

const env = loadEnv()

// Creates the data and database directories if they are missing (better-sqlite3
// refuses to create the database's parent), and fails here — with the uid and the
// `chown` in the message — when they exist but this process cannot write them. A
// bind-mounted `data/` owned by another user is the case, and everything
// downstream of it fails with an error that hides the cause.
assertWritableDataDir(env.DATA_DIR, env.DATABASE_PATH)

const db = createDb(env.DATABASE_PATH)
runMigrations(db)

const app = buildApp({
  db,
  dataDir: env.DATA_DIR,
  dbPath: env.DATABASE_PATH,
  logLevel: env.LOG_LEVEL,
  lanAccess: env.LAN_ACCESS,
})

// In the image this process is PID 1, and Node with no `SIGTERM` listener ignores
// the signal there: `docker stop` then waits out its 10s timeout and SIGKILLs the
// container (exit 137, no shutdown output). Registering the listener is the whole
// fix, and `app.close()` is what makes it worth doing — in-flight requests finish
// and the SQLite handle closes. Registered before `listen` so a signal that lands
// while the detection providers are still loading is caught too.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    app.log.info(`${signal} received, shutting down`)
    app.close().catch(() => {}).then(() => process.exit(0))
  })
}

// Serve the built SPA. `@fastify/static` registers a `GET /*` wildcard, but
// find-my-way prioritises the more-specific `/trpc/:path`, `/upload/image`, and
// `/file/*` routes already registered by `buildApp`, so none are shadowed.
await app.register(fastifyStatic, { root: webDist, prefix: '/' })

// SPA fallback: any non-asset GET that isn't an API route serves `index.html`
// so client-side routes (`/`, `/setup`, `/login`, `/items/:id`, …) reload
// cleanly. Real asset paths (`.js`/`.css`/`.jpg`) are served by @fastify/static
// when present; a missing asset 404s instead of getting HTML.
const isAsset = (pathname: string) => /\.[a-z0-9]+$/i.test(pathname)
app.setNotFoundHandler(async (req, reply) => {
  if ((req.method === 'GET' || req.method === 'HEAD') && !isAsset(req.url.split('?')[0])) {
    return reply.sendFile('index.html')
  }
  return reply.code(404).send({ error: 'Not found' })
})

await app.listen({ port: env.PORT, host: '0.0.0.0' })

// One line naming the values that are only knowable from outside the process, the
// log level among them — so `LOG_LEVEL=debug` proves it took effect instead of
// being taken on trust. Fastify logs its own "Server listening at …" above this;
// both are `info`, so both vanish at `warn` and `silent`.
app.log.info(
  { dataDir: env.DATA_DIR, dbPath: env.DATABASE_PATH, logLevel: env.LOG_LEVEL, lanAccess: env.LAN_ACCESS !== null },
  'homebox-ng ready',
)
