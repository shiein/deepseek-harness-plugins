/** §10 目录按需取回。保存的仅为本会话候选键，不保存参数、身份或 Mock 值。 */
import { createElement as h, useMemo, useState } from 'react'
import { accessChoices, samples } from '../shared/offline.ts'
import type { Variant } from '../shared/offline.ts'
import { localRoute } from '../shared/route.ts'
import { roleScene, splitScene } from '../shared/roles.ts'
import type { Catalog, CatalogPage, PanelPreview } from './protocol.ts'
import type { PanelController } from './view-model.ts'

type Translate = (key: string) => string
type Run = (key: string, task: (signal: AbortSignal) => Promise<string | undefined>) => void
interface Actions { t: Translate; run: Run; pending: boolean }
const row = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5, margin: '6px 0' }
const control = { font: 'inherit', color: 'inherit', padding: '4px 7px', borderRadius: 5, minWidth: 0,
  border: '1px solid var(--dsw-alias-border-l2, #8886)', background: 'transparent', maxWidth: '100%' }
const button = { ...control, cursor: 'pointer' }
const active = { ...button, color: 'var(--dsw-alias-link, #3878df)', borderColor: 'currentColor',
  background: 'rgba(56,120,223,.08)' }
type Change = { target: { value: string } }

export function RoleTabs({ preview, refresh, t, run, pending }: Actions & {
  preview: PanelPreview; refresh: PanelController['refresh']
}) {
  const { role, data } = splitScene(preview.scenario)
  const choices = preview.dataScenes ?? []
  const compatible = !data || choices.includes(data)
  const change = (scenario: string) => run('refresh:' + preview.previewId, async () => {
    const reply = await refresh({ previewId: preview.previewId, scenario })
    if (!reply.ok) return reply.error.message
    if (reply.value.status !== 'ok' || reply.value.scenario !== scenario) {
      return reply.value.diagnostics.map(item => item.message).join(' · ') || t('switchFailed')
    }
    return undefined
  })
  return h('div', null,
    h('div', { style: row, role: 'group', 'aria-label': t('role') },
      h('strong', null, t('role')),
      preview.roles?.map(name => h('button', { key: name, style: role === name ? active : button,
        'aria-pressed': role === name, disabled: pending || !compatible || name === role,
        onClick: () => change(roleScene(name, data)) }, name))),
    !compatible ? h('div', null, t('legacyRole')) : null,
    h('label', { style: row }, t('data'),
      h('select', { style: control, disabled: pending, value: preview.scenario ?? '',
        onChange: (e: Change) => change(e.target.value) },
      !preview.scenario ? h('option', { disabled: true, value: '' }, t('switchScenario')) : null,
      role ? h('option', { value: roleScene(role, '') }, t('noData')) : null,
      choices.map(name => h('option', { key: name, value: role ? roleScene(role, name) : name }, name)),
      preview.availableScenarios?.filter(name => !choices.includes(name))
        .map(name => h('option', { key: name, value: name }, name + ' · ' + t('complete'))))),
    h('div', { style: { opacity: .78 } }, t('simulation')))
}

export function OfflineControls({ preview, refresh, openInBrowser, t, run, pending }: Actions & {
  preview: PanelPreview; refresh: PanelController['refresh']; openInBrowser: PanelController['openInBrowser']
}) {
  const profile = preview.offline
  if (!profile) return null
  const choices = accessChoices(profile)
  const { variant } = profile
  const change = (delta: Partial<Variant>, clear = false) => run('refresh:' + preview.previewId, async () => {
    const reply = await refresh({ previewId: preview.previewId, variant: { ...variant, ...delta },
      ...(clear ? { clearTemporary: true } : {}) })
    if (!reply.ok) return reply.error.message
    if (reply.value.status !== 'ok') {
      return reply.value.diagnostics.map(item => item.message).join(' · ') || t('switchFailed')
    }
    return undefined
  })
  return h('div', { style: { width: '100%' } },
    choices.length ? h('div', { style: row, role: 'group', 'aria-label': t('role') },
      h('strong', null, t('role')),
      choices.map(access => h('button', { key: access, style: access === variant.access ? active : button,
        disabled: pending || access === variant.access, 'aria-pressed': access === variant.access,
        onClick: () => change({ access }) }, access.startsWith('role:') ? access.slice(5) : t(access)))) : null,
    h('div', { style: row },
      h('label', { style: row }, 'Mock',
        h('select', { style: control, value: variant.sample, disabled: pending,
          onChange: (e: Change) => {
            const sample = samples.find(value => value === e.target.value)
            if (sample) change({ sample })
          } }, samples.filter(key => key !== 'original' || profile.assist)
            .map(key => h('option', { key, value: key }, t('sample_' + key))))),
      h('button', { style: button, disabled: pending, onClick: () => change({ sample: 'normal' }, true) },
        t('resetMock')),
      profile.overlay ? h('button', { style: variant.reveal ? active : button, disabled: pending,
        'aria-pressed': variant.reveal, onClick: () => change({ reveal: !variant.reveal }) }, t('overlay')) : null,
      preview.url ? h('button', { style: button,
        onClick: () => run('display:' + preview.previewId, async () => {
          await openInBrowser(new URL('/__dsh_preview/display', preview.url).href)
          return undefined
        }) }, t('display')) : null),
    h('div', { style: { opacity: .78 } }, t('offlineNote'),
      variant.sample === 'interactive' ? t('interactiveNote') : null,
      profile.login && !preview.roles?.length ? t('loginNote') : null))
}

export function PageCatalog({ controller, t, run, pending }: Actions & { controller: PanelController }) {
  const [catalog, setCatalog] = useState<Catalog | undefined>(undefined)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState('')
  const [route, setRoute] = useState('')
  const [mode, setMode] = useState('file')
  const [role, setRole] = useState('')
  const [data, setData] = useState('')
  const [limit, setLimit] = useState(20)
  const [favorites, setFavorites] = useState<string[]>([])
  const [recent, setRecent] = useState<string[]>([])
  const load = () => run('catalog', async signal => {
    const reply = await controller.catalog()
    if (!reply.ok) return reply.error.message
    if (signal.aborted) return
    setCatalog(reply.value)
    setSelected('')
    return undefined
  })
  const rows = useMemo(() => (catalog?.apps ?? []).flatMap(app => app.pages.map(page => {
    const key = JSON.stringify([app.id, page.registered, page.file, page.route])
    const rank = favorites.includes(key) ? -2 : recent.includes(key) ? recent.indexOf(key) : 100
    return { key, page, app, rank }
  })).filter(({ app, page }) => [app.id, app.root, page.title, page.file, page.route].join(' ')
    .toLowerCase().includes(query.trim().toLowerCase())).sort((a, b) => a.rank - b.rank),
  [catalog, favorites, recent, query])
  const pick = (key: string, page: CatalogPage) => {
    setSelected(selected === key ? '' : key)
    setRoute(page.route ?? '')
    setMode(page.registered ? 'registered' : page.route ? 'route' : 'file')
    setRole('')
    setData('')
  }
  return h('details', { style: { marginBottom: 10 },
    onToggle: (e: { currentTarget: { open: boolean } }) => {
      if (e.currentTarget.open && !catalog) load()
    } },
  h('summary', { style: { cursor: 'pointer', fontWeight: 600 } }, t('catalog')),
  h('div', { style: row }, h('input', { type: 'search', value: query, style: { ...control, flex: 1 },
    placeholder: t('search'), 'aria-label': t('search'),
    onChange: (e: Change) => { setQuery(e.target.value); setLimit(20) } }),
  h('button', { style: button, disabled: pending, onClick: load }, pending ? t('working') : t('rescan'))),
  catalog?.limited ? h('div', null, t('partial')) : null,
  catalog && !rows.length ? h('div', null, t('noPages')) : null,
  h('div', { style: { maxHeight: '44vh', overflowY: 'auto' } },
    rows.slice(0, limit).map(({ app, page, key }) => {
      const favorite = favorites.includes(key)
      const launch = () => run('catalog', async signal => {
        let target
        if (mode === 'registered') target = { kind: 'registered', id: page.registered }
        else if (mode === 'file') target = { kind: 'file', path: page.file }
        else {
          try { localRoute({ path: route.trim() }) } catch { return t('routeRequired') }
          target = { kind: 'route', path: route.trim(), ...(mode === 'layout' ? { layout: true } : {}) }
        }
        const scenario = role ? roleScene(role, data) : data
        const reply = await controller.open({ target: JSON.stringify(target), projectId: app.id,
          catalog: true, ...(scenario ? { scenario } : {}) }, signal)
        if (signal.aborted) return
        if (!reply.ok) return reply.error.message
        if (reply.value.status !== 'ok') {
          return reply.value.diagnostics.map(d => [d.message, d.hint].filter(Boolean).join(' ')).join(' · ')
            || reply.value.status
        }
        setRecent(prev => [key, ...prev.filter(k => k !== key)].slice(0, 8))
        return undefined
      })
      return h('div', { key, style: { borderBottom: '1px solid var(--dsw-alias-border-l3, #8883)' } },
        h('div', { style: row },
          h('button', { style: favorite ? active : button, title: t('pin'), 'aria-pressed': favorite,
            onClick: () => setFavorites(prev => favorite ? prev.filter(k => k !== key) : [key, ...prev]) },
          favorite ? '★' : '☆'),
          h('button', { style: { ...button, border: 0, flex: 1, textAlign: 'left', overflowWrap: 'anywhere' },
            'aria-expanded': selected === key, onClick: () => pick(key, page) },
          h('strong', null, page.title), recent.includes(key) ? ' · ' + t('recent') : '',
          h('div', { style: { opacity: .72 } }, [app.root, page.route, page.file].filter(Boolean).join(' · ')))),
        selected !== key ? null : h('div', { style: row },
          page.route ? h('select', { style: control, 'aria-label': t('mode'), value: mode,
            onChange: (e: Change) => setMode(e.target.value) },
          h('option', { value: 'file' }, t('file')), h('option', { value: 'route' }, t('route')),
          page.layout ? h('option', { value: 'layout' }, t('layout')) : null) : null,
          page.route && mode !== 'file' ? h('input', { style: control, 'aria-label': t('path'), value: route,
            onChange: (e: Change) => setRoute(e.target.value) }) : null,
          app.roles?.length ? h('select', { style: control, 'aria-label': t('role'), value: role,
            onChange: (e: Change) => setRole(e.target.value) },
          h('option', { value: '' }, t('role')), app.roles.map(r => h('option', { key: r, value: r }, r))) : null,
          app.dataScenes?.length ? h('select', { style: control, 'aria-label': t('data'), value: data,
            onChange: (e: Change) => setData(e.target.value) },
          h('option', { value: '' }, role ? t('noData') : t('data')),
          app.dataScenes.map(d => h('option', { key: d, value: d }, d))) : null,
          h('button', { style: active, disabled: pending, onClick: launch }, t('openSuggestion'))))
    })),
  rows.length > limit ? h('button', { style: button, onClick: () => setLimit(limit + 20) }, t('more')) : null)
}
