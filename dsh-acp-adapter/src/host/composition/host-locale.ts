import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'

// describe() projects every plugin schema. Keep only the language, and only
// while the injected settings service and its invalidation listener are live.
interface LocaleCache {
  current?: { preference: string | undefined }
}
const locales = new WeakMap<Context, LocaleCache>()

export function watchHostLocale(ctx: Context, settingsScope: Context): void {
  const cache: LocaleCache = {}
  settingsScope.on('settings/document-updated', (ns) => {
    if (ns === 'locale') delete cache.current
  })
  settingsScope.effect(() => {
    locales.set(ctx, cache)
    return () => {
      if (locales.get(ctx) === cache) locales.delete(ctx)
    }
  })
}

/** The Host can localize literal ACP labels when the user has set a DSH language. */
export function hostLocale(ctx: Context | undefined): string | undefined {
  if (!ctx) return undefined
  const cache = locales.get(ctx)
  if (cache?.current) return cache.current.preference
  try {
    const settings = ctx.get('settings', false)
    if (!settings) return undefined
    const value = settings.describe({ redactSecrets: true }).find((row) => row.ns === 'locale')?.value
    const preference =
      value !== null && typeof value === 'object' && 'preference' in value && typeof value.preference === 'string'
        ? value.preference
        : undefined
    if (cache) cache.current = { preference }
    return preference
  } catch {
    // Optional presentation services can be disposing during a catalog read.
    return undefined
  }
}
