import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}))

// Stub the tRPC router so the tab renders without a backend. `updateMutateAsync`
// and `invalidate` are created HERE (not at module top level) because `vi.mock`
// is hoisted above the file's `const`s; they're re-exposed under `__test` so the
// test body can assert on the persisted payload.
vi.mock('../src/api/trpc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/trpc')>()
  const invalidate = vi.fn()
  const updateMutateAsync = vi.fn(async (input: any) => input)
  // React Query keeps a stable reference across renders; the component's
  // hydration `useEffect` depends on `[data]`, so the mock must too, otherwise
  // the effect re-runs every render and resets the edited fields.
  const failure = { load: null as { message: string } | null }
  const settingsData = { maxUploadMb: 10, detectionProvider: 'google', detectionConfig: { model: 'gemini-x' } }

  return {
    ...actual,
    trpc: {
      Provider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
      useUtils: () => ({ instanceSettings: { get: { invalidate } } }),
      instanceSettings: {
        get: {
          useQuery: () => failure.load ? { data: undefined, isLoading: false, error: failure.load } : { data: settingsData, isLoading: false, error: null },
        },
        update: { useMutation: () => ({ mutate: vi.fn(), mutateAsync: updateMutateAsync, isPending: false, error: null }) },
      },
    },
    __test: { updateMutateAsync, invalidate, failure },
  }
})

import { AdminSettingsTab } from '../src/features/admin/AdminSettingsTab'

beforeEach(() => vi.clearAllMocks())

describe('AdminSettingsTab', () => {
  it('persists the edited settings via update', async () => {
    const m = (await import('../src/api/trpc')) as any
    render(<AdminSettingsTab />)

    fireEvent.change(await screen.findByLabelText('admin.settings.maxUploadMb'), { target: { value: '25' } })
    fireEvent.click(screen.getByRole('radio', { name: 'admin.settings.provider.local' }))
    fireEvent.change(screen.getByLabelText('admin.settings.model'), { target: { value: 'mymodel' } })
    fireEvent.click(screen.getByRole('button', { name: 'admin.settings.save' }))

    await waitFor(() =>
      expect(m.__test.updateMutateAsync).toHaveBeenCalledWith({
        maxUploadMb: 25,
        detectionProvider: 'local',
        detectionConfig: { model: 'mymodel' },
      }),
    )
    await waitFor(() => expect(m.__test.invalidate).toHaveBeenCalled())
  })

  // The form's defaults look like settings, and saving them would replace the real ones.
  it('shows the error instead of the form when the settings did not load', async () => {
    const m = (await import('../src/api/trpc')) as any
    m.__test.failure.load = { message: 'boom' }
    render(<AdminSettingsTab />)
    m.__test.failure.load = null

    expect(screen.getByRole('alert')).toHaveTextContent('boom')
    expect(screen.queryByRole('button', { name: 'admin.settings.save' })).not.toBeInTheDocument()
  })

  it('does not carry a model name over to another provider', async () => {
    render(<AdminSettingsTab />)
    const model = await screen.findByLabelText('admin.settings.model')
    expect(model).toHaveValue('gemini-x')

    fireEvent.click(screen.getByRole('radio', { name: 'admin.settings.provider.openai' }))
    expect(model).toHaveValue('')

    // A switch made by mistake costs nothing.
    fireEvent.click(screen.getByRole('radio', { name: 'admin.settings.provider.google' }))
    expect(model).toHaveValue('gemini-x')
  })
})
