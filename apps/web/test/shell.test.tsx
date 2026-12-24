import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}))

// The active user's role, mutable so the admin nav item can be toggled.
let mockRole: string = 'user'
let mockViaLan = false
const logout = vi.hoisted(() => ({ mutate: vi.fn(), error: null as { message: string } | null }))

// `Shell` now reads the current user via `useAuth`, so mock the tRPC module
// (auth.me) — otherwise the real client would attempt a network call.
vi.mock('../src/api/trpc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/trpc')>()
  return {
    ...actual,
    trpc: {
      Provider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
      auth: {
        me: { useQuery: () => ({ data: { id: 1, email: 'a@b.co', name: 'A', role: mockRole, viaLan: mockViaLan }, isLoading: false }) },
        logout: { useMutation: () => ({ ...logout, isPending: false }) },
      },
    },
  }
})

import { Shell } from '../src/app/Shell'

describe('Shell', () => {
  beforeEach(() => {
    mockRole = 'user'
    mockViaLan = false
    logout.mutate.mockClear()
    logout.error = null
  })

  it('renders a hamburger drawer toggle for narrow viewports', () => {
    render(<MemoryRouter><Shell /></MemoryRouter>)
    expect(screen.getByTestId('drawer-toggle')).toBeInTheDocument()
  })

  it('shows the Admin nav link to an admin', () => {
    mockRole = 'admin'
    render(<MemoryRouter><Shell /></MemoryRouter>)
    expect(screen.getByRole('link', { name: 'nav.admin' })).toBeInTheDocument()
  })

  it('hides the Admin nav link from a non-admin', () => {
    mockRole = 'user'
    render(<MemoryRouter><Shell /></MemoryRouter>)
    expect(screen.queryByRole('link', { name: 'nav.admin' })).not.toBeInTheDocument()
  })

  it('offers a LAN visitor a way to sign in as themselves', () => {
    mockViaLan = true
    render(<MemoryRouter><Shell /></MemoryRouter>)
    expect(screen.getByRole('link', { name: 'nav.signIn' })).toHaveAttribute('href', '/login')
    expect(screen.queryByRole('button', { name: 'nav.signOut' })).not.toBeInTheDocument()
  })

  it('offers someone who signed in with a password a way to sign out instead', () => {
    render(<MemoryRouter><Shell /></MemoryRouter>)
    expect(screen.queryByRole('link', { name: 'nav.signIn' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'nav.signOut' }))
    expect(logout.mutate).toHaveBeenCalled()
  })

  // On a shared device, a sign-out that quietly failed leaves the account open.
  it('says when signing out failed', () => {
    logout.error = { message: 'boom' }
    render(<MemoryRouter><Shell /></MemoryRouter>)
    expect(screen.getByRole('alert')).toHaveTextContent('boom')
  })

  // The inverse of the assertion this test used to make, and deliberately so. The
  // shell used to cap every page at `max-w-6xl`, which on a 1880px window threw
  // away ~730px of margin — measured — and pinned the catalog to four columns
  // because the grid could not get any wider. A catalogue grid and a location tree
  // want that room; a form wants a readable measure. So the measure moved onto the
  // pages that need it and the shell states nothing.
  //
  // This is the test that has to fail if someone puts a global cap back, which is
  // why it asserts the absence as well as the presence.
  it('leaves the content container uncapped, so each page declares its own measure', () => {
    render(<MemoryRouter><Shell /></MemoryRouter>)
    const content = screen.getByTestId('content')
    expect(content).toHaveClass('px-4', 'w-full', 'py-6')
    expect(content).not.toHaveClass('max-w-6xl')
    expect(content).not.toHaveClass('mx-auto')
  })
})
