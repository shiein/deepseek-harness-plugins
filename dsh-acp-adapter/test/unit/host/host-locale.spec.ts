import type { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { hostLocale, watchHostLocale } from '../../../src/host/composition/host-locale.ts'

function host(preference?: string) {
  const describe = vi.fn(() => [{ ns: 'locale', value: { preference } }])
  const ctx = { get: () => ({ describe }) } as unknown as Context
  let notify!: (ns: string) => void
  let dispose!: () => void
  watchHostLocale(ctx, {
    on(name: string, callback: typeof notify) {
      expect(name).toBe('settings/document-updated')
      notify = callback
    },
    effect(register: () => typeof dispose) {
      dispose = register()
    },
  } as unknown as Context)
  return {
    ctx,
    describe,
    notify,
    dispose,
    set: (value?: string) => {
      preference = value
    },
  }
}

it('shares only the redacted locale per host until a locale update or settings disposal', () => {
  const first = host()
  const second = host('en')
  expect(hostLocale(first.ctx)).toBeUndefined()
  first.notify('models')
  expect(hostLocale(first.ctx)).toBeUndefined()
  expect(first.describe).toHaveBeenCalledExactlyOnceWith({ redactSecrets: true })
  expect(hostLocale(second.ctx)).toBe('en')
  first.set('zh-CN')
  first.notify('locale')
  expect(hostLocale(first.ctx)).toBe('zh-CN')
  expect(hostLocale(second.ctx)).toBe('en')
  first.set()
  first.dispose()
  expect(hostLocale(first.ctx)).toBeUndefined()
  expect(first.describe).toHaveBeenCalledTimes(3)
  expect(second.describe).toHaveBeenCalledTimes(1)
})

it('retries unavailable settings and discards a removed preference', () => {
  const h = host('zh')
  h.describe.mockImplementationOnce(() => {
    throw new Error('settings disposing')
  })
  expect(hostLocale(h.ctx)).toBeUndefined()
  expect(hostLocale(h.ctx)).toBe('zh')
  h.describe.mockReturnValue([])
  h.notify('locale')
  expect(hostLocale(h.ctx)).toBeUndefined()
  expect(h.describe).toHaveBeenCalledTimes(3)
})
