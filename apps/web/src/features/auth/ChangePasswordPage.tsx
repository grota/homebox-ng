import { useState } from 'react'
import type { FormEvent } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { trpc } from '../../api/trpc'
import { useAuth } from '../../lib/auth'
import { Button, Field, Input } from '../../ui'

// Password-change screen. Opened from Settings, and forced by `RequireAuth` on a
// user whose `auth.me` returns `mustChangePassword: true` (a newly-created/invited
// account, or one whose password an admin reset).
export function ChangePasswordPage() {
  const { user } = useAuth()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const navigate = useNavigate()

  const changePassword = trpc.auth.changePassword.useMutation()
  const utils = trpc.useUtils()

  // A LAN visitor is on the shared account and does not have its password.
  if (!user || user.viaLan) return <Navigate to="/" replace />

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    await changePassword.mutateAsync({ current, next })
    // The server reset the flag, so `RequireAuth` has to re-read it before we leave,
    // and the settings it refused until now can load.
    await Promise.all([utils.auth.me.invalidate(), utils.settings.get.invalidate()])
    navigate('/')
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-3 max-w-[30rem] mx-auto my-4">
      <h1>Change password</h1>
      <p className="text-sm text-text-muted">This signs you out on your other devices.</p>

      <Field label="Current password" htmlFor="current-password">
        <Input
          id="current-password"
          type="password"
          autoComplete="current-password"
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
        />
      </Field>

      <Field label="New password" htmlFor="new-password">
        <Input
          id="new-password"
          type="password"
          autoComplete="new-password"
          value={next}
          onChange={(e) => setNext(e.target.value)}
        />
      </Field>

      <Button type="submit" variant="primary" disabled={changePassword.isPending}>
        Change password
      </Button>

      {changePassword.error && <p role="alert" className="text-text-muted">{changePassword.error.message}</p>}
    </form>
  )
}
