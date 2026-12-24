import { afterEach, describe, expect, it, vi } from 'vitest'
import { trpcClient } from '../src/api/trpc'

// Answers any request with as many results as the URL names procedures.
const stubFetch = () =>
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input), 'http://localhost')
    const result = { result: { data: null } }
    const body = url.searchParams.has('batch') ? url.pathname.split(',').map(() => result) : result
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  })

afterEach(() => vi.restoreAllMocks())

// Node refuses a request whose headers, URL included, pass 16 KB. "Select all" on a
// catalog of a few thousand items used to do that.
describe('trpcClient', () => {
  it('sends a query with a large input as a POST, with the input in the body', async () => {
    const fetchSpy = stubFetch()
    const ids = Array.from({ length: 5000 }, (_, i) => i + 1)

    await trpcClient.items.selectionSummary.query({ ids })

    const [url, init] = fetchSpy.mock.calls[0]
    expect(String(url).length).toBeLessThan(200)
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual({ ids })
    expect(init?.credentials).toBe('include')
  })

  it('keeps small queries together in one GET', async () => {
    const fetchSpy = stubFetch()

    await Promise.all([trpcClient.auth.me.query(), trpcClient.items.list.query({ page: 1 })])

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [url, init] = fetchSpy.mock.calls[0]
    expect(String(url)).toContain('/trpc/auth.me,items.list?batch=1')
    expect(init?.method).toBe('GET')
  })

  it('splits a batch whose URL would grow too long', async () => {
    const fetchSpy = stubFetch()

    await Promise.all(Array.from({ length: 8 }, () => trpcClient.items.list.query({ search: 'x'.repeat(1900) })))

    expect(fetchSpy.mock.calls.length).toBeGreaterThan(1)
    for (const [url] of fetchSpy.mock.calls) expect(String(url).length).toBeLessThanOrEqual(8000)
  })
})
