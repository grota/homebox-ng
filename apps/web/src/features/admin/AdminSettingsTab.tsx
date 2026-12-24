import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { trpc } from '../../api/trpc'
import { DETECTION_PROVIDERS, type DetectionProvider } from '@homebox/shared'
import { Button, Field, Input, LoadError } from '../../ui'

const storedModel = (config: unknown): string => {
  const model = (config as { model?: unknown } | null)?.model
  return typeof model === 'string' ? model : ''
}

// Instance-wide settings: max upload size, detection provider, and the provider
// sub-options persisted into the free-form `detectionConfig` object (read back by
// each provider in `apps/api/src/modules/detection`).
export function AdminSettingsTab() {
  const utils = trpc.useUtils()
  const { t } = useTranslation()
  const { data, isLoading, error } = trpc.instanceSettings.get.useQuery()
  const update = trpc.instanceSettings.update.useMutation()

  const [maxUploadMb, setMaxUploadMb] = useState(10)
  const [provider, setProvider] = useState<DetectionProvider>('google')
  const [model, setModel] = useState('')
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    if (!data) return
    setMaxUploadMb(data.maxUploadMb)
    setProvider(data.detectionProvider)
    setModel(storedModel(data.detectionConfig))
  }, [data])

  // A model name belongs to one provider, so it does not follow a switch: empty
  // means the new provider's default. Switching back brings the stored one back.
  const changeProvider = (next: DetectionProvider) => {
    setProvider(next)
    setModel(next === data?.detectionProvider ? storedModel(data.detectionConfig) : '')
  }

  const handleSave = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const detectionConfig = { model: model.trim() }
    await update.mutateAsync({ maxUploadMb, detectionProvider: provider, detectionConfig })
    setSaved(true)
    await utils.instanceSettings.get.invalidate()
  }

  if (isLoading) return <p>Loading…</p>
  // The form would show defaults, and saving it would replace the real settings.
  if (!data) return <LoadError error={error} />

  return (
    <div className="space-y-6">
      <h2 className="text-lg font-semibold">{t('admin.settings.title')}</h2>

      <form className="flex flex-col gap-4 max-w-[30rem]" onSubmit={handleSave}>
        <Field label={t('admin.settings.maxUploadMb')} htmlFor="admin-settings-max-upload">
          <Input
            id="admin-settings-max-upload"
            type="number"
            min={1}
            value={maxUploadMb}
            onChange={(e) => setMaxUploadMb(Number(e.target.value))}
          />
        </Field>

        <div className="flex flex-col gap-1">
          <span className="text-text-muted">{t('admin.settings.detectionProvider')}</span>
          <div className="flex gap-4">
            {DETECTION_PROVIDERS.map((p) => (
              <label key={p} className="flex items-center gap-1">
                <input
                  type="radio"
                  name="detectionProvider"
                  value={p}
                  checked={provider === p}
                  onChange={(e) => changeProvider(e.target.value as DetectionProvider)}
                />
                {t(`admin.settings.provider.${p}`)}
              </label>
            ))}
          </div>
        </div>

        <Field label={t('admin.settings.model')} htmlFor="admin-settings-model">
          <Input
            id="admin-settings-model"
            type="text"
            value={model}
            onChange={(e) => setModel(e.target.value)}
          />
        </Field>

        <Button type="submit" variant="primary" disabled={update.isPending} className="w-fit">
          {t('admin.settings.save')}
        </Button>
        {saved && <p role="status">{t('admin.settings.saved')}</p>}
        {update.error && <p role="alert">{update.error.message}</p>}
      </form>
    </div>
  )
}
