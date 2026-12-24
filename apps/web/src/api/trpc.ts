import { createTRPCReact, httpBatchLink, httpLink, splitLink } from '@trpc/react-query'
import type { AppRouter } from '@homebox/api'

// Typed tRPC hooks for the whole app. `AppRouter` is the router type re-exported
// by the already-built `@homebox/api` package.
export const trpc = createTRPCReact<AppRouter>()

// The client used by the `trpc.Provider` in `AppProviders`. `credentials: 'include'`
// is required so the httpOnly `session` cookie set by the backend is sent on every
// request.
const http = {
  url: '/trpc',
  fetch: (input: RequestInfo | URL | string, init?: RequestInit) => fetch(input, { ...init, credentials: 'include' }),
}

// A query's input travels in the URL, and Node refuses a request whose headers pass
// 16 KB: about 2,300 selected items. A query with a large input goes as a POST
// instead, on its own, and the batches of the rest are kept well under the limit.
const LARGE_INPUT = 2_000
const MAX_URL_LENGTH = 8_000

export const trpcClient = trpc.createClient({
  links: [
    splitLink({
      condition: (op) => op.type === 'query' && encodeURIComponent(JSON.stringify(op.input ?? null)).length > LARGE_INPUT,
      true: httpLink({ ...http, methodOverride: 'POST' }),
      false: httpBatchLink({ ...http, maxURLLength: MAX_URL_LENGTH }),
    }),
  ],
})
