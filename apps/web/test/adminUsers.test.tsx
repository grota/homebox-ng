import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}))

// Stub the tRPC router so the tab renders without a backend. The mutation fns
// and `invalidate` are created HERE (not at module top level) because `vi.mock`
// is hoisted above the file's `const`s; they're re-exposed under `__test` so the
// test body can assert on them.
vi.mock('../src/api/trpc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/trpc')>()
  const invalidate = vi.fn()
  // The create mutation resolves to the API's UserDto; `mustChangePassword: true`
  // is what drives the "share this one-time temp password" banner.
  const createMutateAsync = vi.fn(async (input: any) => ({
    id: 2,
    name: input.name,
    email: input.email,
    role: input.role,
    mustChangePassword: true,
  }))
  const updateMutateAsync = vi.fn(async (input: any) => input)
  const deleteMutate = vi.fn()
  const failure = { delete: null as { message: string } | null }
  const me = { id: 99, viaLan: false }

  return {
    ...actual,
    trpc: {
      Provider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
      useUtils: () => ({ users: { list: { invalidate } } }),
      auth: { me: { useQuery: () => ({ data: me, isLoading: false }) } },
      users: {
        list: {
          useQuery: () => ({
            data: [{ id: 1, name: 'Alice', email: 'a@b.co', role: 'admin', mustChangePassword: false }],
            isLoading: false,
          }),
        },
        create: { useMutation: () => ({ mutate: vi.fn(), mutateAsync: createMutateAsync, isPending: false, error: null }) },
        update: { useMutation: () => ({ mutate: vi.fn(), mutateAsync: updateMutateAsync, isPending: false, error: null }) },
        delete: { useMutation: () => ({ mutate: deleteMutate, mutateAsync: vi.fn(), isPending: false, error: failure.delete }) },
      },
    },
    __test: { createMutateAsync, updateMutateAsync, deleteMutate, failure, me, invalidate },
  }
})

import { AdminUsersTab } from '../src/features/admin/AdminUsersTab'

beforeEach(() => vi.clearAllMocks())

describe('AdminUsersTab', () => {
  it('lists users', async () => {
    render(<AdminUsersTab />)
    expect(await screen.findByText(/Alice/)).toBeInTheDocument()
  })

  it('creates a user and surfaces the one-time temp password', async () => {
    const m = (await import('../src/api/trpc')) as any
    render(<AdminUsersTab />)

    fireEvent.change(await screen.findByLabelText('admin.users.name'), { target: { value: 'Bob' } })
    fireEvent.change(screen.getByLabelText('admin.users.email'), { target: { value: 'bob@c.co' } })
    fireEvent.change(screen.getByLabelText('admin.users.tempPassword'), { target: { value: 'secret123' } })
    fireEvent.click(screen.getByRole('button', { name: 'admin.users.create' }))

    await waitFor(() =>
      expect(m.__test.createMutateAsync).toHaveBeenCalledWith({
        name: 'Bob',
        email: 'bob@c.co',
        password: 'secret123',
        role: 'user',
      }),
    )
    expect(await screen.findByTestId('temp-password')).toHaveTextContent('secret123')
    await waitFor(() => expect(m.__test.invalidate).toHaveBeenCalled())
  })

  // Resetting your own password here would sign you out with the new one on screen.
  it('offers no password reset on your own row, unless you came in over the LAN', async () => {
    const { me } = ((await import('../src/api/trpc')) as any).__test
    const reset = () => screen.queryByRole('button', { name: 'admin.users.resetPassword' })
    const { rerender } = render(<AdminUsersTab />)
    expect(reset()).toBeInTheDocument()

    me.id = 1
    rerender(<AdminUsersTab />)
    expect(reset()).not.toBeInTheDocument()

    me.viaLan = true
    rerender(<AdminUsersTab />)
    expect(reset()).toBeInTheDocument()
    Object.assign(me, { id: 99, viaLan: false })
  })

  it('asks before removing a user, and shows why a removal was refused', async () => {
    const m = (await import('../src/api/trpc')) as any
    m.__test.failure.delete = { message: 'This is the only admin.' }
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<AdminUsersTab />)

    fireEvent.click(await screen.findByRole('button', { name: 'admin.users.remove' }))
    expect(confirmSpy).toHaveBeenCalled()
    expect(m.__test.deleteMutate).not.toHaveBeenCalled()

    confirmSpy.mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: 'admin.users.remove' }))
    expect(m.__test.deleteMutate).toHaveBeenCalledWith({ id: 1 }, expect.anything())
    expect(screen.getByRole('alert')).toHaveTextContent('This is the only admin.')

    confirmSpy.mockRestore()
    m.__test.failure.delete = null
  })
})
