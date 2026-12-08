/**
 * Client-half checks: the shipped bundle's delivery path and window state,
 * driven through the debug runtime the bundle exposes for exactly this purpose.
 *
 * The bundle is loaded in a VM with a stubbed module loader, React and Client
 * context, then the same `ask()` / `setDelivery()` / `moveTo()` calls the
 * rendered controls use are exercised.
 *
 * Run: node scripts/check-client.mjs
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  source,
  sleep,
  tick,
  waitFor,
  findByClass,
  findAllByClass,
  findByProp,
  observable,
  ReactStub,
  storageStub,
  boot,
  pointerAt,
  // boot/builds the VM instance; the rest are shared with scripts/preview.mjs
} from './harness.mjs'
import { STORE_KEYS } from '../index.js'

let failures = 0
function check(label, actual, expected) {
  const ok = Object.is(actual, expected)
  if (!ok) failures += 1
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}: ${JSON.stringify(actual)}${ok ? '' : ` (expected ${JSON.stringify(expected)})`}`)
}
function includes(label, haystack, needle) {
  const ok = typeof haystack === 'string' && haystack.includes(needle)
  if (!ok) failures += 1
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}: ${JSON.stringify(haystack)}${ok ? '' : ` (expected to include ${JSON.stringify(needle)})`}`)
}
/** The local calendar day the client buckets its counters into. */
function localDayKey(date) {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}
function todayKey() {
  return localDayKey(new Date())
}
/** A local day key `offset` days from today. */
function dayKeyOffset(offset) {
  const now = new Date()
  return localDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset))
}
/** Collect every rendered element with the given tag (`input`, `textarea`, ...). */function findAllByTag(node, tag, out = []) {
  if (!node || typeof node !== 'object') return out
  if (node.type === tag) out.push(node)
  for (const child of node.children ?? []) findAllByTag(child, tag, out)
  return out
}
/** Expand nested function components (the React stub renders only what it is given). */
function expandTree(node) {
  if (!node || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map(expandTree)
  if (typeof node.type === 'function') return expandTree(node.type(node.props ?? {}))
  return { ...node, children: (node.children ?? []).map(expandTree) }
}
// --- activation ---------------------------------------------------------

{
  const booted = await boot({})
  check('overlay slot injected', booted.injects.includes('shell.overlay'), true)
  check('settings slot injected', booted.injects.includes('settings.section'), true)
  check('composer slot injected', booted.injects.includes('conversation.input.overlay'), true)
  check('four slot entries', booted.registrations.length, 4)
  check('input bar slot injected', booted.injects.includes('conversation.input.left'), true)
  const overlay = booted.registrations.find((item) => item.entry.name === 'shell.overlay')
  const settings = booted.registrations.find((item) => item.entry.name === 'settings.section')
  const bridge = booted.registrations.find((item) => item.entry.name === 'conversation.input.overlay')
  const inputBar = booted.registrations.find((item) => item.entry.name === 'conversation.input.left')
  check('overlay entry id', overlay?.entry.id, 'dsh-nudge')
  check('settings entry id', settings?.entry.id, 'dsh-nudge')
  check('composer bridge entry id', bridge?.entry.id, 'dsh-nudge')
  check('input bar entry id', inputBar?.entry.id, 'dsh-nudge')
  check(
    'input bar keeps the all entry while nothing is pinned',
    Boolean(findByClass(inputBar?.Component?.({}), 'dsh-nudge-bar-all-btn')),
    true,
  )
  check('composer bridge renders no DOM', bridge?.Component?.({}), null)
  check('settings label is lazy and localized', typeof settings?.entry.label, 'function')
  includes('settings label text', settings?.entry.label?.(), '状态')
  check('debug runtime exposed', typeof booted.runtime?.ask, 'function')
  check('default delivery is steer', booted.runtime.effectiveDelivery(), 'steer')
  check('initial phase', booted.runtime.getSnapshot().phase, 'idle')
  check('no session yet', booted.runtime.getSnapshot().target, undefined)
  check('built-in presets loaded', booted.runtime.getSnapshot().presets.length, 3)
}

// --- 1.3 no open conversation ------------------------------------------

{
  const booted = await boot({})
  booted.runtime.ask()
  const state = booted.runtime.getSnapshot()
  check('no session: error phase', state.phase, 'error')
  includes('no session: message', state.error, '没有打开的会话')
  check('no session: nothing delivered', booted.calls.prompt.length, 0)
}

// --- 1.1 / 2.3 delivery -------------------------------------------------

{
  const booted = await boot({})
  booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '测试会话', retainedBy: { mainView: 1 } } } })
  await tick()
  const started = booted.runtime.ask()
  await tick()
  check('ask accepted', started, true)
  check('prompt sent once', booted.calls.prompt.length, 1)
  const request = booted.calls.prompt[0].request
  check('default maps to steer ("直接打断")', request.mode, 'steer')
  check('target session', request.sessionId, 'A')
  includes('answer goes to the selected preset text', request.content[0].text, '简述一下')
  check('request identity minted', /^nudge-/.test(request.requestId), true)
  check('waiting phase', booted.runtime.getSnapshot().phase, 'waiting')

  // 1.4 / 7.3.2 throttle: a second click while waiting delivers nothing.
  booted.runtime.ask()
  check('second click blocked while waiting', booted.calls.prompt.length, 1)

  // The turn runs and closes; the window reports 已返回 after the settle delay.
  booted.statusMap.set(new Map([['A', { running: true }]]))
  booted.statusMap.set(new Map([['A', { running: false }]]))
  check(
    'running then idle: answered',
    await waitFor(() => booted.runtime.getSnapshot().phase === 'done', { timeout: 4000 }),
    true,
  )
  check('answered: timestamp recorded', typeof booted.runtime.getSnapshot().lastAt, 'number')
}

// --- usage counters: per local day, no estimates -----------------------

{
  const booted = await boot({})
  booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '统计会话', retainedBy: { mainView: 1 } } } })
  await tick()
  check('stats: nothing before use', booted.runtime.getSnapshot().stats.days[todayKey()], undefined)
  booted.runtime.ask()
  await tick()
  const written = JSON.parse(booted.localStorage.getItem('dsh-nudge:stats'))
  check('stats: a send is counted', written.days[todayKey()].send, 1)
  check('stats: the snapshot carries it', booted.runtime.getSnapshot().stats.days[todayKey()].send, 1)
  check('stats: a send is not a write', written.days[todayKey()].insert, undefined)
  check('stats: a send credits the chosen prompt', written.days[todayKey()].presets.brief, 1)

  // The settings section shows today's number under the matching label.
  const Settings = booted.registrations.find((item) => item.entry.name === 'settings.section').Component
  const tree = expandTree(Settings())
  const values = (findAllByClass(tree, 'dsh-nudge-stat-value') ?? []).map((node) => node.children?.[0])
  const valueLabels = (findAllByClass(tree, 'dsh-nudge-stat-label') ?? []).map((node) => node.children?.[0])
  check('stats: today splits two ways, not three', values.length, 2)
  check('stats: today counts the quick input and the note', valueLabels.join('|'), '快捷输入|批注')
  check('stats: a send counts as one quick input', values[0], '1')
  check('stats: today leaves the untouched counter at zero', values[1], '0')
  check('stats: the section is not empty', (findAllByClass(tree, 'dsh-nudge-stats') ?? []).length, 1)
}

{
  const booted = await boot({})
  const writes = []
  booted.sandbox.document = composerFocus()
  booted.runtime.attachComposer({ readDraft: () => '', setDraft: (value) => writes.push(value) })
  booted.runtime.ask()
  const written = JSON.parse(booted.localStorage.getItem('dsh-nudge:stats'))
  check('stats: a composer write is counted', written.days[todayKey()].insert, 1)
  check('stats: a composer write is not a send', written.days[todayKey()].send, undefined)
  check('stats: a write credits the chosen prompt', written.days[todayKey()].presets.brief, 1)
  check('stats: the write happened', writes.length, 1)
}

{
  const booted = await boot({})
  booted.runtime.setQuick(true)
  booted.sandbox.getSelection = selectionStub('统计这一句', { nodeType: 1, closest: () => null })
  booted.runtime.captureSelection()
  booted.runtime.addAnnotation()
  const written = JSON.parse(booted.localStorage.getItem('dsh-nudge:stats'))
  check('stats: a new note is counted', written.days[todayKey()].annotation, 1)
  check('stats: a note is not a send', written.days[todayKey()].send, undefined)
  check('stats: a note credits no prompt', written.days[todayKey()].presets, undefined)
  booted.runtime.captureSelection()
  booted.runtime.quickReply('agree')
  const after = JSON.parse(booted.localStorage.getItem('dsh-nudge:stats'))
  check('stats: the quick answer counts as a note too', after.days[todayKey()].annotation, 2)
}

{
  // A malformed record is normalized on read, and the counters survive a
  // Host restore (the loopback port changes, the numbers do not).
  const seeded = storageStub()
  seeded.setItem(
    'dsh-nudge:stats',
    JSON.stringify({
      days: {
        invalid: { send: 9 },
        '2026-01-02': { send: 2, insert: -1, extra: 8 },
        '2026-01-01': { annotation: 3 },
      },
    }),
  )
  const booted = await boot({ storage: seeded })
  const stats = booted.runtime.getSnapshot().stats
  check('stats: an invalid day key is dropped', stats.days.invalid, undefined)
  check('stats: a valid count is kept', stats.days['2026-01-02'].send, 2)
  check('stats: a negative count is dropped', stats.days['2026-01-02'].insert, undefined)
  check('stats: an unknown field is dropped', stats.days['2026-01-02'].extra, undefined)
  check('stats: another day is kept', stats.days['2026-01-01'].annotation, 3)

  booted.runtime._debug.applySettingsStore({ stats: { days: { '2026-02-03': { insert: 4 } } } })
  check(
    'stats: a Host record is adopted',
    JSON.parse(booted.localStorage.getItem('dsh-nudge:stats')).days['2026-02-03'].insert,
    4,
  )
}

// --- the 15-day dashboard: trend + prompt ranking ----------------------

{
  const seeded = storageStub()
  seeded.setItem(
    'dsh-nudge:stats',
    JSON.stringify({
      days: {
        [dayKeyOffset(0)]: { send: 2, annotation: 1, presets: { brief: 2 } },
        [dayKeyOffset(-1)]: { insert: 3, presets: { brief: 1, fast: 2 } },
        [dayKeyOffset(-14)]: { send: 1, presets: { 'four-line': 1 } },
        [dayKeyOffset(-15)]: { send: 9, presets: { brief: 9 } },
      },
    }),
  )
  const booted = await boot({ storage: seeded })
  const Settings = booted.registrations.find((item) => item.entry.name === 'settings.section').Component
  const tree = expandTree(Settings())
  check('dashboard: usage leads the settings page', String(tree.children?.[1]?.props?.className ?? '').includes('dsh-nudge-stats-group'), true)
  const headings = (findAllByClass(tree, 'dsh-nudge-settings-section-title') ?? []).map(
    (node) => node.children?.[0],
  )
  check('settings: sections follow the window modules', headings.join('|'), '批注|快捷输入|外观')
  const sideTopTitle = (findAllByClass(tree, 'dsh-nudge-stats-side-head') ?? [])[0]?.children?.[0]?.children?.[0]
  check('settings: the ranking uses the window term', sideTopTitle, '快捷输入 Top 3')
  const help = findAllByClass(tree, 'dsh-nudge-settings-section')
  check('settings: three grouped sections', help.length, 3)
  check(
    'settings: note switches lead the settings sections',
    (findAllByClass(help[0], 'dsh-nudge-toggle') ?? []).length,
    2,
  )
  const autoPasteRow = (findAllByClass(help[0], 'dsh-nudge-toggle') ?? []).find(
    (row) => row.props?.['data-setting'] === 'autopaste',
  )
  check(
    'settings: auto-paste copy says when it applies',
    String(findAllByClass(autoPasteRow, 'dsh-nudge-toggle-desc')?.[0]?.children?.[0] ?? '').startsWith('启用后'),
    true,
  )
  const deliveryRow = findByClass(tree, 'dsh-nudge-settings-inline')
  check('settings: send mode stays on one row', Boolean(deliveryRow), true)
  check(
    'settings: send mode drops the separate description line',
    (findAllByClass(deliveryRow, 'dsh-nudge-toggle-desc') ?? []).length,
    0,
  )
  check(
    'settings: both send modes remain one click away',
    (findAllByClass(deliveryRow, 'dsh-nudge-chip') ?? []).length,
    2,
  )
  check(
    'settings: prompts live in the quick-input section',
    (findAllByClass(help[1], 'dsh-nudge-preset-toolbar') ?? []).length,
    1,
  )
  const promptFold = (findAllByClass(help[1], 'dsh-nudge-settings-fold') ?? [])[0]
  check('settings: the prompt editor starts collapsed', promptFold?.type, 'details')
  check('settings: send behavior stays outside the fold', findByProp(promptFold, 'data-setting', 'turbo'), null)

  const appearanceSection = help[2]
  const frameRow = findByClass(appearanceSection, 'dsh-nudge-settings-inline')
  check('settings: border row drops its description line', (findAllByClass(frameRow, 'dsh-nudge-toggle-desc') ?? []).length, 0)
  check(
    'settings: border offers a no-outline choice',
    (findAllByClass(frameRow, 'dsh-nudge-chip') ?? [])[0]?.children?.[0],
    '无',
  )
  const colorRow = (findAllByClass(appearanceSection, 'dsh-nudge-settings-inline') ?? [])[1]
  const colorChips = findAllByClass(colorRow, 'dsh-nudge-chip') ?? []
  check('settings: the answer colour offers six choices', colorChips.length, 6)
  check(
    'settings: every colour chip is named',
    colorChips.map((chip) => chip.children?.[1]).join('|'),
    '玫|梅|靛|蓝|青|玉',
  )
  check(
    'settings: every colour chip carries its swatch',
    (findAllByClass(colorRow, 'dsh-nudge-swatch') ?? []).length,
    6,
  )
  const tipsFold = (findAllByClass(appearanceSection, 'dsh-nudge-settings-fold') ?? [])[0]
  check('settings: the status editor starts collapsed', tipsFold?.type, 'details')
  check(
    'settings: the status editor lives under appearance',
    (findAllByClass(tipsFold, 'dsh-nudge-tip-row') ?? []).length,
    booted.runtime.getSnapshot().tips.length,
  )
  check('settings: the page no longer says 口径', JSON.stringify(tree).includes('口径'), false)
  const side = (findAllByClass(tree, 'dsh-nudge-stats-side') ?? [])[0]
  const sideOrder = (side?.children ?? []).map((node) => String(node?.props?.className ?? ''))
  check(
    'dashboard: today sits in the sidebar above the ranking',
    sideOrder[0].includes('dsh-nudge-stats-today') && sideOrder[1].includes('dsh-nudge-stats-side-head'),
    true,
  )
  check('trend: the chart is drawn', (findAllByClass(tree, 'dsh-nudge-chart-svg') ?? []).length, 1)
  check('trend: one hover target per day', (findAllByClass(tree, 'dsh-nudge-chart-hit') ?? []).length, 15)
  check(
    'trend: both series are drawn as straight lines',
    (findAllByClass(tree, 'dsh-nudge-chart-line') ?? []).map((node) => node.props.className).join('|'),
    'dsh-nudge-chart-line note|dsh-nudge-chart-line input',
  )
  check(
    'trend: the path has no curve command, so no value is invented between days',
    (findAllByClass(tree, 'dsh-nudge-chart-line') ?? []).every((node) => !/[CQ]/.test(String(node.props.d))),
    true,
  )
  check('trend: both series keep a soft fill', (findAllByClass(tree, 'dsh-nudge-chart-area') ?? []).length, 2)
  check(
    'trend: a marker for every day that carries a count',
    (findAllByClass(tree, 'dsh-nudge-chart-point') ?? []).length,
    4,
  )
  check('trend: gridlines give the scale', (findAllByClass(tree, 'dsh-nudge-chart-grid') ?? []).length, 2)
  const total = (findAllByClass(tree, 'dsh-nudge-stats-total') ?? [])[0]?.children?.[0]
  check('trend: the total names its window', total, '近 15 天共 7 次')

  const topItems = findAllByClass(tree, 'dsh-nudge-top-item') ?? []
  check('top: three prompts ranked', topItems.length, 3)
  check(
    'top: labels run from most to least used',
    topItems.map((node) => (findAllByClass(node, 'dsh-nudge-top-label') ?? [])[0]?.children?.[0]).join('|'),
    '简述|快一点|四行',
  )
  check(
    'top: counts match the window',
    topItems
      .map((node) => (findAllByClass(node, 'dsh-nudge-top-count') ?? [])[0]?.children?.[0])
      .join('|'),
    '3 次|2 次|1 次',
  )
  check(
    'top: rank badges are numbered',
    topItems
      .map((node) => (findAllByClass(node, 'dsh-nudge-top-rank') ?? [])[0]?.children?.[0])
      .join('|'),
    '1|2|3',
  )
  check(
    'top: the share line is an absolute, checkable sum',
    (findAllByClass(tree, 'dsh-nudge-stats-share') ?? [])[0]?.children?.[0],
    '这 3 条合计 6 次',
  )
  check('top: the legend calls the series by its page term', (findAllByClass(tree, 'dsh-nudge-chart-legend-item') ?? []).map((node) => node.children?.[1]).join('|'), '快捷输入|批注')
}

{
  // No counters at all: the board keeps its shape and says so in place.
  const booted = await boot({})
  const Settings = booted.registrations.find((item) => item.entry.name === 'settings.section').Component
  const tree = expandTree(Settings())
  check('empty: the chart explains itself', (findAllByClass(tree, 'dsh-nudge-chart-empty') ?? []).length, 1)
  check('empty: no prompt ranking is claimed', (findAllByClass(tree, 'dsh-nudge-top-item') ?? []).length, 0)
  check('empty: the side panel says so', (findAllByClass(tree, 'dsh-nudge-stats-side-empty') ?? []).length, 1)
}

{
  // Older stats have day totals but no per-prompt detail; say that instead of
  // claiming no prompt was ever used.
  const seeded = storageStub()
  seeded.setItem('dsh-nudge:stats', JSON.stringify({ days: { [dayKeyOffset(0)]: { send: 2 } } }))
  const booted = await boot({ storage: seeded })
  const Settings = booted.registrations.find((item) => item.entry.name === 'settings.section').Component
  const tree = expandTree(Settings())
  const note = (findAllByClass(tree, 'dsh-nudge-stats-side-empty') ?? [])[0]?.children?.[0]
  check('top: an upgraded record explains the missing breakdown', note, '快捷输入明细从本次更新后开始记录。')
}

// --- window border width ------------------------------------------------

{
  const booted = await boot({})
  const overlay = booted.registrations.find((item) => item.entry.name === 'shell.overlay')
  const cardStyle = () => findByClass(expandTree(overlay.Component()), 'dsh-nudge-card')?.props?.style?.['--dn-frame']
  check('frame: default is the standard width', booted.runtime.getSnapshot().frame, 2)
  check('frame: the window carries it as a custom property', cardStyle(), '2px')
  const stylesheet = String(findAllByTag(expandTree(overlay.Component()), 'style')?.[0]?.children?.[0] ?? '')
  check(
    'frame: the window and the pill both draw their border from it',
    (stylesheet.match(/border:var\(--dn-frame\) solid var\(--dn-accent-edge\)/g) ?? []).length,
    2,
  )
  check('frame: thicker is accepted', booted.runtime.setFrame(3), true)
  check('frame: thicker lands in the state', booted.runtime.getSnapshot().frame, 3)
  check('frame: thicker is persisted', booted.localStorage.getItem('dsh-nudge:frame'), '3')
  check('frame: the window follows the setting', cardStyle(), '3px')
  includes('frame: the switch says so in words', booted.runtime.getSnapshot().flash, '窗口边框：粗')
  check('frame: thinner is accepted', booted.runtime.setFrame(1), true)
  check('frame: thinner is persisted', booted.localStorage.getItem('dsh-nudge:frame'), '1')
  check('frame: no border is accepted', booted.runtime.setFrame(0), true)
  check('frame: no border lands in the state', booted.runtime.getSnapshot().frame, 0)
  check('frame: no border is persisted', booted.localStorage.getItem('dsh-nudge:frame'), '0')
  check('frame: the window drops its outline', cardStyle(), '0px')
  includes('frame: the switch says so in words', booted.runtime.getSnapshot().flash, '窗口边框：无')
  check('frame: the default drops the key', booted.runtime.setFrame(2) && booted.localStorage.getItem('dsh-nudge:frame'), null)
  check('frame: an unknown width is refused', booted.runtime.setFrame(4), false)
  check('frame: a refused width leaves the state alone', booted.runtime.getSnapshot().frame, 2)
  booted.runtime.setFrame(1)
  const settings = booted.registrations.find((item) => item.entry.name === 'settings.section')
  const groups = findAllByClass(expandTree(settings.Component()), 'dsh-nudge-settings-group') ?? []
  const frameGroup = groups.find((group) => group.children?.[0]?.children?.[0] === '窗口边框')
  const chips = findAllByClass(frameGroup, 'dsh-nudge-chip') ?? []
  check('frame: the settings offer four widths', chips.length, 4)
  check('frame: every chip names its width', chips.map((chip) => chip.children?.[0]).join('|'), '无|细|标准|粗')
  check(
    'frame: the chosen width is the pressed one',
    chips.map((chip) => chip.props['aria-pressed']).join('|'),
    'false|true|false|false',
  )
  chips[0].props.onClick()
  check('frame: the no-border chip sets it', booted.runtime.getSnapshot().frame, 0)
  chips[3].props.onClick()
  check('frame: a chip click sets it', booted.runtime.getSnapshot().frame, 3)
}

// --- the answer colour ---------------------------------------------------

// One setting drives both surfaces: the highlight painted in the transcript
// and the 记为答案 button that paints it. The pair travels as custom
// properties on the root, because the highlighted text lives outside this
// plugin's own tree.

{
  const booted = await boot({})
  const overlay = booted.registrations.find((item) => item.entry.name === 'shell.overlay')
  const css = () => String(findAllByTag(expandTree(overlay.Component()), 'style')?.[0]?.children?.[0] ?? '')
  check('answer colour: plum by default', booted.runtime.getSnapshot().answerColor, 'plum')
  check('answer colour: the default pair reaches the page', css().includes('--dsh-nudge-answer-bg:#f7e6ff'), true)
  check(
    'answer colour: the button reads the same pair',
    css().includes('background:var(--dsh-nudge-answer-fill,#7e5690)'),
    true,
  )
  check('answer colour: teal is accepted', booted.runtime.setAnswerColor('teal'), true)
  check('answer colour: it lands in the state', booted.runtime.getSnapshot().answerColor, 'teal')
  check('answer colour: it is persisted', booted.localStorage.getItem('dsh-nudge:answerColor'), 'teal')
  check('answer colour: the page follows it', css().includes('--dsh-nudge-answer-fill:#047879'), true)
  includes('answer colour: the switch says so in words', booted.runtime.getSnapshot().flash, '答案颜色：青')
  check(
    'answer colour: the default drops the key',
    booted.runtime.setAnswerColor('plum') && booted.localStorage.getItem('dsh-nudge:answerColor'),
    null,
  )
  check('answer colour: an unknown id is refused', booted.runtime.setAnswerColor('pink'), false)
  check('answer colour: a refused id leaves the state alone', booted.runtime.getSnapshot().answerColor, 'plum')
  const settings = booted.registrations.find((item) => item.entry.name === 'settings.section')
  const groups = findAllByClass(expandTree(settings.Component()), 'dsh-nudge-settings-group') ?? []
  const group = groups.find((node) => node.children?.[0]?.children?.[0] === '答案颜色')
  const chips = findAllByClass(group, 'dsh-nudge-chip') ?? []
  chips[2]?.props?.onClick?.()
  check('answer colour: a chip click sets it', booted.runtime.getSnapshot().answerColor, 'indigo')
  check('answer colour: the click is persisted', booted.localStorage.getItem('dsh-nudge:answerColor'), 'indigo')
}

// --- the official selection action yields while notes are on -------------

{
  const booted = await boot({})
  const overlay = booted.registrations.find((item) => item.entry.name === 'shell.overlay')
  const sheets = () =>
    (findAllByTag(expandTree(overlay.Component()), 'style') ?? [])
      .map((node) => String(node?.children?.[0] ?? ''))
      .join('\n')
  check('selection: the official action is left alone at rest', sheets().includes('data-text-interaction-surface'), false)
  booted.runtime.setQuick(true)
  check(
    'selection: notes take the selection over',
    sheets().includes('[data-text-interaction-surface]{display:none!important}'),
    true,
  )
  booted.runtime.setQuick(false)
  check('selection: turning notes off hands the selection back', sheets().includes('data-text-interaction-surface'), false)
}

// --- 2.2 explicit queue mode --------------------------------------------

{
  const booted = await boot({})
  booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '会话 A', retainedBy: { mainView: 1 } } } })
  await tick()
  check('delivery switch accepted', booted.runtime.setDelivery('followup'), true)
  check('effective delivery', booted.runtime.effectiveDelivery(), 'followup')
  check('switching delivery says so in words', booted.runtime.getSnapshot().flash, '发送方式：排队')
  check('turbo toggle says so in words', booted.runtime.setTurbo(true) && booted.runtime.getSnapshot().flash, '急速模式：开')
  check('quick toggle says so in words', booted.runtime.setQuick(true) && booted.runtime.getSnapshot().flash, '快速批注：开')
  booted.runtime.ask()
  await tick()
  check('queue maps to queue', booted.calls.prompt[0].request.mode, 'queue')
  check('override persisted', booted.localStorage.getItem('dsh-nudge:delivery'), 'followup')
}

// --- 6.3 agent waiting for the user ------------------------------------

{
  const booted = await boot({})
  booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '会话 A', retainedBy: { mainView: 1 } } } })
  booted.statusMap.set(new Map([['A', { running: true, pendingInteraction: { kind: 'question' } }]]))
  await tick()
  booted.runtime.ask()
  const state = booted.runtime.getSnapshot()
  check('pending question: refused', state.phase, 'error')
  includes('pending question: reason', state.error, 'agent 正在等待你的回答')
  check('pending question: nothing delivered', booted.calls.prompt.length, 0)
}

// --- 6.1 / 6.2 failure reporting ---------------------------------------

{
  const booted = await boot({
    promptResult: { ok: false, error: { code: 'session/not-found', message: 'gone' } },
  })
  booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '会话 A', retainedBy: { mainView: 1 } } } })
  await tick()
  booted.runtime.ask()
  await tick()
  const state = booted.runtime.getSnapshot()
  check('closed session: error phase', state.phase, 'error')
  includes('closed session: reason', state.error, '会话已结束或已归档')
}

{
  const booted = await boot({
    promptResult: { ok: false, error: { code: 'gateway/internal', message: 'boom' } },
  })
  booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '会话 A', retainedBy: { mainView: 1 } } } })
  await tick()
  booted.runtime.ask()
  await tick()
  const state = booted.runtime.getSnapshot()
  includes('delivery failure: reason', state.error, '发送失败')
  includes('delivery failure: host detail kept', state.error, 'boom')
}

// --- probe presets: flat picker + settings CRUD -------------------------

{
  const booted = await boot({})
  booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '会话 A', retainedBy: { mainView: 1 } } } })
  await tick()
  check('selected preset accepted', booted.runtime.setPreset('four-line'), true)
  check('unknown preset refused', booted.runtime.setPreset('nope'), false)
  check('preset persisted', booted.localStorage.getItem('dsh-nudge:preset'), 'four-line')
  booted.runtime.ask()
  await tick()
  const text = booted.calls.prompt[0].request.content[0].text
  includes('preset text delivered', text, 'Goal / Done / Next / Needs you')
  check('preset labels are flat strings', typeof booted.runtime.getSnapshot().presets[0].label, 'string')
}

// --- settings CRUD ------------------------------------------------------

{
  const booted = await boot({})
  const added = booted.runtime.addPreset('播报', '说说现在的情况')
  check('add preset accepted', added.ok, true)
  check('preset count grows', booted.runtime.getSnapshot().presets.length, 4)
  const stored = JSON.parse(booted.localStorage.getItem('dsh-nudge:presets'))
  check('presets persisted', stored.length, 4)
  includes('new preset persisted text', JSON.stringify(stored), '说说现在的情况')
  check('selection follows the new preset', booted.runtime.getSnapshot().presetId, added.id)

  check('update preset accepted', booted.runtime.updatePreset(added.id, { label: '情况', text: '现在进展如何？' }).ok, true)
  const updated = booted.runtime.getSnapshot().presets.find((preset) => preset.id === added.id)
  check('update applied label', updated.label, '情况')
  check('update applied text', updated.text, '现在进展如何？')

  check('empty text refused', booted.runtime.addPreset('', '   ').ok, false)
  check('remove preset accepted', booted.runtime.removePreset(added.id), true)
  check('preset count back', booted.runtime.getSnapshot().presets.length, 3)

  check('reset presets', booted.runtime.resetPresets(), undefined)
  check('reset restores builtin ids', JSON.stringify(booted.runtime.getSnapshot().presets.map((preset) => preset.id)), '["brief","fast","four-line"]')

  // Every preset can go: an empty list is a real, reachable state now.
  booted.runtime.removePreset('fast')
  booted.runtime.removePreset('four-line')
  check('the second-to-last preset can be removed', booted.runtime.removePreset('brief'), true)
  check('an empty list is allowed', booted.runtime.getSnapshot().presets.length, 0)
  check('the empty list is persisted', JSON.parse(booted.localStorage.getItem('dsh-nudge:presets')).length, 0)
  check('adding works again from empty', booted.runtime.addPreset('重来', '再来一条').ok, true)
  check('the count comes back after re-adding', booted.runtime.getSnapshot().presets.length, 1)
}

// --- in-window quick add: chip opens a title + body form ----------------

{
  const booted = await boot({})
  const { runtime } = booted
  const View = booted.registrations.find((item) => item.entry.name === 'shell.overlay').Component
  check('quick add: button rendered', Boolean(findByClass(View(), 'dsh-nudge-chip-add')), true)
  check('quick add: presets come first', findAllByClass(View(), 'dsh-nudge-chip')[0]?.props?.className.includes('dsh-nudge-chip-add'), false)
  check('quick add: form closed at rest', findByClass(View(), 'dsh-nudge-quick-add'), null)
  check('quick add: opening accepted', runtime.startNudgeDraft(), true)
  check('quick add: form rendered', Boolean(findByClass(View(), 'dsh-nudge-quick-add')), true)
  check('quick add: title field rendered', Boolean(findByProp(View(), 'placeholder', '标题')), true)
  check('quick add: body field rendered', Boolean(findByProp(View(), 'placeholder', '正文')), true)
  runtime.setNudgeDraftLabel('日报')
  runtime.setNudgeDraftText('今天做了什么')
  check('quick add: saved', runtime.saveNudgeDraft().ok, true)
  check('quick add: form closed after save', findByClass(View(), 'dsh-nudge-quick-add'), null)
  const added = runtime.getSnapshot().presets.find((preset) => preset.label === '日报')
  check('quick add: preset stored', added?.text, '今天做了什么')
  check('quick add: count grows', runtime.getSnapshot().presets.length, 4)
  runtime.startNudgeDraft()
  runtime.setNudgeDraftLabel('空')
  runtime.setNudgeDraftText('  ')
  check('quick add: empty body refused', runtime.saveNudgeDraft().ok, false)
  check('quick add: error surfaced', Boolean(findByClass(View(), 'dsh-nudge-settings-error')), true)
  check('quick add: failed draft stays open', runtime.getSnapshot().nudgeDraftOpen, true)
  check('quick add: cancel closes', runtime.cancelNudgeDraft(), true)
  check('quick add: cancel discards', runtime.getSnapshot().presets.length, 4)
}

// --- in-window edit: drag to reorder, click one to change it --------------

{
  const booted = await boot({})
  const { runtime } = booted
  const View = booted.registrations.find((item) => item.entry.name === 'shell.overlay').Component
  const ids = () => runtime.getSnapshot().presets.map((preset) => preset.id)
  const chips = () => findAllByClass(View(), 'dsh-nudge-chip')
  const chip = () =>
    findAllByClass(View(), 'dsh-nudge-chip').find((item) => item.props['data-preset-id'] !== undefined)
  check(
    'edit: the button follows add',
    chips()
      .map((item) => item.props.className.includes('dsh-nudge-chip-edit'))
      .join('|'),
    'false|false|false|false|true',
  )
  check('edit: mode is off at rest', runtime.getSnapshot().nudgeEditing, false)
  runtime.startNudgeDraft()
  check('edit: arming the mode accepted', runtime.setNudgeEditing(true), true)
  check('edit: arming the mode closes the add form', Boolean(findByClass(View(), 'dsh-nudge-quick-add')), false)
  check(
    'edit: the row says so',
    findAllByClass(View(), 'dsh-nudge-presets')[0]?.props?.className,
    'dsh-nudge-presets editing',
  )
  check('edit: every live chip is a handle', (findAllByClass(View(), 'dsh-nudge-chip-drag') ?? []).length, 3)
  check('edit: arming alone keeps the order', ids().join(','), 'brief,fast,four-line')
  // A handle keeps the resting pill's box: same classes, same capped label,
  // no halves. Anything that widens it would rewrap the row on arming.
  const handles = findAllByClass(View(), 'dsh-nudge-chip-drag') ?? []
  check(
    'edit: every handle keeps the pill box',
    handles.every((item) => item.props.className.includes('dsh-nudge-chip-pill') && (findAllByClass(item, 'dsh-nudge-chip-label') ?? []).length === 1),
    true,
  )
  check('edit: no handle keeps the halves', handles.some((item) => (findAllByClass(item, 'dsh-nudge-chip-side') ?? []).length > 0), false)

  // A press that never travels is a click on that entry: it opens the editor.
  const node = {
    setPointerCapture() {},
    releasePointerCapture() {},
    classList: { add() {}, remove() {} },
    style: {},
    getBoundingClientRect: () => ({ left: 10, top: 10, width: 80, height: 28 }),
  }
  // One render tree for the whole press: a drag lives in the instance a press
  // started on, exactly like the mounted window.
  const pressed = chip()
  pressed.props.onPointerDown(pointerAt(20, 20, node, node))
  pressed.props.onPointerUp(pointerAt(20, 20, node, node))
  check('edit: a press opens that entry', runtime.getSnapshot().nudgeEditId, 'brief')
  check('edit: the form renders', Boolean(findByClass(View(), 'dsh-nudge-quick-edit')), true)
  check('edit: the title comes pre-filled', Boolean(findByProp(View(), 'value', '简述')), true)
  check(
    'edit: the body comes pre-filled',
    Boolean(findByProp(View(), 'value', runtime.getSnapshot().presets[0].text)),
    true,
  )
  runtime.setNudgeEditLabel('简述2')
  runtime.setNudgeEditText('改成两句话')
  check('edit: saving accepted', runtime.saveNudgeEdit().ok, true)
  check('edit: the form closes', runtime.getSnapshot().nudgeEditId, null)
  check('edit: the label landed', runtime.getSnapshot().presets[0].label, '简述2')
  check('edit: the text landed', runtime.getSnapshot().presets[0].text, '改成两句话')
  check('edit: the mode survives a save', runtime.getSnapshot().nudgeEditing, true)

  // A press that travels is a drag: it reorders and never opens the form.
  const dragged = chip()
  dragged.props.onPointerDown(pointerAt(20, 20, node, node))
  dragged.props.onPointerMove(pointerAt(60, 22, node, node))
  dragged.props.onPointerUp(pointerAt(60, 22, node, node))
  check('edit: a drag opens no form', runtime.getSnapshot().nudgeEditId, null)
  check('edit: a drag keeps the mode', runtime.getSnapshot().nudgeEditing, true)
  check('edit: a drag without a measured row changes nothing', ids().join(','), 'brief,fast,four-line')

  // The drop slot is counted against boxes frozen at the start of the drag, so a
  // still pointer always asks for the same slot — even when the chips differ in
  // width and the row wraps. Frozen geometry is the whole fix for the jitter.
  const slotAt = booted.runtime._debug.chipSlotAt
  const oneRow = [
    { id: 'a', left: 0, top: 0, width: 60, height: 28 },
    { id: 'b', left: 70, top: 0, width: 120, height: 28 },
    { id: 'c', left: 200, top: 0, width: 60, height: 28 },
  ]
  check('edit slot: before the first chip', slotAt(oneRow, 'b', -10, 14), 0)
  check('edit slot: past the first chip', slotAt(oneRow, 'b', 40, 14), 1)
  check('edit slot: past the last chip', slotAt(oneRow, 'b', 250, 14), 2)
  check('edit slot: below every chip', slotAt(oneRow, 'b', 0, 40), 2)
  check('edit slot: the same pointer asks for the same slot', slotAt(oneRow, 'b', 40, 14), slotAt(oneRow, 'b', 40, 14))
  const wrapped = [
    { id: 'a', left: 0, top: 0, width: 60, height: 28 },
    { id: 'b', left: 70, top: 0, width: 120, height: 28 },
    { id: 'c', left: 0, top: 34, width: 60, height: 28 },
  ]
  check('edit slot: a wrapped second row starts after the first', slotAt(wrapped, 'c', 10, 40), 2)
  check('edit slot: the dragged chip is no slot of its own', slotAt(wrapped, 'a', 10, 14), 0)

  // The reorder itself: the window hands a drop to one neighbour at a time.
  check('edit: drop after the neighbour', runtime.movePresetBeside('brief', 'fast', true), true)
  check('edit: the dragged entry moved', ids().join(','), 'fast,brief,four-line')
  check(
    'edit: the new order is stored',
    JSON.parse(booted.localStorage.getItem('dsh-nudge:presets'))
      .map((preset) => preset.id)
      .join(','),
    'fast,brief,four-line',
  )
  check('edit: drop before the neighbour', runtime.movePresetBeside('four-line', 'fast', false), true)
  check('edit: the anchor order follows', ids().join(','), 'four-line,fast,brief')
  check('edit: a no-op move reports nothing', runtime.movePresetBeside('four-line', 'fast', false), false)
  check('edit: an unknown neighbour is refused', runtime.movePresetBeside('four-line', 'nope', true), false)

  // Keys do the same two things, so the mode is usable without a pointer.
  const fastChip = () =>
    findAllByClass(View(), 'dsh-nudge-chip').find((item) => item.props['data-preset-id'] === 'fast')
  fastChip().props.onKeyDown({ key: 'ArrowRight', preventDefault() {} })
  check('edit: the right arrow hands the entry over', ids().join(','), 'four-line,brief,fast')
  fastChip().props.onKeyDown({ key: 'ArrowLeft', preventDefault() {} })
  check('edit: the left arrow brings it back', ids().join(','), 'four-line,fast,brief')
  const firstChip = () =>
    findAllByClass(View(), 'dsh-nudge-chip').find((item) => item.props['data-preset-id'] === 'four-line')
  firstChip().props.onKeyDown({ key: 'ArrowLeft', preventDefault() {} })
  check('edit: an arrow at the edge does nothing', ids().join(','), 'four-line,fast,brief')
  fastChip().props.onKeyDown({ key: 'Enter', preventDefault() {} })
  check('edit: Enter opens the entry', runtime.getSnapshot().nudgeEditId, 'fast')
  runtime.cancelNudgeEdit()

  // A disabled entry is not in the window, but it keeps its own slot.
  runtime.setPresetEnabled('fast', false)
  check(
    'edit: the live row skips the disabled slot',
    runtime
      .getSnapshot()
      .presets.filter((preset) => preset.enabled !== false)
      .map((preset) => preset.id)
      .join(','),
    'four-line,brief',
  )
  check('edit: dragging past a live neighbour', runtime.movePresetBeside('four-line', 'brief', true), true)
  check(
    'edit: the live order follows the drop',
    runtime
      .getSnapshot()
      .presets.filter((preset) => preset.enabled !== false)
      .map((preset) => preset.id)
      .join(','),
    'brief,four-line',
  )
  check('edit: the disabled entry is kept', ids().length, 3)

  // Empty text is refused by the same rule the settings editor uses.
  const briefText = runtime.getSnapshot().presets.find((preset) => preset.id === 'brief').text
  check('edit: the editor opens again', runtime.startNudgeEdit('brief'), true)
  runtime.setNudgeEditText('   ')
  check('edit: an empty body is refused', runtime.saveNudgeEdit().ok, false)
  check('edit: the reason is surfaced', Boolean(findByClass(View(), 'dsh-nudge-settings-error')), true)
  check('edit: the form stays open', runtime.getSnapshot().nudgeEditId, 'brief')
  check('edit: cancelling closes it', runtime.cancelNudgeEdit(), true)
  check(
    'edit: cancelling keeps the stored text',
    runtime.getSnapshot().presets.find((preset) => preset.id === 'brief').text,
    briefText,
  )
  check('edit: leaving the mode accepted', runtime.setNudgeEditing(false), true)
  check('edit: the form goes away with the mode', Boolean(findByClass(View(), 'dsh-nudge-quick-edit')), false)
  check('edit: the add form can open instead', runtime.startNudgeDraft(), true)
  check('edit: adding leaves the mode', runtime.getSnapshot().nudgeEditing, false)
}

// --- preset on/off: disabled prompts stay in settings, leave the window --

{
  const booted = await boot({})
  const { runtime } = booted
  const View = booted.registrations.find((item) => item.entry.name === 'shell.overlay').Component
  const settings = booted.registrations.find((item) => item.entry.name === 'settings.section').Component
  const tree = () => expandTree(settings())
  check('every preset starts enabled', runtime.getSnapshot().presets.every((preset) => preset.enabled !== false), true)
  const places = findAllByClass(tree(), 'dsh-nudge-preset-place') ?? []
  check('the settings row offers two place switches', places.length, 6)
  check(
    'the places are the window and the input',
    places.map((node) => node.props?.['data-place']).join(','),
    'window,input,window,input,window,input',
  )

  const target = runtime.getSnapshot().presets[1].id
  runtime.setPreset(target)
  check('toggle accepted', runtime.togglePresetEnabled(target), true)
  check('the preset is disabled', runtime.getSnapshot().presets.find((preset) => preset.id === target).enabled, false)
  check(
    'the disabled state is persisted',
    JSON.parse(booted.localStorage.getItem('dsh-nudge:presets')).find((preset) => preset.id === target).enabled,
    false,
  )
  check('selection falls back off the disabled preset', runtime.getSnapshot().presetId === target, false)
  check(
    'the selection lands on an enabled preset',
    runtime.getSnapshot().presets.find((preset) => preset.id === runtime.getSnapshot().presetId).enabled !== false,
    true,
  )
  check('the row shows the disabled state', Boolean(findByClass(tree(), 'dsh-nudge-preset-row disabled')), false)
  check(
    'a disabled row is marked',
    (findAllByClass(tree(), 'dsh-nudge-preset-row') ?? []).filter((node) => node.props.className.includes('disabled')).length,
    1,
  )
  const chips = () => findAllByClass(View(), 'dsh-nudge-chip')
  check('the window hides the disabled chip', chips().length, 4)
  check('the add chip stays', Boolean(findByClass(View(), 'dsh-nudge-chip-add')), true)

  check('re-enable accepted', runtime.togglePresetEnabled(target), true)
  check('the preset is enabled again', runtime.getSnapshot().presets.find((preset) => preset.id === target).enabled, true)
  check('the window shows all chips again', chips().length, 5)

  for (const preset of runtime.getSnapshot().presets) runtime.setPresetEnabled(preset.id, false)
  check('every preset can be off', runtime.getSnapshot().presets.every((preset) => preset.enabled === false), true)
  check('the window explains the empty row', Boolean(findByClass(View(), 'dsh-nudge-presets-empty')), true)
  check('ask is refused with no enabled preset', runtime.ask(), false)
  runtime.setPresetEnabled(target, true)
  check('one enabled preset is enough', runtime.getSnapshot().presetId, target)
}

// --- settings presets: collapsed list, one editor, drag, bulk import ----

{
  const booted = await boot({})
  const { runtime } = booted
  const first = runtime.getSnapshot().presets[0].id
  check('presets start collapsed', runtime.getSnapshot().presetOpen.length, 0)
  check('one preset opens', runtime.togglePresetOpen(first), true)
  check('the open id is remembered', runtime.getSnapshot().presetOpen.join(','), first)
  check('the same preset closes again', runtime.togglePresetOpen(first), true)
  check('closing leaves nothing open', runtime.getSnapshot().presetOpen.length, 0)
  check('expand-all accepted', runtime.setPresetsOpen(true), true)
  check('expand-all opened every preset', runtime.getSnapshot().presetOpen.length, runtime.getSnapshot().presets.length)
  check('collapse-all accepted', runtime.setPresetsOpen(false), true)
  check('collapse-all closed every preset', runtime.getSnapshot().presetOpen.length, 0)

  runtime.startPresetEdit(first)
  check('the editor opens for one preset', runtime.getSnapshot().presetEditingId, first)
  const second = runtime.getSnapshot().presets[1].id
  runtime.startPresetEdit(second)
  check('only one editor is open at a time', runtime.getSnapshot().presetEditingId, second)
  check('cancel closes the editor', runtime.cancelPresetEdit(), true)
  check('cancel with no editor is refused', runtime.cancelPresetEdit(), false)
  runtime.startPresetEdit(first)
  runtime.updatePreset(first, { label: '改名', text: '改过的话' })
  check('saving closes the editor', runtime.getSnapshot().presetEditingId, null)

  // Drag and drop moves a row to an absolute slot.
  const ids = runtime.getSnapshot().presets.map((preset) => preset.id)
  check('drag to the top accepted', runtime.movePresetTo(ids[2], 0), true)
  check('drag moved the row', runtime.getSnapshot().presets[0].id, ids[2])
  check('drag to the same slot is refused', runtime.movePresetTo(ids[2], 0), false)
  check('drag past the end lands last', runtime.movePresetTo(ids[2], 99), true)
  check('the moved row is last', runtime.getSnapshot().presets.at(-1).id, ids[2])
  check('drag order is written to storage', JSON.parse(booted.localStorage.getItem('dsh-nudge:presets')).at(-1).id, ids[2])
}

{
  const booted = await boot({})
  const { runtime } = booted
  // Blocks are separated by three or more blank lines; line one names the block.
  const raw = ['甲\n甲正文第一行\n甲正文第二行', '乙\n乙正文', '丙'].join('\n\n\n\n')
  const result = runtime.importPresets(raw)
  check('bulk import accepted', result.ok, true)
  check('bulk import added three', result.added, 3)
  check('bulk import appended to the list', runtime.getSnapshot().presets.length, 6)
  const added = runtime.getSnapshot().presets.slice(3)
  check('the first line becomes the name', added[0].label, '甲')
  check('the remaining lines become the body', added[0].text, '甲正文第一行\n甲正文第二行')
  check('a one-line block names and fills itself', `${added[2].label}|${added[2].text}`, '丙|丙')
  check('bulk import is persisted', JSON.parse(booted.localStorage.getItem('dsh-nudge:presets')).length, 6)
  check('the same paste again is all duplicates', runtime.importPresets(raw).added, 0)
  check('an empty paste is refused', runtime.importPresets('   \n\n').ok, false)
  check('two blank lines are still one block', runtime.importPresets('丁\n正文\n\n\n戊\n正文二').added, 1)
  const before = runtime.getSnapshot().presets.length
  const big = Array.from({ length: 12 }, (_, index) => `批量${index}\n批量正文${index}`).join('\n\n\n\n')
  const unbounded = runtime.importPresets(big)
  check('bulk import has no cap', unbounded.added, 12)
  check('bulk import keeps everything', runtime.getSnapshot().presets.length, before + 12)
  check('nothing is reported as skipped', unbounded.skipped, 0)
  check('the list may exceed eight', runtime.getSnapshot().presets.length > 8, true)
}

{
  const booted = await boot({})
  const copied = []
  booted.sandbox.navigator.clipboard = { writeText: (value) => (copied.push(value), Promise.resolve()) }
  const result = await booted.runtime.exportPresets()
  check('bulk export accepted', result.ok, true)
  check('bulk export counts every entry', result.count, 3)
  check('bulk export copies once', copied.length, 1)
  const blocks = String(copied[0]).split('\n\n\n\n')
  check('bulk export writes one block per entry', blocks.length, 3)
  check('a block starts with the name', blocks[0].split('\n')[0], '简述')
  check('the remaining lines stay the body', blocks[0].split('\n').slice(1).join('\n'), '简述一下：目标、已完成、下一步、是否需要我。')
  check('the export is import-ready', booted.runtime.importPresets(copied[0]).added, 0)

  booted.runtime.addPreset('', '单行条目')
  copied.length = 0
  await booted.runtime.exportPresets()
  check('a name-only entry exports as one line', String(copied[0]).split('\n\n\n\n').at(-1), '单行条目')

  delete booted.sandbox.navigator.clipboard
  check('a missing clipboard reports a failure', (await booted.runtime.exportPresets()).ok, false)
}

{
  // An empty list reads back empty: the built-ins are not resurrected.
  const seeded = storageStub()
  seeded.setItem('dsh-nudge:presets', '[]')
  const booted = await boot({ storage: seeded })
  check('an empty stored list stays empty', booted.runtime.getSnapshot().presets.length, 0)
  const settings = booted.registrations.find((item) => item.entry.name === 'settings.section').Component
  const tree = expandTree(settings())
  check('the empty state is reachable', (findAllByClass(tree, 'dsh-nudge-preset-empty') ?? []).length, 1)
  check('the add form is still offered from empty', (findAllByClass(tree, 'dsh-nudge-preset-add') ?? []).length, 1)
  const exportButton = (findAllByClass(tree, 'dsh-nudge-btn') ?? []).find(
    (node) => node.children?.[0] === '批量导出',
  )
  check('bulk export sits beside bulk import', exportButton !== undefined, true)
  check('bulk export is disabled while empty', exportButton?.props?.disabled, true)
}

// --- settings view edits through the same store ------------------------

{
  const booted = await boot({})
  const settings = booted.registrations.find((item) => item.entry.name === 'settings.section')
  check('settings component registered', typeof settings?.Component, 'function')
  check('flat picker reads the store', booted.runtime.getSnapshot().presets.length, 3)
}

// --- 7.1.3 / 7.1.4 in-place collapse + position memory -----------------

{
  const booted = await boot({})
  booted.runtime.moveTo(120, 180)
  booted.runtime.saveUi()
  booted.runtime.setCollapsed(true)
  const saved = JSON.parse(booted.localStorage.getItem('dsh-nudge:ui'))
  check('position persisted', saved.pos.x, 120)
  check('position persisted (y)', saved.pos.y, 180)
  check('collapse persisted', saved.collapsed, true)
  check('collapsed keeps the same anchor x', booted.runtime.getSnapshot().pos.x, 120)
  check('collapsed keeps the same anchor y', booted.runtime.getSnapshot().pos.y, 180)
  booted.runtime.setCollapsed(false)
  const reopened = JSON.parse(booted.localStorage.getItem('dsh-nudge:ui'))
  check('expand clears collapse', reopened.collapsed, false)
  check('expand stays in place (x)', booted.runtime.getSnapshot().pos.x, 120)
  check('expand stays in place (y)', booted.runtime.getSnapshot().pos.y, 180)

  // A card dragged to a new spot collapses exactly there.
  booted.runtime.moveTo(600, 300)
  booted.runtime.setCollapsed(true)
  check('in-place collapse x', booted.runtime.getSnapshot().pos.x, 600)
  check('in-place collapse y', booted.runtime.getSnapshot().pos.y, 300)
  booted.runtime.setCollapsed(false)
  check('in-place expand x', booted.runtime.getSnapshot().pos.x, 600)
  check('in-place expand y', booted.runtime.getSnapshot().pos.y, 300)

  // The collapsed pill is draggable too.
  booted.runtime.setCollapsed(true)
  booted.runtime.moveTo(420, 260)
  booted.runtime.saveUi()
  const movedWhileCollapsed = JSON.parse(booted.localStorage.getItem('dsh-nudge:ui'))
  check('pill drag persists x', movedWhileCollapsed.pos.x, 420)
  check('pill drag persists y', movedWhileCollapsed.pos.y, 260)
  booted.runtime.setCollapsed(false)
  check('expand after pill drag keeps spot', booted.runtime.getSnapshot().pos.x, 420)
}

// --- 7.1.5 folding parks the pill under the pointer ---------------------

{
  const booted = await boot({})
  // The card sits where the user left it; folding it with the pointer parks the
  // pill centred on that pointer instead of at the card's corner.
  booted.runtime.moveTo(300, 220)
  booted.runtime.setCollapsed(true, { x: 500, y: 300 })
  check('fold at the pointer: collapsed', booted.runtime.getSnapshot().collapsed, true)
  check('fold at the pointer: x', booted.runtime.getSnapshot().pos.x, 482)
  check('fold at the pointer: y', booted.runtime.getSnapshot().pos.y, 282)
  check(
    'fold at the pointer: the spot is persisted',
    JSON.parse(booted.localStorage.getItem('dsh-nudge:ui')).pos.y,
    282,
  )

  // A pointer in the corner still leaves the whole pill on screen.
  booted.runtime.setCollapsed(false)
  booted.runtime.setCollapsed(true, { x: 1420, y: 880 })
  check('fold at the edge: x stays on screen', booted.runtime.getSnapshot().pos.x, 1396)
  check('fold at the edge: y stays on screen', booted.runtime.getSnapshot().pos.y, 856)

  // The card comes back to the spot it was folded from, not at the pill.
  booted.runtime.setCollapsed(false)
  booted.runtime.moveTo(300, 220)
  booted.runtime.setCollapsed(true, { x: 500, y: 300 })
  booted.runtime.setCollapsed(false)
  check('unfold returns the card (x)', booted.runtime.getSnapshot().pos.x, 300)
  check('unfold returns the card (y)', booted.runtime.getSnapshot().pos.y, 220)

  // A pill dragged after the fold is the anchor the unfold starts from.
  booted.runtime.setCollapsed(true, { x: 500, y: 300 })
  booted.runtime.moveTo(420, 260)
  booted.runtime.setCollapsed(false)
  check('a dragged pill wins on unfold (x)', booted.runtime.getSnapshot().pos.x, 420)
  check('a dragged pill wins on unfold (y)', booted.runtime.getSnapshot().pos.y, 260)

  // The keyboard has no pointer to land on: it folds from the shared anchor.
  booted.runtime.moveTo(360, 240)
  booted.runtime.setCollapsed(true)
  check('keyboard fold keeps the anchor (x)', booted.runtime.getSnapshot().pos.x, 360)
  check('keyboard fold keeps the anchor (y)', booted.runtime.getSnapshot().pos.y, 240)
}

{
  // The gesture the user performs: a title click carries its own pointer, a
  // keyboard activation does not.
  const booted = await boot({})
  const overlay = booted.registrations.find((item) => item.entry.name === 'shell.overlay')
  const View = overlay.Component
  booted.runtime.moveTo(300, 220)
  const bar = findByClass(View(), 'dsh-nudge-title')
  bar.props.onClick({ target: bar.props, currentTarget: bar.props, detail: 1, clientX: 500, clientY: 300 })
  check('title click folds at the pointer: x', booted.runtime.getSnapshot().pos.x, 482)
  check('title click folds at the pointer: y', booted.runtime.getSnapshot().pos.y, 282)

  booted.runtime.setCollapsed(false)
  booted.runtime.moveTo(300, 220)
  const name = findByClass(View(), 'dsh-nudge-name')
  name.props.onKeyDown({ key: 'Enter', preventDefault() {} })
  check('title key fold keeps the anchor (x)', booted.runtime.getSnapshot().pos.x, 300)
  check('title key fold keeps the anchor (y)', booted.runtime.getSnapshot().pos.y, 220)
}

// --- view wiring: the pill really drags, a plain click still expands ----

{
  const booted = await boot({})
  const overlay = booted.registrations.find((item) => item.entry.name === 'shell.overlay')
  const View = overlay.Component
  booted.runtime.moveTo(400, 200)
  booted.runtime.saveUi()
  booted.runtime.setCollapsed(true)

  let tree = View()
  const pill = findByClass(tree, 'dsh-nudge-pill')
  check('pill rendered', Boolean(pill), true)
  // A real press lands on the pill button (or its label span); both must drag.
  // A drag paints the node directly and commits once on drop: no store update
  // per pointer sample, which is what made a busy window lag behind the pointer.
  const pillTarget = { closest: (selector) => (selector === 'button' ? {} : null) }
  const pillNode = { setPointerCapture() {}, style: {}, closest: () => null }
  let pillRenders = 0
  const stopPillWatch = booted.runtime.subscribe(() => {
    pillRenders += 1
  })
  pill.props.onPointerDown(pointerAt(500, 300, pillTarget, pillNode))
  pill.props.onPointerMove(pointerAt(560, 340, pillTarget))
  check('pill drag paints x', pillNode.style.left, '460px')
  check('pill drag paints y', pillNode.style.top, '240px')
  check('pill drag does not re-render', pillRenders, 0)
  pill.props.onPointerUp()
  stopPillWatch()
  const moved = booted.runtime.getSnapshot().pos
  check('pill drop commits x', moved.x, 460)
  check('pill drop commits y', moved.y, 240)
  check('pill drop re-renders once', pillRenders, 1)
  pill.props.onClick()
  check('a drag does not expand the pill', booted.runtime.getSnapshot().collapsed, true)
  check('pill drag persisted', JSON.parse(booted.localStorage.getItem('dsh-nudge:ui')).pos.x, 460)

  // A click without movement expands.
  tree = View()
  const pillAgain = findByClass(tree, 'dsh-nudge-pill')
  pillAgain.props.onPointerDown(pointerAt(0, 0, pillTarget))
  pillAgain.props.onPointerUp()
  pillAgain.props.onClick()
  check('a plain pill click expands', booted.runtime.getSnapshot().collapsed, false)

  // The card titlebar drags through the same helpers.
  tree = View()
  const gear = findAllByClass(tree, 'dsh-nudge-icon').find(
    (icon) => icon.props?.['aria-label'] === '打开设置',
  )
  check('settings gear rendered', gear?.props?.['aria-label'], '打开设置')
  const title = findByClass(tree, 'dsh-nudge-title')
  const before = booted.runtime.getSnapshot().pos
  // The bar lives inside the card: the press resolves the card and moves it,
  // so the drag paints the root rather than the bar alone.
  const cardNode = { style: {} }
  const barNode = {
    setPointerCapture() {},
    style: {},
    closest: (selector) => (selector === '.dsh-nudge-card, .dsh-nudge-pill' ? cardNode : null),
  }
  title.props.onPointerDown(pointerAt(300, 200, null, barNode))
  title.props.onPointerMove(pointerAt(340, 230))
  check('titlebar drag paints the card', cardNode.style.left, `${before.x + 40}px`)
  check('titlebar drag paints the card (y)', cardNode.style.top, `${before.y + 30}px`)
  check('titlebar drag leaves the bar alone', barNode.style.left, undefined)
  title.props.onPointerUp()
  const after = booted.runtime.getSnapshot().pos
  check('titlebar drag moves x', after.x - before.x, 40)
  check('titlebar drag moves y', after.y - before.y, 30)
  check('titlebar drag does not collapse', booted.runtime.getSnapshot().collapsed, false)

  // A plain click on the titlebar no longer collapses the card.
  tree = View()
  const titleClick = findByClass(tree, 'dsh-nudge-title')
  titleClick.props.onPointerDown(pointerAt(300, 200))
  titleClick.props.onPointerUp()
  check('a plain titlebar click does not collapse', booted.runtime.getSnapshot().collapsed, false)
}

// --- settings gear: open the shell panel on this plugin's section ------
{
  const booted = await boot({})
  const clicked = []
  const panel = {
    querySelectorAll: () => [
      { textContent: '通用', click: () => clicked.push('general') },
      { textContent: '状态询问', click: () => clicked.push('nudge') },
    ],
  }
  booted.sandbox.document = {
    querySelector: (selector) =>
      selector === '[data-shortcut-modal="settings"]' ? panel : null,
  }
  check('open settings on an already open panel', await booted.runtime.openSettings(), true)
  check('settings nav selects our section', JSON.stringify(clicked), '["nudge"]')
}

// --- the composer row's skills entry: Settings on the Skills page --------
{
  const booted = await boot({})
  const clicked = []
  const panel = {
    querySelectorAll: () => [
      { textContent: '通用', click: () => clicked.push('general') },
      { textContent: '技能', click: () => clicked.push('skills') },
    ],
  }
  booted.sandbox.document = {
    querySelector: (selector) => (selector === '[data-shortcut-modal="settings"]' ? panel : null),
  }
  check('open skills on an already open panel', await booted.runtime.openSkillsSettings(), true)
  check('skills nav selects the skills section', JSON.stringify(clicked), '["skills"]')
}

{
  const booted = await boot({})
  const calls = []
  let panel
  const trigger = {
    click: () => {
      calls.push('trigger')
      panel = {
        querySelectorAll: () => [
          { textContent: '状态询问', click: () => calls.push('nudge') },
        ],
      }
    },
  }
  const root = { querySelector: () => trigger }
  booted.sandbox.document = {
    querySelector: (selector) => {
      if (selector === '[data-shortcut-modal="settings"]') return panel ?? null
      if (selector === '[data-slot="sidebar.settings"]') return root
      return null
    },
  }
  check('open settings from the sidebar trigger', await booted.runtime.openSettings(), true)
  check('sidebar settings trigger clicked', calls[0], 'trigger')
  check('settings section selected after opening', calls[1], 'nudge')
}

{
  const invoked = []
  const booted = await boot({
    shortcuts: {
      runtime: 'desktop',
      registry: {
        invoke: (id, context) => {
          invoked.push({ id, context })
          // The shell opens its panel asynchronously; model the panel appearing
          // by the time the retry timer fires.
          panel = {
            querySelectorAll: () => [
              { textContent: '状态询问', click: () => invoked.push('nudge') },
            ],
          }
        },
      },
    },
  })
  let panel
  const root = { querySelector: () => null }
  const teamTrigger = { click: () => invoked.push('team') }
  booted.sandbox.document = {
    querySelector: (selector) => {
      if (selector === '[data-shortcut-modal="settings"]') return panel ?? null
      if (selector === '[data-slot="sidebar.settings"]') return root
      // A stray dialog trigger earlier in the document (Agent Team members).
      if (selector === 'button[aria-haspopup="dialog"][aria-expanded]') return teamTrigger
      return null
    },
  }
  check('occupied settings seat uses the settings command', await booted.runtime.openSettings(), true)
  check('settings command invoked', invoked[0]?.id, 'settings.open')
  check('settings command passes a modal context', invoked[0]?.context?.modal, null)
  check('stray team dialog trigger is never clicked', invoked.includes('team'), false)
  await waitFor(() => invoked[1] === 'nudge', { timeout: 2000 })
  check('section selected after the command opens the panel', invoked[1], 'nudge')
}

{
  const booted = await boot({
    shortcuts: {
      runtime: 'web',
      catalog: {
        getSnapshot: () => [
          {
            id: 'settings.open',
            binding: { code: 'Comma', modifiers: ['control', 'alt'] },
          },
        ],
      },
    },
  })
  const dispatched = []
  let panel
  const root = { querySelector: () => null }
  booted.sandbox.KeyboardEvent = class KeyboardEvent {
    constructor(type, init) {
      this.type = type
      Object.assign(this, init)
    }
  }
  booted.sandbox.document = {
    activeElement: {
      dispatchEvent: (event) => {
        dispatched.push(event)
        panel = {
          querySelectorAll: () => [
            { textContent: '状态询问', click: () => dispatched.push('nudge') },
          ],
        }
        return true
      },
    },
    querySelector: (selector) => {
      if (selector === '[data-shortcut-modal="settings"]') return panel ?? null
      if (selector === '[data-slot="sidebar.settings"]') return root
      return null
    },
  }
  check('web shell falls back to the settings keystroke', await booted.runtime.openSettings(), true)
  check('settings keystroke dispatched', dispatched[0]?.code, 'Comma')
  check('settings keystroke modifiers', JSON.stringify([dispatched[0]?.ctrlKey, dispatched[0]?.altKey]), '[true,true]')
  check('settings section selected after keystroke', dispatched[1], 'nudge')
}

// A shell with no reachable settings entry (launcher seat owned by the account
// menu, no shortcuts service) used to leave the gear doing nothing at all. The
// window now shows the same form itself, so this is the regression guard.
{
  const booted = await boot({})
  booted.sandbox.document = {
    querySelector: () => null,
    querySelectorAll: () => [],
  }
  const overlay = booted.registrations.find((item) => item.entry.name === 'shell.overlay')
  const tree = () => overlay.Component()
  check('settings gear still rendered', Boolean(findByProp(tree(), 'aria-label', '打开设置')), true)
  check('no shell route reports false', await booted.runtime.openSettings(), false)
  check('no shell route opens the in-window form', booted.runtime.getSnapshot().settingsOpen, true)
  check('the window renders the settings panel', Boolean(findByClass(tree(), 'dsh-nudge-settings-panel')), true)
  // The form is a component element, so the walker sees it, not its insides;
  // the shell section test above already proves what it renders.
  check('the in-window form is the settings section', Boolean(findByProp(tree(), 'key', 'settings-form')), true)
  booted.runtime.closeSettings()
  check('closing the panel restores the body', booted.runtime.getSnapshot().settingsOpen, false)
  check('closing the panel brings the modules back', Boolean(findByClass(tree(), 'dsh-nudge-content')), true)
}

// The shell accepted `settings.open` but never painted a panel: the retry gives
// up and the window shows the form instead of leaving the gear dead.
{
  const booted = await boot({
    shortcuts: {
      runtime: 'desktop',
      registry: { invoke: () => {} },
    },
  })
  booted.sandbox.document = {
    querySelector: () => null,
    querySelectorAll: () => [],
  }
  check('command route is accepted', await booted.runtime.openSettings(), true)
  check('no panel yet, nothing shown', booted.runtime.getSnapshot().settingsOpen, false)
  await waitFor(() => booted.runtime.getSnapshot().settingsOpen === true, { timeout: 3000 })
  check('a shell that never paints the panel falls back to the window', booted.runtime.getSnapshot().settingsOpen, true)
}

// The trigger is found by the marks the shell ships on it — a Settings label or
// the settings keybinding — even when the sidebar seat is elsewhere and the shell
// omits `aria-keyshortcuts` (it does whenever the binding is unavailable).
{
  const calls = []
  let panel
  const booted = await boot({ shortcuts: { runtime: 'desktop' } })
  const trigger = {
    getAttribute: (name) => {
      if (name === 'aria-expanded') return 'false'
      if (name === 'aria-label') return '设置'
      return null
    },
    click: () => {
      calls.push('trigger')
      panel = {
        querySelectorAll: () => [
          { textContent: '状态询问', click: () => calls.push('nudge') },
        ],
      }
    },
  }
  booted.sandbox.document = {
    querySelector: (selector) => {
      if (selector === '[data-shortcut-modal="settings"]') return panel ?? null
      return null
    },
    querySelectorAll: (selector) =>
      selector === 'button[aria-haspopup="dialog"]' ? [trigger] : [],
  }
  check('a labelled trigger without aria-keyshortcuts is still found', await booted.runtime.openSettings(), true)
  check('that trigger is clicked', calls[0], 'trigger')
  check('the section is selected after it opens the panel', calls[1], 'nudge')
  check('the in-window form stays closed', booted.runtime.getSnapshot().settingsOpen, false)
}

// Some other dialog button in the sidebar (a usage popover) is not the Settings
// trigger: clicking it would flash an unrelated popup on the way to Settings.
{
  const calls = []
  const booted = await boot({ shortcuts: { runtime: 'desktop' } })
  const usage = {
    getAttribute: (name) => {
      if (name === 'aria-expanded') return 'false'
      if (name === 'aria-label') return '本轮用量'
      return null
    },
    click: () => calls.push('usage'),
  }
  booted.sandbox.document = {
    querySelector: () => null,
    querySelectorAll: (selector) =>
      selector === 'button[aria-haspopup="dialog"]' ? [usage] : [],
  }
  check('an unrelated dialog button is not clicked', await booted.runtime.openSettings(), false)
  check('no popup is opened on the way', calls.length, 0)
}

// A shell that accepts `settings.open` but paints nothing must not swallow the
// gear: the next route runs and the section is selected from the panel it opens.
{
  const calls = []
  let panel
  const booted = await boot({
    shortcuts: {
      runtime: 'desktop',
      registry: { invoke: () => {} },
    },
  })
  const trigger = {
    click: () => {
      calls.push('trigger')
      panel = {
        querySelectorAll: () => [
          { textContent: '状态询问', click: () => calls.push('nudge') },
        ],
      }
    },
  }
  const root = { querySelector: () => trigger }
  booted.sandbox.document = {
    querySelector: (selector) => {
      if (selector === '[data-shortcut-modal="settings"]') return panel ?? null
      if (selector === '[data-slot="sidebar.settings"]') return root
      return null
    },
  }
  check('a silent settings command is not trusted', await booted.runtime.openSettings(), true)
  check('nothing is shown while the command is being verified', booted.runtime.getSnapshot().settingsOpen, false)
  await waitFor(() => calls[0] === 'trigger', { timeout: 3000 })
  check('the next route clicks the settings trigger', calls[0], 'trigger')
  check('the section is selected from that panel', calls[1], 'nudge')
  check('the in-window form stays closed', booted.runtime.getSnapshot().settingsOpen, false)
}

// The jump driver is a package-local chunk, not part of the main bundle: the
// gear must still have an outcome when that file is missing from an install.
{
  const booted = await boot({})
  check('the jump driver ships as a chunk', source.includes(".async('./client.settings-jump.js')"), true)
  check('the main bundle carries no inlined driver', source.includes('function createSettingsJump'), false)
}

{
  // The loader only registers a chunk whose file names itself under the package
  // id and whose name matches `client.<name>.js`.
  const chunk = await readFile(new URL('../client.settings-jump.js', import.meta.url), 'utf8')
  check(
    'the chunk registers itself under the package id',
    /__ModuleLoader__\.load\(\{\s*id: 'dsh-nudge',\s*chunk: 'client\.settings-jump\.js'/.test(chunk),
    true,
  )
  check('the chunk exports the driver factory', chunk.includes('exports.createSettingsJump = createSettingsJump'), true)
}

{
  const booted = await boot({ chunks: false })
  booted.sandbox.document = { querySelector: () => null, querySelectorAll: () => [] }
  check('a missing jump chunk reports failure', await booted.runtime.openSettings(), false)
  check('a missing jump chunk still opens the form', booted.runtime.getSnapshot().settingsOpen, true)
}

// The gear button itself must reach the form, not only the runtime call.
{
  const booted = await boot({})
  booted.sandbox.document = {
    querySelector: () => null,
    querySelectorAll: () => [],
  }
  const overlay = booted.registrations.find((item) => item.entry.name === 'shell.overlay')
  const gear = findByProp(overlay.Component(), 'aria-label', '打开设置')
  gear.props.onClick()
  // The jump driver is a package-local chunk: the press resolves after it loads.
  // Wait for the outcome instead of assuming a fixed 20ms is enough for disk IO.
  await waitFor(() => booted.runtime.getSnapshot().settingsOpen === true, { timeout: 1500 })
  check('the gear opens the in-window form', booted.runtime.getSnapshot().settingsOpen, true)
  const gearAgain = findByProp(overlay.Component(), 'aria-label', '打开设置')
  gearAgain.props.onClick()
  check('the gear closes it again', booted.runtime.getSnapshot().settingsOpen, false)
}

// --- write mode: caret in the composer appends instead of sending -------

/** The composer editor focus face used by the runtime's DOM probe. */
function composerFocus() {
  return {
    activeElement: {
      isContentEditable: true,
      getAttribute: () => null,
      closest: (selector) => (selector === '[data-slot="conversation.composer"]' ? {} : null),
    },
  }
}

{
  const booted = await boot({})
  const writes = []
  booted.sandbox.document = composerFocus()
  const bridge = booted.registrations.find((item) => item.entry.name === 'conversation.input.overlay')
  bridge.Component({
    inputActions: { setDraft: (value) => writes.push(value) },
    useInput: (selector) => selector({ draft: '' }),
  })
  check('write mode: empty draft writes the preset', booted.runtime.ask(), true)
  check('write mode: nothing is delivered', booted.calls.prompt.length, 0)
  check('write mode: preset text written', writes[0], '简述一下：目标、已完成、下一步、是否需要我。')
}

{
  // The real bridge hands the draft's pictures to the send path: the input
  // store's attachmentIds go out with the text and the shell's own removal is
  // asked to clear them afterwards.
  const booted = await boot({})
  booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '会话 A', retainedBy: { mainView: 1 } } } })
  await tick()
  const removed = []
  const bridge = booted.registrations.find((item) => item.entry.name === 'conversation.input.overlay')
  bridge.Component({
    inputActions: { setDraft: () => {}, removeAttachment: (id) => removed.push(id) },
    useInput: (selector) => selector({ draft: '桥接草稿', attachmentIds: ['a1'] }),
  })
  const preset = booted.runtime.getSnapshot().presets[0]
  booted.runtime.sendDraft(preset.id)
  await sleep(20)
  const content = booted.calls.prompt[0]?.request?.content ?? []
  check('bridge: the draft picture goes out with the send', content.map((part) => part.type).join(','), 'text,image')
  check('bridge: the sent picture is removed from the draft', removed.join(','), 'a1')
}

{
  const booted = await boot({})
  const writes = []
  booted.sandbox.document = composerFocus()
  booted.runtime.attachComposer({ readDraft: () => '已有的草稿', setDraft: (value) => writes.push(value) })
  booted.runtime.ask()
  check(
    'write mode: newline separates existing text',
    writes[0],
    '已有的草稿\n简述一下：目标、已完成、下一步、是否需要我。',
  )
}

{
  const booted = await boot({})
  const writes = []
  booted.sandbox.document = composerFocus()
  booted.runtime.attachComposer({ readDraft: () => '已有草稿\n', setDraft: (value) => writes.push(value) })
  booted.runtime.ask()
  check(
    'write mode: a trailing newline is not doubled',
    writes[0],
    '已有草稿\n简述一下：目标、已完成、下一步、是否需要我。',
  )
}

{
  const booted = await boot({})
  const writes = []
  booted.sandbox.document = composerFocus()
  booted.runtime.attachComposer({ readDraft: () => '   ', setDraft: (value) => writes.push(value) })
  booted.runtime.ask()
  check('write mode: a blank draft gets no leading newline', writes[0], '简述一下：目标、已完成、下一步、是否需要我。')
}

{
  const booted = await boot({})
  booted.sandbox.document = composerFocus()
  booted.runtime.attachComposer({ readDraft: () => '', setDraft: () => {} })
  check('write mode flag follows the caret', booted.runtime.getSnapshot().composerFocused, true)
  const View = booted.registrations.find((item) => item.entry.name === 'shell.overlay').Component
  const askButton = findByClass(View(), 'dsh-nudge-ask')
  check('primary button relabels for write mode', askButton?.children?.[0], '写入输入框')
  const deliveryToggle = findByClass(View(), 'dsh-nudge-delivery-toggle')
  check('delivery switch is inactive in write mode', deliveryToggle?.props?.disabled, true)
  check(
    'delivery switch is an icon on the quick-input row',
    deliveryToggle?.props?.className?.includes('dsh-nudge-head-icon'),
    true,
  )
}

{
  // The window's small controls explain themselves on hover: what they do and
  // the state they are in right now.
  const booted = await boot({})
  booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '会话 A', retainedBy: { mainView: 1 } } } })
  await tick()
  const View = booted.registrations.find((item) => item.entry.name === 'shell.overlay').Component
  const rect = { left: 200, top: 300, right: 222, bottom: 322, width: 22, height: 22 }
  const hover = (node) => node.props.onMouseEnter({ currentTarget: { getBoundingClientRect: () => rect } })
  const tipText = () => {
    const tip = findByClass(View(), 'dsh-nudge-tip')
    if (tip === undefined) return null
    return {
      title: findByClass(tip, 'dsh-nudge-tip-title')?.children?.[0],
      state: findByClass(tip, 'dsh-nudge-tip-state')?.children?.[0],
      hint: findByClass(tip, 'dsh-nudge-tip-hint')?.children?.[0],
    }
  }

  hover(findByClass(View(), 'dsh-nudge-annotation-quick'))
  check('tooltip: opens on the quick-note icon', tipText()?.title, '快速批注')
  check('tooltip: shows the current switch state', tipText()?.state, '已关闭')
  check('tooltip: says what the switch does', tipText()?.hint, '选中文字就弹出批注卡片')
  booted.runtime.setQuick(true)
  check('tooltip: state follows the toggle', tipText()?.state, '已开启')
  booted.runtime.hideTip()
  check('tooltip: closes with the pointer', Boolean(findByClass(View(), 'dsh-nudge-tip')), false)

  booted.runtime.setDelivery('followup')
  hover(findByClass(View(), 'dsh-nudge-delivery-toggle'))
  check('tooltip: names the current send mode', tipText()?.state, '排队')
  check('tooltip: explains the current send mode', tipText()?.hint, '等当前这一轮结束后再处理')
  booted.runtime.hideTip()

  hover(findByClass(View(), 'dsh-nudge-turbo-toggle'))
  check('tooltip: covers turbo mode too', tipText()?.title, '急速模式')
  booted.runtime.hideTip()
}

{
  // Quick notes off must not leak a raw locale key: the tray explains itself.
  const booted = await boot({})
  booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '会话 A', retainedBy: { mainView: 1 } } } })
  await tick()
  booted.runtime.setAnnotationExpanded(true)
  const View = booted.registrations.find((item) => item.entry.name === 'shell.overlay').Component
  const tree = View()
  const hint = findByClass(tree, 'dsh-nudge-annotation-hint')
  check(
    'annotation: the off state explains itself',
    hint?.children?.[0],
    '快速批注已关闭；打开批注栏的开关才能从选中文字添加批注。',
  )
  // The tray keeps one height whether or not it holds notes: the empty state
  // lives inside the list box, and the action row is always there (disabled).
  check('annotation: the empty tray keeps its list box', Boolean(findByClass(tree, 'dsh-nudge-annotation-list')), true)
  const actions = findByClass(tree, 'dsh-nudge-annotation-actions')
  check('annotation: the action row keeps its place', Boolean(actions), true)
  check(
    'annotation: both actions stay off while nothing is pending',
    (actions?.children ?? []).every((button) => button?.props?.disabled === true),
    true,
  )
  const stylesheet = String(findAllByTag(tree, 'style')?.[0]?.children?.[0] ?? '')
  const trayRule = (stylesheet.match(/\.dsh-nudge-annotation-tray\{[^}]*\}/) ?? [''])[0]
  check('annotation: the tray is one fixed height', trayRule.includes('height:216px'), true)
}

{
  const booted = await boot({})
  booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '会话 A', retainedBy: { mainView: 1 } } } })
  await tick()
  const writes = []
  booted.sandbox.document = { activeElement: null }
  booted.runtime.attachComposer({ readDraft: () => 'draft', setDraft: (value) => writes.push(value) })
  booted.runtime.ask()
  await tick()
  check('caret elsewhere: nothing written', writes.length, 0)
  check('caret elsewhere: still sends', booted.calls.prompt.length, 1)
}

// --- annotations: selection -> tray -> send / write ---------------------

/** A window.getSelection() stub over one non-collapsed range. */
function selectionStub(text, element, rect, onRemove) {
  const range = {
    commonAncestorContainer: element,
    startContainer: element,
    startOffset: 0,
    endContainer: element,
    endOffset: String(text ?? '').length,
    collapse() {},
    cloneRange: () => ({ ...range }),
    getBoundingClientRect: () => rect ?? { left: 100, top: 300, right: 300, bottom: 320, width: 200, height: 20 },
  }
  return () => ({
    rangeCount: 1,
    isCollapsed: false,
    toString: () => text,
    removeAllRanges: () => {
      if (typeof onRemove === 'function') onRemove()
    },
    setBaseAndExtent: () => {},
    getRangeAt: () => range,
  })
}

/**
 * One synthetic flow item: an anchor element whose subtree carries `text`.
 * `children` model a turn-process row wrapping its member rows.
 */
function flowItemStub(key, text, children = []) {
  const element = {
    nodeType: 1,
    tagName: 'DIV',
    hidden: false,
    getAttribute: (name) => (name === 'data-chat-anchor-key' ? key : null),
    // Only the anchor selector matches: a flow item is not a field, a modal or
    // this plugin's own card, so the selection must survive readSelection().
    closest: (selector) => (selector === '[data-chat-anchor-key]' ? element : null),
    matches: (selector) => selector === '[data-chat-anchor-key]',
    contains: (other) => other === element || children.some((child) => child.contains(other)),
    childNodes: [],
  }
  const node = { nodeType: 3, data: text, textContent: text, parentElement: element }
  element.childNodes.push(node, ...children)
  return element
}

/**
 * One synthetic passage: a block element (P, LI, …) inside a flow item, with a
 * single text node. `closest` answers the anchor selector with the flow item
 * and a passage selector with the block itself.
 */
function passageStub(tagName, text) {
  const block = {
    nodeType: 1,
    tagName,
    hidden: false,
    childNodes: [],
    parentElement: null,
    contains: (other) => other === block || other === textNode,
  }
  const textNode = { nodeType: 3, data: text, textContent: text, parentElement: block }
  block.childNodes.push(textNode)
  block.closest = (selector) =>
    selector === '[data-chat-anchor-key]'
      ? block.parentElement
      : selector.includes('figcaption')
        ? block
        : null
  return { block, textNode }
}

/** One flow item made of passages, for whole-paragraph expansion. */
function passageFlowStub(key, passages) {
  const element = {
    nodeType: 1,
    tagName: 'DIV',
    hidden: false,
    childNodes: [],
    getAttribute: (name) => (name === 'data-chat-anchor-key' ? key : null),
    matches: (selector) => selector === '[data-chat-anchor-key]',
    contains: (other) => other === element || passages.some((item) => item.block.contains(other)),
    closest: (selector) => (selector === '[data-chat-anchor-key]' ? element : null),
  }
  for (const item of passages) {
    item.block.parentElement = element
    element.childNodes.push(item.block)
  }
  return element
}

{
  const booted = await boot({})
  booted.sandbox.getSelection = selectionStub('原文内容', { nodeType: 1, closest: () => null })
  check('annotation: selection captured', booted.runtime.captureSelection(), true)
  check('annotation: quote stored', booted.runtime.getSnapshot().annotationDraft?.quote, '原文内容')
  check('annotation: note starts empty', booted.runtime.getSnapshot().annotationNote, '')
  booted.runtime.setAnnotationNote('我觉得可行')
  check('annotation: note accepted', booted.runtime.getSnapshot().annotationNote, '我觉得可行')
  check('annotation: added to the tray', booted.runtime.addAnnotation(), true)
  const state = booted.runtime.getSnapshot()
  check('annotation: draft cleared after add', state.annotationDraft, null)
  check('annotation: tray count', state.annotations.length, 1)
  check('annotation: tray quote', state.annotations[0].quote, '原文内容')
  check('annotation: tray note', state.annotations[0].note, '我觉得可行')
  check('annotation: removable', booted.runtime.removeAnnotation(state.annotations[0].id), true)
  check('annotation: tray empty again', booted.runtime.getSnapshot().annotations.length, 0)
}

{
  // A remark typed in the card survives the 👍 / 👎 shortcut: the verdict is
  // written first and the user's own words follow it.
  const booted = await boot({})
  const plain = { nodeType: 1, closest: () => null }
  const capture = (passage) => {
    booted.sandbox.getSelection = selectionStub(passage, plain)
    return booted.runtime.captureSelection()
  }
  capture('引用甲')
  booted.runtime.setAnnotationNote('但第三点要改')
  check('quick reply: agree accepts a typed remark', booted.runtime.quickReply('agree'), true)
  check(
    'quick reply: verdict comes before the remark',
    booted.runtime.getSnapshot().annotations[0].note,
    '同意，但第三点要改',
  )
  capture('引用乙')
  booted.runtime.setAnnotationNote('先别动')
  check('quick reply: disagree accepts a typed remark', booted.runtime.quickReply('disagree'), true)
  check(
    'quick reply: disagree verdict comes before the remark',
    booted.runtime.getSnapshot().annotations[1].note,
    '不同意，先别动',
  )
  capture('引用丙')
  booted.runtime.setAnnotationNote('同意')
  booted.runtime.quickReply('agree')
  check('quick reply: an identical verdict is not repeated', booted.runtime.getSnapshot().annotations[2].note, '同意')
  capture('引用丁')
  check('quick reply: no remark keeps the bare verdict', booted.runtime.quickReply('agree'), true)
  check('quick reply: bare verdict note', booted.runtime.getSnapshot().annotations[3].note, '同意')
  let written = ''
  booted.runtime.attachComposer({ readDraft: () => '', setDraft: (value) => (written = value) })
  check('quick reply: write accepted', booted.runtime.writeAnnotations(), true)
  check('quick reply: composed message carries verdict + remark', written.includes('我的回答：同意，但第三点要改'), true)
}

{
  // 「作为答案」: the mark covers the whole paragraph the selection sits in, the
  // selected words become the note, and marking the same passage again replaces
  // the earlier note instead of stacking a second identical highlight.
  const booted = await boot({})
  booted.sandbox.document.createRange = () => ({
    setStart() {},
    setEnd() {},
    getBoundingClientRect: () => ({ left: 100, top: 300, right: 320, bottom: 320 }),
  })
  const first = passageStub('P', '第一段完整内容')
  const second = passageStub('P', '第二段完整内容')
  const flow = passageFlowStub('turn-9', [first, second])
  booted.sandbox.document.querySelectorAll = (selector) =>
    selector === '[data-chat-anchor-key]' ? [flow] : []
  let selected = '第一段'
  const range = {
    commonAncestorContainer: first.block,
    startContainer: first.textNode,
    startOffset: 0,
    endContainer: first.textNode,
    endOffset: 3,
    collapsed: false,
    getBoundingClientRect: () => ({ left: 100, top: 300, right: 220, bottom: 320 }),
    intersectsNode: (node) => node === first.textNode,
  }
  booted.sandbox.getSelection = () => ({
    rangeCount: 1,
    isCollapsed: false,
    toString: () => selected,
    anchorNode: first.textNode,
    anchorOffset: 0,
    focusNode: first.textNode,
    focusOffset: selected.length,
    getRangeAt: () => range,
    removeAllRanges() {},
  })
  check('answer: captured', booted.runtime.captureSelection(), true)
  check('answer: accepted', booted.runtime.markAsAnswer(), true)
  const firstNote = booted.runtime.getSnapshot().annotations[0]
  check('answer: the highlight covers the whole passage', firstNote.quote, '第一段完整内容')
  check('answer: the selection is the note', firstNote.note, '第一段')
  check('answer: the passage is anchored', firstNote.anchor?.key, 'turn-9')
  check('answer: the marked span starts the passage', firstNote.answer?.start, 0)
  check('answer: the marked span is the selection', firstNote.answer?.length, 3)

  selected = '第二段完整'
  range.intersectsNode = (node) => node === second.textNode
  check('answer: a second passage is captured', booted.runtime.captureSelection(), true)
  check('answer: a second passage is accepted', booted.runtime.markAsAnswer(), true)
  const tray = booted.runtime.getSnapshot().annotations
  check('answer: another passage stacks', tray.length, 2)
  check('answer: the second passage is highlighted', tray[1].quote, '第二段完整内容')

  selected = '第二段'
  check('answer: the same passage is captured again', booted.runtime.captureSelection(), true)
  check('answer: the same passage is accepted again', booted.runtime.markAsAnswer(), true)
  const replaced = booted.runtime.getSnapshot().annotations
  check('answer: the same passage is replaced, not stacked', replaced.length, 2)
  check('answer: the newer note wins', replaced[1].note, '第二段')
}

{
  // The same words twice in one paragraph: the mark lands on the occurrence the
  // user selected, not on the first `indexOf` match.
  const booted = await boot({})
  booted.sandbox.document.createRange = () => ({
    setStart() {},
    setEnd() {},
    getBoundingClientRect: () => ({ left: 100, top: 300, right: 220, bottom: 320 }),
  })
  const passage = passageStub('P', '这个东西我建议弹出建议两个字')
  const flow = passageFlowStub('turn-dup', [passage])
  booted.sandbox.document.querySelectorAll = (selector) =>
    selector === '[data-chat-anchor-key]' ? [flow] : []
  const range = {
    commonAncestorContainer: passage.textNode,
    startContainer: passage.textNode,
    startOffset: 9,
    endContainer: passage.textNode,
    endOffset: 11,
    collapsed: false,
    getBoundingClientRect: () => ({ left: 100, top: 300, right: 140, bottom: 320 }),
    intersectsNode: (node) => node === passage.textNode,
  }
  booted.sandbox.getSelection = () => ({
    rangeCount: 1,
    isCollapsed: false,
    toString: () => '建议',
    anchorNode: passage.textNode,
    anchorOffset: 9,
    focusNode: passage.textNode,
    focusOffset: 11,
    getRangeAt: () => range,
    removeAllRanges() {},
  })
  check('answer: a repeated word is captured', booted.runtime.captureSelection(), true)
  check('answer: a repeated word is accepted', booted.runtime.markAsAnswer(), true)
  const note = booted.runtime.getSnapshot().annotations[0]
  check('answer: the mark starts at the selected occurrence', note.answer?.start, 9)
  check('answer: the mark keeps the selected length', note.answer?.length, 2)
}

{
  // An answer note paints in its own registry, so the stylesheet can colour it
  // differently from a plain note without touching the other marks.
  const booted = await boot({ highlights: true })
  booted.runtime.setQuick(true)
  booted.sandbox.document.createRange = () => ({
    setStart() {},
    setEnd() {},
    getBoundingClientRect: () => ({ left: 100, top: 300, right: 320, bottom: 320 }),
  })
  const first = passageStub('P', '第一段完整内容')
  const flow = passageFlowStub('turn-11', [first])
  booted.sandbox.document.querySelectorAll = (selector) =>
    selector === '[data-chat-anchor-key]' ? [flow] : []
  const range = {
    commonAncestorContainer: first.block,
    startContainer: first.textNode,
    startOffset: 0,
    endContainer: first.textNode,
    endOffset: 3,
    collapsed: false,
    getBoundingClientRect: () => ({ left: 100, top: 300, right: 220, bottom: 320 }),
    intersectsNode: (node) => node === first.textNode,
  }
  booted.sandbox.getSelection = () => ({
    rangeCount: 1,
    isCollapsed: false,
    toString: () => '第一段',
    anchorNode: first.textNode,
    anchorOffset: 0,
    focusNode: first.textNode,
    focusOffset: 3,
    getRangeAt: () => range,
    removeAllRanges() {},
  })
  check('answer paint: captured', booted.runtime.captureSelection(), true)
  check('answer paint: accepted', booted.runtime.markAsAnswer(), true)
  const registry = booted.sandbox.CSS.highlights
  check('answer paint: the marked words are purple', registry.get('dsh-nudge-answers')?.ranges.length, 1)
  check('answer paint: the paragraph keeps its yellow remainder', registry.get('dsh-nudge-notes')?.ranges.length, 1)
}

{
  // A selection crossing paragraphs marks every passage it touches, joined in
  // document order, and the selection itself stays the note.
  const booted = await boot({})
  booted.sandbox.document.createRange = () => ({
    setStart() {},
    setEnd() {},
    getBoundingClientRect: () => ({ left: 100, top: 300, right: 320, bottom: 360 }),
  })
  const first = passageStub('P', '第一段完整内容')
  const second = passageStub('P', '第二段完整内容')
  const flow = passageFlowStub('turn-10', [first, second])
  booted.sandbox.document.querySelectorAll = (selector) =>
    selector === '[data-chat-anchor-key]' ? [flow] : []
  const selected = '第一段...第二段'
  const range = {
    commonAncestorContainer: flow,
    startContainer: first.textNode,
    startOffset: 0,
    endContainer: second.textNode,
    endOffset: 3,
    collapsed: false,
    getBoundingClientRect: () => ({ left: 100, top: 300, right: 320, bottom: 360 }),
    intersectsNode: (node) => node === first.textNode || node === second.textNode,
  }
  booted.sandbox.getSelection = () => ({
    rangeCount: 1,
    isCollapsed: false,
    toString: () => selected,
    anchorNode: first.textNode,
    anchorOffset: 0,
    focusNode: second.textNode,
    focusOffset: 3,
    getRangeAt: () => range,
    removeAllRanges() {},
  })
  check('answer: a cross-paragraph selection is captured', booted.runtime.captureSelection(), true)
  check('answer: a cross-paragraph selection is accepted', booted.runtime.markAsAnswer(), true)
  const note = booted.runtime.getSnapshot().annotations[0]
  check(
    'answer: every touched passage is highlighted in order',
    note.quote,
    '第一段完整内容\n\n第二段完整内容',
  )
  check('answer: the cross-paragraph note keeps the selection', note.note, selected)
}

{
  // Selections inside fields, modals and this window are ignored.
  const cases = [
    ['input', (selector) => (selector.includes('input') ? {} : null)],
    ['modal', (selector) => (selector.includes('aria-modal') ? {} : null)],
    ['nudge card', (selector) => (selector.includes('dsh-nudge-card') ? {} : null)],
  ]
  for (const [label, closest] of cases) {
    const booted = await boot({})
    booted.sandbox.getSelection = selectionStub('不该被引用', { nodeType: 1, closest })
    check(`annotation: ignores selection in ${label}`, booted.runtime.captureSelection(), false)
  }
}

{
  const booted = await boot({})
  booted.sandbox.getSelection = selectionStub('第二行\n\n第四行', { nodeType: 1, closest: () => null })
  booted.runtime.captureSelection()
  booted.runtime.addAnnotation()
  booted.runtime.attachComposer({ readDraft: () => '已有草稿', setDraft: () => {} })
  const writes = []
  booted.runtime.attachComposer({ readDraft: () => '已有草稿', setDraft: (value) => writes.push(value) })
  check('annotation: written to the composer', booted.runtime.writeAnnotations(), true)
  check(
    'annotation: quote block keeps paragraphs, two blank lines separate the draft',
    writes[0],
    '已有草稿\n\n\n> 第二行\n>\n> 第四行',
  )
  check('annotation: the written note stays in the tray', booted.runtime.getSnapshot().annotations.length, 1)
  check('annotation: the note is marked written', booted.runtime.getSnapshot().annotations[0].written, true)
}

{
  const booted = await boot({})
  booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '会话 A', retainedBy: { mainView: 1 } } } })
  await tick()
  booted.sandbox.getSelection = selectionStub('同一段文字', { nodeType: 1, closest: () => null })
  booted.runtime.captureSelection()
  booted.runtime.setAnnotationNote('这里我不同意')
  booted.runtime.addAnnotation()
  check('annotation: send delivers once', booted.runtime.sendAnnotations(), true)
  const request = booted.calls.prompt[0]?.request
  check('annotation: sent as one message', request?.content?.[0]?.text, '> 同一段文字\n我的回答：这里我不同意')
  check('annotation: send starts waiting', booted.runtime.getSnapshot().phase, 'waiting')
  check('annotation: tray emptied after send', booted.runtime.getSnapshot().annotations.length, 0)
}

{
  // Without an open conversation a send is refused and the tray survives.
  const booted = await boot({})
  booted.sandbox.getSelection = selectionStub('保留我', { nodeType: 1, closest: () => null })
  booted.runtime.captureSelection()
  booted.runtime.addAnnotation()
  check('annotation: send without session refused', booted.runtime.sendAnnotations(), false)
  check('annotation: tray survives a failed send', booted.runtime.getSnapshot().annotations.length, 1)
}

// --- annotations: the anchor that makes the highlight possible ----------

{
  // A passage selected inside a flow item is anchored at capture time, so the
  // note it becomes can be painted later.
  const booted = await boot({})
  booted.sandbox.document.createRange = () => ({
    setStart() {},
    setEnd() {},
    getBoundingClientRect: () => ({ left: 100, top: 300, right: 300, bottom: 320 }),
  })
  booted.sandbox.getSelection = selectionStub('可以标注', flowItemStub('turn-1', '这里是一段可以标注的原文'))
  booted.runtime.captureSelection()
  check(
    'anchor: capture keeps the flow item',
    booted.runtime.getSnapshot().annotationDraft?.anchor?.key,
    'turn-1',
  )
  booted.runtime.addAnnotation('同意')
  check(
    'anchor: the note stores its anchor',
    booted.runtime.getSnapshot().annotations[0].anchor?.key,
    'turn-1',
  )
}

{
  // A selection whose range went stale anchors by quote instead, and keeps the
  // surrounding context that locates it later.
  const booted = await boot({})
  booted.sandbox.getSelection = selectionStub('可以标注', { nodeType: 1, closest: () => null })
  booted.runtime.captureSelection()
  check(
    'anchor: a detached selection starts unanchored',
    booted.runtime.getSnapshot().annotationDraft?.anchor,
    null,
  )
  const item = flowItemStub('turn-2', '这里是一段可以标注的原文')
  booted.sandbox.document.querySelectorAll = (selector) =>
    selector === '[data-chat-anchor-key]' ? [item] : []
  booted.runtime.addAnnotation('同意')
  const note = booted.runtime.getSnapshot().annotations[0]
  check('anchor: the click recovers the flow item', note.anchor?.key, 'turn-2')
  check('anchor: the recovery keeps the context before it', note.anchor?.prefix, '这里是一段')
  check('anchor: the recovery keeps the context after it', note.anchor?.suffix, '的原文')
}

{
  // A turn-process row wraps its member rows; the passage belongs to the member.
  const booted = await boot({})
  booted.sandbox.getSelection = selectionStub('组里的句子', { nodeType: 1, closest: () => null })
  booted.runtime.captureSelection()
  const member = flowItemStub('turn-3', '组里的句子')
  const group = flowItemStub('group:turn-3', '', [member])
  booted.sandbox.document.querySelectorAll = () => [group, member]
  booted.runtime.addAnnotation('同意')
  check(
    'anchor: a wrapping group defers to its member',
    booted.runtime.getSnapshot().annotations[0].anchor?.key,
    'turn-3',
  )
}

{
  // The same passage in two unrelated flow items is not a guess: it stays
  // unanchored and leaves one diagnostic sample behind.
  const booted = await boot({})
  booted.sandbox.document.body = { textContent: '前文 重复的一句 后文' }
  booted.sandbox.getSelection = selectionStub('重复的一句', { nodeType: 1, closest: () => null })
  booted.runtime.captureSelection()
  booted.sandbox.document.querySelectorAll = () => [
    flowItemStub('turn-4', '重复的一句'),
    flowItemStub('turn-5', '重复的一句'),
  ]
  booted.runtime.addAnnotation('同意')
  check(
    'anchor: an ambiguous passage stays unanchored',
    booted.runtime.getSnapshot().annotations[0].anchor,
    null,
  )
  const ui = JSON.parse(booted.localStorage.getItem('dsh-nudge:ui') ?? '{}')
  const diag = Array.isArray(ui.anchorDiag) ? ui.anchorDiag : []
  check('anchor: a miss leaves one sample', diag.length, 1)
  check('anchor: the sample names the miss', diag[0]?.event, 'no-anchor')
  check('anchor: the sample counts the anchor elements', diag[0]?.flows, 2)
  check('anchor: the sample counts the passage carriers', diag[0]?.hits, 2)
  check('anchor: the sample says the text is on the page', diag[0]?.inBody, true)
}

{
  // A written note keeps its passage painted. The mark belongs to the
  // annotation, not to the input box: clearing the draft leaves it alone, and
  // only deleting the note ends it.
  const booted = await boot({ highlights: true })
  const item = flowItemStub('turn-9', '这里是一段可以继续标注的原文 第一段\n\n第二段')
  booted.sandbox.document.querySelectorAll = (selector) =>
    selector === '[data-chat-anchor-key]' ? [item] : []
  booted.sandbox.document.createRange = () => ({
    setStart() {},
    setEnd() {},
    getClientRects: () => [],
    getBoundingClientRect: () => ({ left: 100, top: 300, right: 300, bottom: 320 }),
  })
  booted.runtime.setQuick(true)
  booted.sandbox.getSelection = selectionStub('可以继续标注', item)
  check('written note: capture keeps the flow item', booted.runtime.captureSelection(), true)
  booted.runtime.setAnnotationNote('这条还在输入框里')
  check('written note: added to the tray', booted.runtime.addAnnotation(), true)
  const registry = booted.sandbox.CSS.highlights
  check('written note: the passage is painted', registry.get('dsh-nudge-notes')?.ranges.length, 1)
  check('written note: a plain note is not an answer', booted.runtime.getSnapshot().annotations[0].answer, undefined)
  let draft = ''
  booted.runtime.attachComposer({ readDraft: () => draft, setDraft: (value) => (draft = value) })
  check('written note: write accepted', booted.runtime.writeAnnotations(), true)
  check(
    'written note: the answer sits under its quote',
    draft,
    '> 可以继续标注\n我的回答：这条还在输入框里',
  )
  check('written note: the note stays in the tray', booted.runtime.getSnapshot().annotations.length, 1)
  check('written note: the note is marked written', booted.runtime.getSnapshot().annotations[0].written, true)
  check('written note: the passage stays painted', registry.get('dsh-nudge-notes')?.ranges.length, 1)
  draft = ''
  booted.dispatchWindow('scroll', {})
  await sleep(200)
  check('written note: an emptied draft keeps the mark', registry.get('dsh-nudge-notes')?.ranges.length, 1)
  check('written note: a second write has nothing left to do', booted.runtime.writeAnnotations(), false)
  const id = booted.runtime.getSnapshot().annotations[0].id
  check('written note: delete accepted', booted.runtime.removeAnnotation(id), true)
  check('written note: deleting the note ends the mark', registry.has('dsh-nudge-notes'), false)
  check('written note: the tray is empty after delete', booted.runtime.getSnapshot().annotations.length, 0)
}

{
  // A stored key can stop naming an element: the turn is re-rendered under a
  // new key once it stops streaming. The quote still identifies the passage,
  // so the mark follows the text instead of waiting for a key that is gone.
  const booted = await boot({ highlights: true })
  const stale = flowItemStub('turn-10', '这里是一段换过 key 的原文')
  booted.sandbox.document.querySelectorAll = (selector) =>
    selector === '[data-chat-anchor-key]' ? [stale] : []
  booted.sandbox.document.createRange = () => ({
    setStart() {},
    setEnd() {},
    getClientRects: () => [],
    getBoundingClientRect: () => ({ left: 100, top: 300, right: 300, bottom: 320 }),
  })
  booted.runtime.setQuick(true)
  booted.sandbox.getSelection = selectionStub('换过 key 的原文', stale)
  booted.runtime.captureSelection()
  booted.runtime.addAnnotation('同意')
  check(
    'recovered mark: the note kept its key',
    booted.runtime.getSnapshot().annotations[0].anchor?.key,
    'turn-10',
  )
  const registry = booted.sandbox.CSS.highlights
  const fresh = flowItemStub('turn-11', '这里是一段换过 key 的原文')
  booted.sandbox.document.querySelectorAll = (selector) =>
    selector === '[data-chat-anchor-key]' ? [fresh] : []
  booted.dispatchWindow('scroll', {})
  await sleep(200)
  check('recovered mark: a gone key still paints its quote', registry.get('dsh-nudge-notes')?.ranges.length, 1)
}

/**
 * One flow item that counts how often its text is projected, so a check can
 * tell "searched the transcript again" from "reused the last answer".
 */
function countedFlowItem(key, text, counter) {
  const element = flowItemStub(key, text)
  const nodes = element.childNodes
  Object.defineProperty(element, 'childNodes', {
    get() {
      counter.walks += 1
      return nodes
    },
  })
  return element
}

{
  // A note whose row is gone must not re-search the whole transcript on every
  // repaint: a streaming turn re-renders constantly, and that search is the
  // expensive half. The first pass after the row is replaced searches once; a
  // repaint inside the retry window reuses the answer; after the window the
  // search tries again.
  const booted = await boot({ highlights: true })
  const original = flowItemStub('turn-20', '这里是一段会消失的原文')
  booted.sandbox.document.querySelectorAll = (selector) =>
    selector === '[data-chat-anchor-key]' ? [original] : []
  booted.sandbox.document.createRange = () => ({
    setStart() {},
    setEnd() {},
    getClientRects: () => [],
    getBoundingClientRect: () => ({ left: 100, top: 300, right: 300, bottom: 320 }),
  })
  booted.runtime.setQuick(true)
  booted.sandbox.getSelection = selectionStub('会消失的原文', original)
  check('stale note: captured', booted.runtime.captureSelection(), true)
  booted.runtime.addAnnotation('同意')
  const registry = booted.sandbox.CSS.highlights
  check('stale note: painted while its row is here', registry.get('dsh-nudge-notes')?.ranges.length, 1)

  // The row is replaced by two unrelated rows: the passage is nowhere.
  const counter = { walks: 0 }
  const left = countedFlowItem('turn-21', '第一段别的文字', counter)
  const right = countedFlowItem('turn-22', '第二段别的文字', counter)
  booted.sandbox.document.querySelectorAll = (selector) =>
    selector === '[data-chat-anchor-key]' ? [left, right] : []
  booted.dispatchWindow('scroll', {})
  await waitFor(() => counter.walks === 2, { timeout: 2000 })
  check('stale note: the first miss searches every row', counter.walks, 2)
  check('stale note: nothing is painted on a guess', registry.has('dsh-nudge-notes'), false)

  booted.dispatchWindow('scroll', {})
  await sleep(200)
  check('stale note: a repaint inside the window reuses the answer', counter.walks, 2)

  await sleep(1700) // the retry window itself is 1500ms; this only waits it out
  booted.dispatchWindow('scroll', {})
  await waitFor(() => counter.walks === 4, { timeout: 2000 })
  check('stale note: the search retries after the window', counter.walks, 4)
}

{
  // A new flow item is the one thing that can bring a lost passage back: the
  // observer raises the generation, so the next repaint searches at once
  // instead of waiting out the retry window.
  const booted = await boot({ highlights: true, observer: true })
  const original = flowItemStub('turn-30', '这里是一段会回来的原文')
  booted.sandbox.document.querySelectorAll = (selector) =>
    selector === '[data-chat-anchor-key]' ? [original] : []
  booted.sandbox.document.createRange = () => ({
    setStart() {},
    setEnd() {},
    getClientRects: () => [],
    getBoundingClientRect: () => ({ left: 100, top: 300, right: 300, bottom: 320 }),
  })
  booted.runtime.setQuick(true)
  booted.sandbox.getSelection = selectionStub('会回来的原文', original)
  booted.runtime.captureSelection()
  booted.runtime.addAnnotation('同意')
  const registry = booted.sandbox.CSS.highlights
  check('new row: painted while its row is here', registry.get('dsh-nudge-notes')?.ranges.length, 1)

  // The row disappears: the buffered search runs once and finds nothing.
  const other = flowItemStub('turn-31', '别的文字')
  booted.sandbox.document.querySelectorAll = (selector) =>
    selector === '[data-chat-anchor-key]' ? [other] : []
  booted.dispatchWindow('scroll', {})
  await sleep(200)
  check('new row: the lost passage is not painted', registry.has('dsh-nudge-notes'), false)

  // A new row carries the passage back. Even though the retry window has not
  // elapsed, the record batch says a flow item appeared, so the search runs on
  // the very next repaint.
  const fresh = flowItemStub('turn-32', '这里是一段会回来的原文')
  booted.sandbox.document.querySelectorAll = (selector) =>
    selector === '[data-chat-anchor-key]' ? [other, fresh] : []
  booted.observers[0].callback([{ type: 'childList', addedNodes: [fresh], removedNodes: [] }])
  await waitFor(() => registry.get('dsh-nudge-notes')?.ranges.length === 1, { timeout: 2000 })
  check(
    'new row: the search runs without waiting out the window',
    registry.get('dsh-nudge-notes')?.ranges.length,
    1,
  )
}

{
  // A painted mark is a live range over the transcript's text nodes. When the
  // shell re-renders that row with fresh nodes, the range collapses; a broken
  // mark is repainted in the observer callback, which runs before the browser
  // paints. Only changes inside the transcript repaint at all, and an
  // unchanged set of ranges keeps its Highlight, so the page is not repainted
  // for nothing on every keystroke elsewhere.
  const booted = await boot({ highlights: true, observer: true })
  const item = flowItemStub('turn-20', '这里是一段会被重新渲染的原文')
  item.childNodes[0].isConnected = true
  item.textContent = item.childNodes[0].data
  /** Every repaint scans the transcript rows once; this counts the scans. */
  let scans = 0
  booted.sandbox.document.querySelectorAll = (selector) => {
    if (selector !== '[data-chat-anchor-key]') return []
    scans += 1
    return [item]
  }
  booted.sandbox.document.createRange = () => ({
    collapsed: false,
    startContainer: null,
    startOffset: 0,
    endContainer: null,
    endOffset: 0,
    setStart(node, offset) {
      this.startContainer = node
      this.startOffset = offset
    },
    setEnd(node, offset) {
      this.endContainer = node
      this.endOffset = offset
    },
    getClientRects: () => [],
    getBoundingClientRect: () => ({ left: 100, top: 300, right: 300, bottom: 320 }),
  })
  booted.runtime.setQuick(true)
  booted.sandbox.getSelection = selectionStub('会被重新渲染', item)
  booted.runtime.captureSelection()
  booted.runtime.addAnnotation('同意')
  const registry = booted.sandbox.CSS.highlights
  const painted = registry.get('dsh-nudge-notes')
  check('re-render: the passage is painted', painted?.ranges.length, 1)
  check('re-render: the page is observed', booted.mutate([]), 1)

  /** One mutation record whose target sits inside (or outside) the transcript. */
  const inside = { type: 'childList', target: item, addedNodes: [], removedNodes: [] }
  const outside = { type: 'childList', target: { nodeType: 1, closest: () => null }, addedNodes: [], removedNodes: [] }

  // A change outside every flow item (this window, the shell's chrome) cannot
  // move a mark: nothing is repainted, not even after the debounce.
  const scansBefore = scans
  booted.mutate([outside])
  await sleep(200)
  check('re-render: churn outside the transcript never repaints', scans, scansBefore)
  check('re-render: the mark is left as it was', registry.get('dsh-nudge-notes') === painted, true)

  // A change inside the transcript repaints after the debounce; the ranges are
  // the same, so the painted Highlight is kept instead of being replaced.
  booted.mutate([inside])
  check('re-render: transcript churn does not repaint at once', registry.get('dsh-nudge-notes') === painted, true)
  await sleep(200)
  check('re-render: an unchanged set keeps its highlight', registry.get('dsh-nudge-notes') === painted, true)

  // The row re-renders: same text, fresh node, the painted range is orphaned.
  const fresh = { nodeType: 3, data: item.childNodes[0].data, textContent: item.childNodes[0].data, parentElement: item, isConnected: true }
  item.childNodes[0].isConnected = false
  item.childNodes[0] = fresh
  booted.mutate([inside])
  const repaired = registry.get('dsh-nudge-notes')
  check('re-render: a replaced row is repainted in the same turn', repaired !== painted, true)
  check('re-render: the mark moves onto the fresh text', repaired?.ranges[0]?.startContainer === fresh, true)

  // The same holds for a range the browser collapsed in place.
  repaired.ranges[0].collapsed = true
  booted.mutate([inside])
  check('re-render: a collapsed mark is repainted in the same turn', registry.get('dsh-nudge-notes') !== repaired, true)

  // With quick notes off nothing is painted, so nothing is repaired.
  booted.runtime.setQuick(false)
  booted.mutate([inside])
  check('re-render: quick notes off paints nothing', registry.has('dsh-nudge-notes'), false)
}

{
  // The repository advertises the selection gesture, and a capture opens the
  // beside-selection card instead of a box inside the window.
  const booted = await boot({})
  booted.runtime.setQuick(true)
  booted.runtime.setAnnotationExpanded(true)
  const View = booted.registrations.find((item) => item.entry.name === 'shell.overlay').Component
  const hint = findByClass(View(), 'dsh-nudge-annotation-hint')
  includes('annotation: repository explains the gesture', hint?.children?.[0], '选中对话里的文字')
  booted.sandbox.getSelection = selectionStub('原文内容', { nodeType: 1, closest: () => null })
  booted.runtime.captureSelection()
  const tree = View()
  const popup = findByClass(tree, 'dsh-nudge-popup')
  check('annotation: capture opens the selection card', Boolean(popup), true)
  check(
    'annotation: card no longer repeats the quoted text',
    findByClass(popup, 'dsh-nudge-popup-quote'),
    null,
  )
  check(
    'annotation: the card carries no close button',
    findByClass(popup, 'dsh-nudge-popup-close'),
    null,
  )
  // A button's label is its text children; the verdicts also carry a glyph.
  const labelOf = (item) => (item?.children ?? []).filter((child) => typeof child === 'string').join('')
  const agreeButton = findByClass(popup, 'dsh-nudge-popup-agree')
  const disagreeButton = findByClass(popup, 'dsh-nudge-popup-disagree')
  check(
    'annotation: the two verdicts sit in their own treatment',
    Boolean(agreeButton && disagreeButton),
    true,
  )
  check(
    'annotation: the verdicts are words, not emoji',
    [agreeButton, disagreeButton].map(labelOf).join('|'),
    '同意|不同意',
  )
  check(
    'annotation: a glyph carries the verdict alongside the colour',
    [agreeButton, disagreeButton].map((item) => item?.children?.[0]?.children?.[0]).join(''),
    '✓✕',
  )
  check('annotation: the card paints no emoji', findByClass(popup, 'emoji'), null)
  check(
    'annotation: the verdicts explain what they record',
    agreeButton?.props?.['aria-label'],
    '同意这段，记成批注',
  )
  const field = findByClass(popup, 'dsh-nudge-popup-field')
  const copyButton = findByClass(field, 'dsh-nudge-popup-copy')
  check(
    'annotation: copying sits with the field, not the actions',
    copyButton?.props?.['aria-label'],
    '复制选中的原文',
  )
  check('annotation: copying is one icon, not a label', copyButton?.children?.[0]?.type, 'svg')
  const actions = findByClass(popup, 'dsh-nudge-popup-row')
  check(
    'annotation: the action row holds only outcomes',
    findAllByClass(actions, 'dsh-nudge-popup-copy').length,
    0,
  )
  const answerButton = findByClass(popup, 'dsh-nudge-popup-answer')
  check('annotation: card offers the answer action', labelOf(answerButton), '记为答案')
  check(
    'annotation: the answer action explains itself',
    answerButton?.props?.title,
    '记为答案：高亮整段，选中的文字作为批注',
  )
  check(
    'annotation: no separate commit button competes with the shortcut',
    findByClass(popup, 'dsh-nudge-popup-note'),
    null,
  )
  check('annotation: the card carries four actions', (findAllByTag(popup, 'button') ?? []).length, 4)
  check(
    'annotation: actions follow the usage order',
    (findAllByTag(actions, 'button') ?? []).map(labelOf).join('|'),
    '记为答案|同意|不同意',
  )
  check(
    'annotation: copy reports its own result',
    await booted.runtime.copyDraftQuote(),
    false,
  )
  check(
    'annotation: card drops the key-legend line',
    findByClass(popup, 'dsh-nudge-popup-hint'),
    null,
  )
  check(
    'annotation: card is placed over the quote, not beside it',
    popup?.props?.style?.transform,
    'translateY(-100%)',
  )
  check('annotation: window keeps no compose box', findByClass(tree, 'dsh-nudge-annotation-compose'), null)

  // Typed words turn the shortcut into a commit: the label says what the click
  // will do, and the words are kept instead of being replaced by the quote.
  booted.runtime.setAnnotationNote('这里为什么这么改？')
  const typedPopup = findByClass(View(), 'dsh-nudge-popup')
  const commitButton = findByClass(typedPopup, 'dsh-nudge-popup-answer')
  check('annotation: a typed note renames the shortcut', labelOf(commitButton), '存为批注')
  check(
    'annotation: the renamed shortcut keeps the Enter hint',
    commitButton?.props?.title,
    '存为批注 (Enter)',
  )
  commitButton?.props?.onClick?.()
  const committed = booted.runtime.getSnapshot().annotations.slice(-1)[0]
  check('annotation: the click stores the typed words', committed?.note, '这里为什么这么改？')
  check('annotation: the click paints no answer mark', committed?.answer, undefined)
  check('annotation: the click keeps the selected quote', committed?.quote, '原文内容')

  // Emptying the field hands the shortcut back to the answer mark.
  booted.sandbox.getSelection = selectionStub('下一段原文', { nodeType: 1, closest: () => null })
  booted.runtime.captureSelection()
  booted.runtime.setAnnotationNote('   ')
  const blankPopup = findByClass(View(), 'dsh-nudge-popup')
  check(
    'annotation: a blank note restores the answer shortcut',
    labelOf(findByClass(blankPopup, 'dsh-nudge-popup-answer')),
    '记为答案',
  )
}

{
  // Placement after a selection. Only a phrase picked out of one paragraph or
  // heading keeps the shortcut — the answer button sits under the release
  // point, one click away. A whole passage, a code block, a table cell, a
  // selection crossing several blocks and a double-clicked word are read,
  // copied or quoted instead, so their card hugs the cursor, opening beside
  // the hand rather than over the passage.
  const booted = await boot({})
  booted.runtime.setQuick(true)
  const whole = passageStub('P', '整段正文甲一二三四')
  const almost = passageStub('P', '整段正文乙一二三四五')
  const phrase = passageStub('P', '整段正文丙一二三四五')
  const heading = passageStub('H2', '标题里的一段文字')
  const item = passageStub('LI', '列表项里的一段文字')
  const code = passageStub('PRE', '代码里的一段')
  const cell = passageStub('P', '表格单元格里的文字')
  const flow = passageFlowStub('turn-13', [whole, almost, phrase, heading, item, code])
  const cellFlow = passageFlowStub('turn-14', [cell])
  const table = { nodeType: 1, tagName: 'TABLE' }
  cell.block.closest = (selector) =>
    selector === '[data-chat-anchor-key]' ? cellFlow : selector === 'table' ? table : null
  booted.sandbox.document.querySelectorAll = (selector) =>
    selector === '[data-chat-anchor-key]' ? [flow, cellFlow] : []
  const View = booted.registrations.find((item) => item.entry.name === 'shell.overlay').Component
  const pointer = { x: 520, y: 300 }
  const box = { left: 400, top: 300, right: 700, bottom: 322, width: 300, height: 22 }
  const placeWith = (range, quote, label) => {
    booted.sandbox.getSelection = () => ({
      rangeCount: 1,
      isCollapsed: false,
      toString: () => quote,
      anchorNode: range.startContainer,
      anchorOffset: range.startOffset,
      focusNode: range.endContainer,
      focusOffset: range.endOffset,
      getRangeAt: () => range,
      removeAllRanges() {},
    })
    check(`placement: captured "${label}"`, booted.runtime.captureSelection(pointer), true)
    const style = findByClass(View(), 'dsh-nudge-popup')?.props?.style
    return { style, draft: booted.runtime.getSnapshot().annotationDraft }
  }
  const place = (passage, count) => {
    const range = {
      commonAncestorContainer: passage.block,
      startContainer: passage.textNode,
      startOffset: 0,
      endContainer: passage.textNode,
      endOffset: count,
      collapsed: false,
      cloneRange: () => range,
      getBoundingClientRect: () => box,
      intersectsNode: (node) => node === passage.textNode,
    }
    const quote = passage.textNode.data.slice(0, count)
    return placeWith(range, quote, quote)
  }
  const shortcut = (result) =>
    Number.parseFloat(result.style?.left) + 44 === pointer.x && result.style?.top === '324px'
  const hugs = (result) =>
    result.style?.left === '530px' &&
    result.style?.top === '290px' &&
    result.style?.transform === 'translateY(-100%)'

  // Every character selected: never a phrase, so its card hugs the cursor
  // instead of putting a button under it.
  const full = place(whole, 9)
  check('placement: a whole-passage selection is not a phrase', full.draft?.phrasePassage, false)
  check('placement: it hugs the cursor', hugs(full), true)

  // One character short is still the paragraph to the eye: 9 of 10 counts.
  const edge = place(almost, 9)
  check('placement: 90% of the passage already counts as whole', edge.draft?.phrasePassage, false)
  check('placement: the boundary case hugs the cursor too', hugs(edge), true)

  // A phrase inside the passage keeps the one-click shortcut.
  const part = place(phrase, 8)
  check('placement: a phrase inside the passage carries the shortcut', part.draft?.phrasePassage, true)
  check(
    'placement: the answer button stays centred on the release point',
    Number.parseFloat(part.style?.left) + 44,
    pointer.x,
  )
  check('placement: the card is pinned below the release point', part.style?.top, '324px')
  check('placement: a heading phrase keeps it too', shortcut(place(heading, 4)), true)
  check('placement: a list item phrase keeps it too', shortcut(place(item, 4)), true)

  // Everything that is not a phrase of one paragraph hugs the cursor instead.
  check('placement: a code block selection hugs the cursor', hugs(place(code, 4)), true)
  check('placement: a table cell selection hugs the cursor', hugs(place(cell, 4)), true)
  const across = {
    commonAncestorContainer: flow,
    startContainer: phrase.textNode,
    startOffset: 0,
    endContainer: heading.textNode,
    endOffset: 4,
    collapsed: false,
    cloneRange: () => across,
    getBoundingClientRect: () => box,
    intersectsNode: (node) => node === phrase.textNode || node === heading.textNode,
  }
  const multiText = `${phrase.textNode.data.slice(0, 4)}\n\n${heading.textNode.data.slice(0, 4)}`
  check(
    'placement: a selection across two blocks hugs the cursor',
    hugs(placeWith(across, multiText, '跨两段')),
    true,
  )

  // A selection that names no passage (outside the transcript) keeps off too.
  booted.sandbox.getSelection = selectionStub('正文之外', { nodeType: 1, closest: () => null }, box)
  booted.runtime.captureSelection(pointer)
  const outside = findByClass(View(), 'dsh-nudge-popup')?.props?.style
  check('placement: a selection outside the transcript hugs the cursor', outside?.left, '530px')
}

{
  // A double-click picks a word; the click that follows belongs to the text,
  // not to 记为答案, so the card keeps off the release point.
  const booted = await boot({})
  booted.runtime.setQuick(true)
  const passage = passageStub('P', '双击选中的那个词后面还有字')
  const flow = passageFlowStub('turn-15', [passage])
  booted.sandbox.document.querySelectorAll = (selector) =>
    selector === '[data-chat-anchor-key]' ? [flow] : []
  const box = { left: 400, top: 300, right: 700, bottom: 322, width: 300, height: 22 }
  booted.sandbox.getSelection = () => {
    const range = {
      commonAncestorContainer: passage.block,
      startContainer: passage.textNode,
      startOffset: 0,
      endContainer: passage.textNode,
      endOffset: 4,
      collapsed: false,
      cloneRange: () => range,
      getBoundingClientRect: () => box,
      intersectsNode: (node) => node === passage.textNode,
    }
    return {
      rangeCount: 1,
      isCollapsed: false,
      toString: () => passage.textNode.data.slice(0, 4),
      anchorNode: passage.textNode,
      anchorOffset: 0,
      focusNode: passage.textNode,
      focusOffset: 4,
      getRangeAt: () => range,
      removeAllRanges() {},
    }
  }
  booted.dispatch('mouseup', { clientX: 520, clientY: 300, detail: 2 })
  await waitFor(() => booted.runtime.getSnapshot().annotationDraft !== null, { timeout: 3000 })
  const draft = booted.runtime.getSnapshot().annotationDraft
  const View = booted.registrations.find((item) => item.entry.name === 'shell.overlay').Component
  const style = findByClass(View(), 'dsh-nudge-popup')?.props?.style
  check('placement: a double-clicked word is captured', draft?.quote, passage.textNode.data.slice(0, 4))
  check('placement: a double-clicked word is not a phrase', draft?.phrasePassage, false)
  check('placement: a double-clicked word hugs the cursor', style?.left, '530px')
}

{
  // The in-place editor: a painted passage (or a tray row) opens the note card
  // over the very box that was clicked. The window itself stays as it was.
  const booted = await boot({})
  booted.runtime.setQuick(true)
  booted.sandbox.getSelection = selectionStub('要改的那段原文', { nodeType: 1, closest: () => null })
  booted.runtime.captureSelection()
  booted.runtime.addAnnotation('原来的批注')
  const View = booted.registrations.find((item) => item.entry.name === 'shell.overlay').Component
  const id = booted.runtime.getSnapshot().annotations[0].id
  const rect = { left: 120, top: 300, right: 420, bottom: 322, width: 300, height: 22 }
  check('edit: opening accepted', booted.runtime.startEditAnnotation(id, rect), true)
  let tree = View()
  let popup = findByClass(tree, 'dsh-nudge-edit-popup')
  check('edit: the bubble opens over the passage', Boolean(popup), true)
  check('edit: the bubble carries no close button', findByClass(popup, 'dsh-nudge-popup-close'), null)
  check('edit: the window leaves its tray folded', findByClass(tree, 'dsh-nudge-annotation-tray'), null)
  check('edit: the passage is not repeated', findByClass(popup, 'dsh-nudge-edit-quote'), null)
  check('edit: the field holds the stored note', findByClass(popup, 'dsh-nudge-edit-input')?.props?.value, '原来的批注')
  check('edit: the field starts two lines tall', findByClass(popup, 'dsh-nudge-edit-input')?.props?.rows, 2)
  check('edit: it hangs above the passage', popup?.props?.style?.top, '290px')
  check('edit: it is centred on the passage', popup?.props?.style?.left, '100px')
  check('edit: it opens upwards', popup?.props?.style?.transform, 'translateY(-100%)')
  check('edit: card drops the key-legend line', findByClass(popup, 'dsh-nudge-popup-hint'), null)
  check('edit: it offers saving', findByClass(popup, 'dsh-nudge-popup-save')?.children?.[0], '保存')
  check('edit: it offers removal', findByClass(popup, 'dsh-nudge-edit-delete')?.children?.[0], '取消高亮')
  check(
    'edit: one commit first, removal last',
    (findAllByTag(findByClass(popup, 'dsh-nudge-popup-row'), 'button') ?? [])
      .map((button) => button?.children?.[0])
      .join('|'),
    '保存|取消高亮',
  )

  // Clicking the same mark again only moves the bubble: a half-typed note stays
  // in the field.
  booted.runtime.setAnnotationNote('改到一半')
  booted.runtime.startEditAnnotation(id, { left: 120, top: 500, right: 420, bottom: 522, width: 300, height: 22 })
  check('edit: a second click keeps the typing', booted.runtime.getSnapshot().annotationNote, '改到一半')
  check('edit: a second click moves the bubble', booted.runtime.editPopupPosition().top, '490px')

  check('edit: save accepted', booted.runtime.saveEditedAnnotation(), true)
  check('edit: the note is stored', booted.runtime.getSnapshot().annotations[0].note, '改到一半')
  check('edit: the bubble closes on save', findByClass(View(), 'dsh-nudge-edit-popup'), null)

  // A new capture owns the screen; the editor must not lurk behind it.
  booted.runtime.startEditAnnotation(id, rect)
  booted.sandbox.getSelection = selectionStub('另一段', { nodeType: 1, closest: () => null })
  check('edit: a new capture lands', booted.runtime.captureSelection(), true)
  check('edit: the editor steps aside for it', findByClass(View(), 'dsh-nudge-edit-popup'), null)

  // The tray row opens the same bubble, hung off its own box.
  booted.runtime.setAnnotationExpanded(true)
  tree = View()
  const row = findByClass(tree, 'dsh-nudge-annotation-open')
  row?.props?.onClick?.({
    currentTarget: {
      getBoundingClientRect: () => ({ left: 40, top: 600, right: 300, bottom: 652, width: 260, height: 52 }),
    },
  })
  popup = findByClass(View(), 'dsh-nudge-edit-popup')
  check('edit: the tray row opens the same bubble', Boolean(popup), true)
  check('edit: it hangs off the row', popup?.props?.style?.top, '590px')
}

{
  // A document-wide mouseup can belong to a click elsewhere (a sidebar click
  // that does not collapse the selection). That pointer must not drag the card
  // away from the passage the card is about.
  const booted = await boot({})
  booted.runtime.setQuick(true)
  const View = booted.registrations.find((item) => item.entry.name === 'shell.overlay').Component
  const quoteRect = { left: 100, top: 300, right: 300, bottom: 320, width: 200, height: 20 }
  booted.sandbox.getSelection = selectionStub('选中的一段话', { nodeType: 1, closest: () => null }, quoteRect)
  check('annotation: a far pointer still captures', booted.runtime.captureSelection({ x: 900, y: 500 }), true)
  let popup = findByClass(View(), 'dsh-nudge-popup')
  check('annotation: a far click does not move the card', popup?.props?.style?.left, '30px')
  check(
    'annotation: a far click falls back to the quote box',
    popup?.props?.style?.transform,
    'translateY(-100%)',
  )
  check(
    'annotation: the fallback card grows from the quote centre',
    popup?.props?.style?.transformOrigin,
    '170px 0px',
  )

  // A pointer that ended a phrase picked out of a paragraph stays the anchor.
  const near = await boot({})
  near.runtime.setQuick(true)
  const passage = passageStub('P', '选中的一段话')
  const flow = passageFlowStub('turn-16', [passage])
  near.sandbox.document.querySelectorAll = (selector) =>
    selector === '[data-chat-anchor-key]' ? [flow] : []
  const nearRange = {
    commonAncestorContainer: passage.block,
    startContainer: passage.textNode,
    startOffset: 0,
    endContainer: passage.textNode,
    endOffset: 4,
    collapsed: false,
    cloneRange: () => nearRange,
    getBoundingClientRect: () => quoteRect,
    intersectsNode: (node) => node === passage.textNode,
  }
  near.sandbox.getSelection = () => ({
    rangeCount: 1,
    isCollapsed: false,
    toString: () => passage.textNode.data.slice(0, 4),
    anchorNode: passage.textNode,
    anchorOffset: 0,
    focusNode: passage.textNode,
    focusOffset: 4,
    getRangeAt: () => nearRange,
    removeAllRanges() {},
  })
  near.runtime.captureSelection({ x: 150, y: 310 })
  const nearView = near.registrations.find((item) => item.entry.name === 'shell.overlay').Component
  popup = findByClass(nearView(), 'dsh-nudge-popup')
  check('annotation: the release point anchors the answer button', popup?.props?.style?.left, '106px')
  check('annotation: the card opens above the release point', popup?.props?.style?.top, '334px')
  check(
    'annotation: the card grows from the release point',
    popup?.props?.style?.transformOrigin,
    '44px 100%',
  )
}

// --- turbo mode: no primary button, double-click runs a prompt ----------


{
  // Pinned prompts ride the composer's own left row: one click appends the
  // prompt to the draft on a new line; the floating window is not involved.
  const booted = await boot({})
  const first = booted.runtime.getSnapshot().presets[0]
  check('input bar: pinning accepted', booted.runtime.setPresetPinned(first.id, true), true)
  check('input bar: pin state stored', booted.runtime.getSnapshot().presets[0].pinned, true)

  const entry = booted.registrations.find((item) => item.entry.name === 'conversation.input.left')
  check('input bar: the slot entry is registered', Boolean(entry), true)
  const bar = entry.Component()
  const chips = findAllByClass(bar, 'dsh-nudge-bar-chip')
  check('input bar: the pinned prompt is a chip', chips[0]?.children?.[0], first.label)
  check('input bar: the skills entry rides the row', Boolean(findByClass(bar, 'dsh-nudge-bar-skills')), true)
  check(
    'input bar: the skills entry opens settings',
    typeof findByClass(bar, 'dsh-nudge-bar-skills')?.props?.onClick,
    'function',
  )

  const writes = []
  booted.runtime.attachComposer({ readDraft: () => '已有内容', setDraft: (value) => writes.push(value) })
  findByClass(bar, 'dsh-nudge-bar-item')?.props?.onClick?.()
  check('input bar: one click appends on a new line', writes[0], '已有内容\n' + first.text)

  check('input bar: the window place does not gate the bar', booted.runtime.setPresetEnabled(first.id, false), true)
  check('input bar: a window-off prompt stays in the bar', Boolean(findByClass(entry.Component(), 'dsh-nudge-bar-chip')), true)
  check('input bar: unpinning accepted', booted.runtime.setPresetPinned(first.id, false), true)
  check(
    'input bar: the all entry stays with nothing pinned',
    Boolean(findByClass(entry.Component(), 'dsh-nudge-bar-all-btn')),
    true,
  )
  check(
    'input bar: no chip without a pin',
    (findAllByClass(entry.Component(), 'dsh-nudge-bar-chip') ?? []).length,
    0,
  )
  check(
    'input bar: the skills entry stays with nothing pinned',
    Boolean(findByClass(entry.Component(), 'dsh-nudge-bar-skills')),
    true,
  )
  check('input bar: window place back on', booted.runtime.setPresetEnabled(first.id, true), true)

  // Five pinned prompts: four chips on the row, the panel still lists all.
  for (const label of ['临时甲', '临时乙']) {
    const added = booted.runtime.addPreset(label, '内容' + label)
    if (added.ok) booted.runtime.setPresetPinned(added.id, true)
  }
  for (const preset of booted.runtime.getSnapshot().presets.slice(0, 5)) {
    booted.runtime.setPresetPinned(preset.id, true)
  }
  const full = entry.Component()
  check('input bar: four chips, the rest stay out of the row', (findAllByClass(full, 'dsh-nudge-bar-chip') ?? []).length, 4)
  check('input bar: the all entry is a list button', Boolean(findByClass(full, 'dsh-nudge-bar-all-btn')), true)
  const total = booted.runtime.getSnapshot().presets.length
  check('input bar: the panel lists every quick input as a chip', (findAllByClass(full, 'dsh-nudge-chip-pill') ?? []).length, total)
  check('input bar: every panel chip is one control', (findAllByClass(full, 'dsh-nudge-chip-side') ?? []).length, 0)
  check('input bar: the panel is the window row', Boolean(findByClass(full, 'dsh-nudge-presets')), true)
  check('input bar: the panel carries the add chip', Boolean(findByClass(full, 'dsh-nudge-chip-add')), true)
  writes.length = 0
  const panelChips = findAllByClass(full, 'dsh-nudge-chip-pill') ?? []
  panelChips[0]?.props?.onClick?.()
  check(
    'input bar: a panel chip writes its prompt on a new line',
    writes[0],
    '已有内容\n' + booted.runtime.getSnapshot().presets[0].text,
  )
  check(
    'input bar: a panel chip carries the send key too',
    typeof panelChips[0]?.props?.onKeyDown,
    'function',
  )
  findByClass(full, 'dsh-nudge-chip-add')?.props?.onClick?.()
  check('input bar: the add chip opens the form in the panel', Boolean(findByClass(entry.Component(), 'dsh-nudge-quick-add')), true)
  booted.runtime.cancelNudgeDraft()
  findByClass(entry.Component(), 'dsh-nudge-chip-edit')?.props?.onClick?.()
  const dragRow = entry.Component()
  check('input bar: the edit chip turns the panel into handles', (findAllByClass(dragRow, 'dsh-nudge-chip-drag') ?? []).length, total)
  check(
    'input bar: every panel handle keeps the pill box',
    (findAllByClass(dragRow, 'dsh-nudge-chip-drag') ?? []).every((item) => item.props.className.includes('dsh-nudge-chip-pill')),
    true,
  )
  check('input bar: an open editor holds the panel open', Boolean(findByClass(dragRow, 'dsh-nudge-bar-all-open')), true)
  booted.runtime.setNudgeEditing(false)
  // The two surfaces share the edit state, so the form has to stay on the side
  // that opened it: a window editor never shows up in the panel and the
  // panel's add form never shows up in the window.
  const firstId = booted.runtime.getSnapshot().presets[0].id
  check(
    'input bar: a window editor stays out of the panel',
    booted.runtime.startNudgeEdit(firstId) === true && !findByClass(entry.Component(), 'dsh-nudge-quick-edit'),
    true,
  )
  booted.runtime.cancelNudgeEdit()
  booted.runtime.startNudgeDraft('bar')
  const View = booted.registrations.find((item) => item.entry.name === 'shell.overlay').Component
  check('window: the panel form stays out of the window', !findByClass(View(), 'dsh-nudge-quick-add'), true)
  booted.runtime.cancelNudgeDraft()
}

{
  const booted = await boot({})
  const settings = booted.registrations.find((item) => item.entry.name === 'settings.section').Component
  const id = booted.runtime.getSnapshot().presets[0].id
  booted.runtime.togglePresetOpen(id)
  const tree = expandTree(settings())
  const row = findByProp(tree, 'data-preset-id', id)
  const place = (findAllByClass(row, 'dsh-nudge-preset-place') ?? []).find(
    (item) => item.props?.['data-place'] === 'input',
  )
  check('settings: the row offers an input-place switch', Boolean(place), true)
  place?.props?.onClick?.()
  check('settings: the switch pins the preset', booted.runtime.getSnapshot().presets[0].pinned, true)
  const sheet = String(findAllByTag(tree, 'style')?.[0]?.children?.[0] ?? '')
  check('settings: narrow rows keep the places as glyphs', sheet.includes('@container (max-width:520px)'), true)
}


{
  // One press, two depths: a click writes the prompt in, a hold writes and
  // sends. The keyboard mirrors it with Enter and Ctrl+Enter.
  const booted = await boot({})
  booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '会话 A', retainedBy: { mainView: 1 } } } })
  await tick()
  const preset = booted.runtime.getSnapshot().presets[0]
  booted.runtime.setPresetPinned(preset.id, true)
  let draft = '已有内容'
  booted.runtime.attachComposer({
    readDraft: () => draft,
    setDraft: (value) => {
      draft = value
    },
  })
  const entry = booted.registrations.find((item) => item.entry.name === 'conversation.input.left')
  const tree = entry.Component()
  const chip = findByClass(tree, 'dsh-nudge-bar-item')
  check('bar: a pinned prompt is one pill', Boolean(chip), true)
  check('bar: the pill carries no halves', (findAllByClass(tree, 'dsh-nudge-bar-side') ?? []).length, 0)
  chip?.props?.onClick?.()
  check('bar: a click writes the prompt in', draft, '已有内容\n' + preset.text)
  check('bar: writing makes the preset current', booted.runtime.getSnapshot().presetId, preset.id)
  chip?.props?.onKeyDown?.({ key: 'Enter', ctrlKey: true, preventDefault() {} })
  check(
    'bar: ctrl+enter sends the draft with the prompt',
    booted.calls.prompt[0]?.request?.content?.[0]?.text,
    '已有内容\n' + preset.text,
  )
  check('bar: the draft is cleared after sending', draft, '')
  await sleep(320)
  const stats = JSON.parse(booted.localStorage.getItem('dsh-nudge:stats') ?? '{}')
  const today = Object.keys(stats.days ?? {}).sort().at(-1)
  check('bar: the click counts one insert', stats.days?.[today]?.insert, 1)
  check('bar: the send counts one send', stats.days?.[today]?.send, 1)
}

{
  // A draft that already holds a picture: the arrow sends one message with the
  // text and the image, then clears both so a second send cannot repeat it.
  const booted = await boot({})
  booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '会话 A', retainedBy: { mainView: 1 } } } })
  await tick()
  const preset = booted.runtime.getSnapshot().presets[0]
  booted.runtime.setPresetPinned(preset.id, true)
  let draft = '看图'
  let attachments = ['img-1']
  const removed = []
  booted.runtime.attachComposer({
    readDraft: () => draft,
    setDraft: (value) => {
      draft = value
    },
    readAttachments: () => attachments,
    removeAttachment: (id) => {
      removed.push(id)
      attachments = attachments.filter((item) => item !== id)
    },
  })
  const entry = booted.registrations.find((item) => item.entry.name === 'conversation.input.left')
  const tree = entry.Component()
  findByClass(tree, 'dsh-nudge-bar-item')?.props?.onKeyDown?.({ key: 'Enter', ctrlKey: true, preventDefault() {} })
  await sleep(20)
  const content = booted.calls.prompt[0]?.request?.content ?? []
  check('bar: the picture rides with the text', content.map((part) => part.type).join(','), 'text,image')
  check('bar: the text is still whole', content[0]?.text, `看图\n${preset.text}`)
  check('bar: the picture is the draft attachment', content[1]?.data, 'data:img-1')
  check('bar: the draft is cleared after sending', draft, '')
  check('bar: the sent picture leaves the draft', removed.join(','), 'img-1')
}

{
  // The shell cannot encode the picture yet: the text still goes, the picture
  // stays in the draft, and nothing is reported as an error.
  const booted = await boot({ attachmentsFail: true })
  booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '会话 A', retainedBy: { mainView: 1 } } } })
  await tick()
  const preset = booted.runtime.getSnapshot().presets[0]
  booted.runtime.setPresetPinned(preset.id, true)
  let draft = '只有文字'
  const attachments = ['img-9']
  const removed = []
  booted.runtime.attachComposer({
    readDraft: () => draft,
    setDraft: (value) => {
      draft = value
    },
    readAttachments: () => attachments,
    removeAttachment: (id) => removed.push(id),
  })
  const entry = booted.registrations.find((item) => item.entry.name === 'conversation.input.left')
  const tree = entry.Component()
  findByClass(tree, 'dsh-nudge-bar-item')?.props?.onKeyDown?.({ key: 'Enter', ctrlKey: true, preventDefault() {} })
  await sleep(20)
  const content = booted.calls.prompt[0]?.request?.content ?? []
  check('bar: an unready picture sends the text alone', content.map((part) => part.type).join(','), 'text')
  check('bar: the unready picture is not removed', removed.length, 0)
  check('bar: the unready picture stays in the draft', attachments.join(','), 'img-9')
}

{
  const booted = await boot({})
  check('turbo defaults off', booted.runtime.getSnapshot().turbo, false)
  const View = booted.registrations.find((item) => item.entry.name === 'shell.overlay').Component
  check('primary button visible by default', Boolean(findByClass(View(), 'dsh-nudge-ask')), true)

  check('turbo can be enabled', booted.runtime.setTurbo(true), true)
  check('turbo flag stored', booted.localStorage.getItem('dsh-nudge:turbo'), '1')
  check('turbo state published', booted.runtime.getSnapshot().turbo, true)
  const tree = View()
  check('turbo hides the primary button', findByClass(tree, 'dsh-nudge-ask'), null)
  check('turbo shows no double-click hint line', findByClass(tree, 'dsh-nudge-turbo-hint'), null)
  check(
    'turbo leaves the chip halves gone',
    (findAllByClass(tree, 'dsh-nudge-chip-side') ?? []).length,
    0,
  )
  check(
    'turbo keeps every chip pressable',
    (findAllByClass(tree, 'dsh-nudge-chip-pill') ?? []).every(
      (item) => typeof item.props?.onClick === 'function',
    ),
    true,
  )

  const settings = booted.registrations.find((item) => item.entry.name === 'settings.section')
  const turboRow = findByProp(settings.Component(), 'data-setting', 'turbo')
  const toggle = findAllByTag(turboRow, 'input')[0]
  check('settings renders the turbo switch', Boolean(toggle), true)
  check('settings switch reflects turbo', toggle?.props?.checked, true)
  toggle.props.onChange({ target: { checked: false } })
  check('settings switch turns turbo off', booted.runtime.getSnapshot().turbo, false)
  check('turbo flag cleared', booted.localStorage.getItem('dsh-nudge:turbo'), null)
}

{
  // A window chip is one pill: a click writes the prompt into the draft, a
  // hold writes it and sends, and the keyboard does the same with Enter and
  // Ctrl+Enter. Both make the preset current.
  const booted = await boot({})
  booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '会话 A', retainedBy: { mainView: 1 } } } })
  await tick()
  const preset = booted.runtime.getSnapshot().presets.find((item) => item.id === 'fast')
  let draft = ''
  booted.runtime.attachComposer({
    readDraft: () => draft,
    setDraft: (value) => {
      draft = value
    },
  })
  const View = booted.registrations.find((item) => item.entry.name === 'shell.overlay').Component
  const pill = findAllByClass(View(), 'dsh-nudge-chip-pill').find((item) => item.props['data-preset-id'] === 'fast')
  check('window: a resting chip is one pill', Boolean(pill), true)
  check('window: the pill carries no halves', (findAllByClass(pill, 'dsh-nudge-chip-side') ?? []).length, 0)
  pill?.props?.onClick?.()
  check('window: a click writes', draft, preset.text)
  check('window: writing makes the preset current', booted.runtime.getSnapshot().presetId, 'fast')
  pill?.props?.onKeyDown?.({ key: 'Enter', ctrlKey: true, preventDefault() {} })
  await tick()
  check(
    'window: ctrl+enter sends with the prompt',
    booted.calls.prompt[0]?.request?.content?.[0]?.text,
    preset.text,
  )
  check('window: sending clears the draft', draft, '')
}

// --- a held press: one send, and no write on the release ----------------

{
  const booted = await boot({})
  booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '会话 A', retainedBy: { mainView: 1 } } } })
  await tick()
  const preset = booted.runtime.getSnapshot().presets[0]
  booted.runtime.setPresetPinned(preset.id, true)
  let draft = '已有内容'
  booted.runtime.attachComposer({
    readDraft: () => draft,
    setDraft: (value) => {
      draft = value
    },
  })
  const entry = booted.registrations.find((item) => item.entry.name === 'conversation.input.left')

  // A press and release inside the hold window is a plain write.
  const quickNode = { dataset: {} }
  const quickChip = findByClass(entry.Component(), 'dsh-nudge-bar-item')
  quickChip?.props?.onPointerDown?.({ currentTarget: quickNode })
  check('hold: the press starts the charge', quickNode.dataset.charging, '1')
  quickChip?.props?.onPointerUp?.()
  check('hold: a release before the end stops the charge', quickNode.dataset.charging, undefined)
  quickChip?.props?.onClick?.({ currentTarget: quickNode })
  check('hold: a short press writes once', draft, '已有内容\n' + preset.text)
  check('hold: a short press sends nothing', booted.calls.prompt.length, 0)

  // Holding past the window sends while the pointer is still down, and the
  // click the release fires must not write a second copy.
  draft = '已有内容'
  const heldNode = { dataset: {} }
  const heldChip = findByClass(entry.Component(), 'dsh-nudge-bar-item')
  heldChip?.props?.onPointerDown?.({ currentTarget: heldNode })
  check('hold: a held press keeps charging', heldNode.dataset.charging, '1')
  await sleep(520)
  check(
    'hold: a held press sends the draft with the prompt',
    booted.calls.prompt[0]?.request?.content?.[0]?.text,
    '已有内容\n' + preset.text,
  )
  check('hold: the charge ends with the send', heldNode.dataset.charging, undefined)
  heldChip?.props?.onClick?.({ currentTarget: heldNode })
  check('hold: the release does not write again', draft, '')
}


// --- every launch paints the pill, pinned to one side -------------------

{
  const booted = await boot({ expanded: false })
  const state = booted.runtime.getSnapshot()
  check('launch: the window starts collapsed', state.collapsed, true)
  check('launch: the pill sits on a side', state.pos.x, 1440 - 36 - 16)
  check('launch: the pill sits above the composer', state.pos.y, 56)
  const pill = findByClass(
    booted.registrations.find((item) => item.entry.name === 'shell.overlay').Component(),
    'dsh-nudge-pill',
  )
  check('launch: the first paint is the pill', Boolean(pill), true)
}

{
  // The collapsed window is a round button carrying the window's own mark: no
  // label, no capsule.
  const booted = await boot({ expanded: false })
  const overlay = booted.registrations.find((item) => item.entry.name === 'shell.overlay')
  const tree = overlay.Component()
  const pill = findByClass(tree, 'dsh-nudge-pill')
  check('pill: it is the expand control', pill?.props?.title, '展开 dsh-nudge 窗口')
  check('pill: it carries the window mark', Boolean(findByClass(pill, 'dsh-nudge-mark')), true)
  const texts = []
  const collect = (node) => {
    if (typeof node === 'string') texts.push(node)
    else if (node && typeof node === 'object') (node.children ?? []).forEach(collect)
  }
  collect(pill)
  check('pill: no text label is left in it', texts.length, 0)
  const stylesheet = String(findAllByTag(tree, 'style')?.[0]?.children?.[0] ?? '')
  const rule = (stylesheet.match(/\.dsh-nudge-pill\{[^}]*\}/) ?? [''])[0]
  check('pill: it is a square box', rule.includes('width:36px;height:36px'), true)
  check('pill: it rounds into a circle', rule.includes('border-radius:50%'), true)
  check(
    'pill: the border setting still lands on it',
    rule.includes('border:var(--dn-frame) solid var(--dn-accent-edge)'),
    true,
  )
}

{
  // A restart lands on a new loopback port: the durable record is the only
  // thing the launch has, and it must still come back as a pinned pill.
  const host = hostStub({
    store: { version: 1, ui: { collapsed: false, pos: { x: 900, y: 240 } } },
  })
  const booted = await boot({ storage: storageStub(), fetch: host.fetch, expanded: false })
  await waitFor(
    () => {
      const pos = booted.runtime.getSnapshot().pos
      return pos.x === 1440 - 36 - 16 && pos.y === 240
    },
    { timeout: 3000 },
  )
  const state = booted.runtime.getSnapshot()
  check('launch: a restored window comes back collapsed', state.collapsed, true)
  check('launch: a restored window comes back on its side', state.pos.x, 1440 - 36 - 16)
  check('launch: the vertical spot survives', state.pos.y, 240)
}

{
  // A window left near the left edge comes back on the left edge.
  const host = hostStub({ store: { version: 1, ui: { pos: { x: 40, y: 300 } } } })
  const booted = await boot({ storage: storageStub(), fetch: host.fetch, expanded: false })
  await waitFor(() => booted.runtime.getSnapshot().pos.x === 16, { timeout: 3000 })
  check('launch: the nearer side is kept', booted.runtime.getSnapshot().pos.x, 16)
  check('launch: the spot is kept on that side', booted.runtime.getSnapshot().pos.y, 300)
}

// --- 7.4.3 narrow screens start collapsed too ---------------------------

{
  const booted = await boot({ innerWidth: 480, innerHeight: 720, expanded: false })
  check('narrow screen defaults collapsed', booted.runtime.getSnapshot().collapsed, true)
}

// --- 5.x zero configuration works without any stored values -------------

{
  const booted = await boot({})
  check('works with zero configuration', booted.runtime.getSnapshot().phase, 'idle')
  check('effective delivery defaults to steer', booted.runtime.effectiveDelivery(), 'steer')
  check('default preset', booted.runtime.getSnapshot().presetId, 'brief')
}

// --- stop button throttle after a failure ------------------------------

{
  const booted = await boot({
    language: 'en-US',
  })
  booted.sessionsList.set({ ids: ['A'], byId: { A: { title: 'Session A', retainedBy: { mainView: 1 } } } })
  await tick()
  booted.runtime.ask()
  await tick()
  check('english language picked up', booted.runtime.getSnapshot().lang, 'en')
  check('waiting again after retry', booted.runtime.getSnapshot().phase, 'waiting')
}

// --- durable event route: exact probe correlation and answer detection ---

/** One durable client event-window entry. */
const durable = (type, seq, data) => ({ type: 'event', event: { type, seq, time: Date.now(), data } })

{
  const source = observable({ entries: [] })
  const booted = await boot({ bindings: { A: source } })
  booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '会话 A', retainedBy: { mainView: 1 } } } })
  await tick()
  booted.runtime.ask()
  await tick()
  const request = booted.calls.prompt[0].request
  const probeText = request.content[0].text
  const step = { turn: 2, step: 1 }
  check('events: still waiting before admission', booted.runtime.getSnapshot().phase, 'waiting')

  source.set({
    entries: [durable('assistant/message', 5, { ...step, message: { content: [{ type: 'text', text: '更早一步' }] } })],
  })
  check('events: pre-probe assistant ignored', booted.runtime.getSnapshot().phase, 'waiting')

  source.set({
    entries: [
      durable('assistant/message', 5, { ...step, message: { content: [{ type: 'text', text: '更早一步' }] } }),
      durable('user/message', 6, { content: [{ type: 'text', text: probeText }], source: { kind: 'user', rpcId: request.requestId } }),
      durable('step/start', 7, step),
    ],
  })
  check('events: probe admitted, still waiting', booted.runtime.getSnapshot().phase, 'waiting')

  source.set({
    entries: [
      durable('assistant/message', 5, { ...step, message: { content: [{ type: 'text', text: '更早一步' }] } }),
      durable('user/message', 6, { content: [{ type: 'text', text: probeText }], source: { kind: 'user', rpcId: request.requestId } }),
      durable('step/start', 7, step),
      durable('assistant/message', 8, { ...step, message: { content: [{ type: 'text', text: 'Goal: …' }] } }),
    ],
  })
  check('events: answer detected at its durable message', booted.runtime.getSnapshot().phase, 'done')
  check('events: result remembers its session', booted.runtime.getSnapshot().lastSessionId, 'A')
}

// --- steer: the in-flight step's message is not the answer ----------------

{
  const source = observable({
    entries: [durable('assistant/message', 5, { turn: 1, step: 1, message: { content: [{ type: 'text', text: '进行中' }] } })],
  })
  const booted = await boot({ bindings: { A: source } })
  booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '会话 A', retainedBy: { mainView: 1 } } } })
  await tick()
  booted.runtime.ask()
  await tick()
  const request = booted.calls.prompt[0].request
  const probeText = request.content[0].text
  source.set({
    entries: [
      durable('assistant/message', 5, { turn: 1, step: 1, message: { content: [{ type: 'text', text: '进行中' }] } }),
      durable('user/message', 6, { content: [{ type: 'text', text: probeText }], source: { kind: 'user', rpcId: request.requestId } }),
      durable('assistant/message', 7, { turn: 1, step: 1, message: { content: [{ type: 'text', text: '当前步的旧回复' }] } }),
    ],
  })
  check('events: in-flight step message ignored', booted.runtime.getSnapshot().phase, 'waiting')
  source.set({
    entries: [
      durable('assistant/message', 5, { turn: 1, step: 1, message: { content: [{ type: 'text', text: '进行中' }] } }),
      durable('user/message', 6, { content: [{ type: 'text', text: probeText }], source: { kind: 'user', rpcId: request.requestId } }),
      durable('assistant/message', 7, { turn: 1, step: 1, message: { content: [{ type: 'text', text: '当前步的旧回复' }] } }),
      durable('step/start', 8, { turn: 1, step: 2 }),
      durable('assistant/message', 9, { turn: 1, step: 2, message: { content: [{ type: 'text', text: 'Goal: …' }] } }),
    ],
  })
  check('events: steering answer detected after the next step opens', booted.runtime.getSnapshot().phase, 'done')
}

// --- blocked / archived delivery is an error, not 已返回 -------------------

{
  const source = observable({ entries: [] })
  const booted = await boot({ bindings: { A: source } })
  booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '会话 A', retainedBy: { mainView: 1 } } } })
  await tick()
  booted.runtime.ask()
  await tick()
  const request = booted.calls.prompt[0].request
  source.set({
    entries: [
      durable('user/message', 6, { content: [{ type: 'text', text: request.content[0].text }], source: { kind: 'user', rpcId: request.requestId } }),
      durable('turn/end', 7, { turn: 1, reason: { kind: 'blocked' } }),
    ],
  })
  const state = booted.runtime.getSnapshot()
  check('events: blocked turn is an error', state.phase, 'error')
  includes('events: blocked turn reason', state.error, '归档')
}

// --- 1.2 session switch resets the window status --------------------------

{
  const source = observable({ entries: [] })
  const booted = await boot({ bindings: { A: source } })
  booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '会话 A', retainedBy: { mainView: 1 } } } })
  await tick()
  booted.runtime.ask()
  await tick()
  source.set({
    entries: [
      durable('user/message', 6, { content: [{ type: 'text', text: booted.calls.prompt[0].request.content[0].text }] }),
      durable('step/start', 7, { turn: 1, step: 1 }),
      durable('assistant/message', 8, { turn: 1, step: 1, message: { content: [{ type: 'text', text: 'Goal: …' }] } }),
    ],
  })
  check('switch: answered in A first', booted.runtime.getSnapshot().phase, 'done')
  booted.sessionsList.set({ ids: ['B'], byId: { B: { title: '会话 B', retainedBy: { mainView: 1 } } } })
  await tick()
  const state = booted.runtime.getSnapshot()
  check('switch: status reset for the new conversation', state.phase, 'idle')
  check('switch: new target', state.target?.sessionId, 'B')
  check('switch: previous result stays bound to A', state.lastSessionId, 'A')
}

// --- annotation: second note, copy shortcut, auto-expand ------------------

{
  const booted = await boot({})
  booted.runtime.setQuick(true)
  booted.sandbox.getSelection = selectionStub('第一段', { nodeType: 1, closest: () => null })
  check('annotation: first note captured', booted.runtime.captureSelection(), true)
  booted.runtime.addAnnotation()
  check('annotation: adding a note leaves the tray folded', booted.runtime.getSnapshot().annotationExpanded, false)
  booted.sandbox.getSelection = selectionStub('第二段', { nodeType: 1, closest: () => null })
  check('annotation: a second capture is accepted', booted.runtime.captureSelection(), true)
  booted.runtime.addAnnotation()
  check('annotation: two notes collected', booted.runtime.getSnapshot().annotations.length, 2)

  // The card folded itself away: a settled selection has to bring it back even
  // when the pointer path never fires again (drag ending outside, re-render).
  booted.runtime.setAnnotationExpanded(false)
  booted.sandbox.getSelection = selectionStub('第三段', { nodeType: 1, closest: () => null })
  check('annotation: selectionchange listener wired', booted.dispatch('selectionchange', {}), true)
  await waitFor(() => booted.runtime.getSnapshot().annotationDraft?.quote === '第三段', { timeout: 3000 })
  check('annotation: settled selection reopens the card', booted.runtime.getSnapshot().annotationDraft?.quote, '第三段')
}

{
  // The card waits for the release: `selectionchange` keeps firing while the
  // button is still down, and opening mid-drag would steal the caret and the
  // focus in the middle of the gesture.
  const booted = await boot({})
  booted.runtime.setQuick(true)
  booted.sandbox.getSelection = selectionStub('拖出来的原文', { nodeType: 1, closest: () => null })
  check('drag: pointerdown listener wired', booted.dispatch('pointerdown', {}), true)
  booted.dispatch('selectionchange', {})
  await sleep(320)
  check('drag: no card while the button is down', booted.runtime.getSnapshot().annotationDraft, null)
  check('drag: pointerup listener wired', booted.dispatch('pointerup', {}), true)
  booted.dispatch('selectionchange', {})
  await waitFor(() => booted.runtime.getSnapshot().annotationDraft?.quote === '拖出来的原文', { timeout: 3000 })
  check('drag: settled selection opens after the release', booted.runtime.getSnapshot().annotationDraft?.quote, '拖出来的原文')
}

// --- copy: Ctrl+C keeps working while the card holds the focus -----------

{
  const booted = await boot({})
  const copied = []
  let prevented = 0
  booted.sandbox.navigator.clipboard = { writeText: (value) => (copied.push(value), Promise.resolve()) }
  booted.runtime.setQuick(true)
  booted.sandbox.getSelection = selectionStub('要复制的原文', { nodeType: 1, closest: () => null })
  booted.runtime.captureSelection()
  check('copy: card holds the passage', booted.runtime.getSnapshot().annotationDraft?.quote, '要复制的原文')
  check(
    'copy: keydown listener wired',
    booted.dispatch('keydown', {
      key: 'c',
      ctrlKey: true,
      altKey: false,
      shiftKey: false,
      metaKey: false,
      preventDefault: () => (prevented += 1),
    }),
    true,
  )
  await tick()
  check('copy: ctrl+c writes the passage', copied[0], '要复制的原文')
  check('copy: ctrl+c stands in for the browser copy', prevented, 1)

  // While the caret sits in our own note field with a real selection, the
  // browser's own copy must win — that is the text the user highlighted.
  booted.sandbox.document = {
    querySelector: () => null,
    activeElement: {
      selectionStart: 0,
      selectionEnd: 3,
      closest: (selector) => (selector === '.dsh-nudge-card, .dsh-nudge-pill, .dsh-nudge-popup' ? {} : null),
    },
  }
  copied.length = 0
  prevented = 0
  booted.dispatch('keydown', {
    key: 'c',
    ctrlKey: true,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    preventDefault: () => (prevented += 1),
  })
  await tick()
  check('copy: a field selection is left to the browser', prevented, 0)
  check('copy: nothing copied over it', copied.length, 0)
}

// --- auto-paste: pending notes flow into the composer on focus -----------

{
  const booted = await boot({})
  check('auto-paste: off by default', booted.runtime.getSnapshot().autoPaste, false)
  check('auto-paste: switch accepted', booted.runtime.setAutoPaste(true), true)
  check('auto-paste: persisted', booted.localStorage.getItem('dsh-nudge:autopaste'), '1')
  booted.runtime.setQuick(true)
  booted.sandbox.getSelection = selectionStub('待粘贴的批注', { nodeType: 1, closest: () => null })
  booted.runtime.captureSelection()
  booted.runtime.addAnnotation()
  const writes = []
  booted.sandbox.document = composerFocus()
  booted.runtime.attachComposer({ readDraft: () => '', setDraft: (value) => writes.push(value) })
  await tick()
  check('auto-paste: focused composer receives the note', writes[0], '> 待粘贴的批注')
  check('auto-paste: the pasted note stays in the tray', booted.runtime.getSnapshot().annotations.length, 1)
  check('auto-paste: the pasted note is marked written', booted.runtime.getSnapshot().annotations[0].written, true)
  check('auto-paste: switch back off', booted.runtime.setAutoPaste(false), true)
  check('auto-paste: off clears the stored flag', booted.localStorage.getItem('dsh-nudge:autopaste'), null)
}


{
  // The tray says which notes already sit in the draft, and the hint names the
  // other handle: the highlight itself opens the note.
  const booted = await boot({})
  booted.runtime.setQuick(true)
  booted.sandbox.getSelection = selectionStub('标一句', { nodeType: 1, closest: () => null })
  booted.runtime.captureSelection()
  booted.runtime.addAnnotation('同意')
  booted.runtime.attachComposer({ readDraft: () => '', setDraft: () => {} })
  check('tray: write accepted before the tag shows', booted.runtime.writeAnnotations(), true)
  booted.runtime.setAnnotationExpanded(true)
  const View = booted.registrations.find((item) => item.entry.name === 'shell.overlay').Component
  const tree = View()
  check('tray: a written note carries its tag', Boolean(findByClass(tree, 'dsh-nudge-annotation-written')), true)
  check(
    'tray: the hint names the click handle',
    findByClass(tree, 'dsh-nudge-annotation-hint')?.children?.[0],
    '点对话里的高亮，可以改批注或取消高亮。',
  )
  const actions = findByClass(tree, 'dsh-nudge-annotation-actions')
  check('tray: the action row keeps its place', Boolean(actions), true)
  check(
    'tray: a written note is no longer offered for writing',
    (actions?.children ?? []).slice(0, 2).every((button) => button?.props?.disabled === true),
    true,
  )
}
// --- composer typing must stay untouched by the annotation path --------

{
  // A write goes in at the caret when the shell offers the insertion face:
  // the draft keeps its paragraphs and `setDraft` is never reached.
  const booted = await boot({})
  booted.runtime.setQuick(true)
  booted.sandbox.getSelection = selectionStub('写进光标处', { nodeType: 1, closest: () => null })
  booted.runtime.captureSelection()
  booted.runtime.addAnnotation('同意')
  const calls = { inserted: [], written: [] }
  booted.runtime.attachComposer({
    readDraft: () => '已有草稿',
    setDraft: (value) => calls.written.push(value),
    captureInsertion: () => ({ start: 4, end: 4, draftRev: 7 }),
    insertText: (text, span) => {
    calls.inserted.push({ text, span })
    return true
    },
  })
  check('write: accepted at the caret', booted.runtime.writeAnnotations(), true)
  check('write: one splice', calls.inserted.length, 1)
  check('write: the splice starts two blank lines down', calls.inserted[0]?.text.startsWith('\n\n\n> 写进光标处'), true)
  check('write: the span is the caret the shell reported', calls.inserted[0]?.span?.draftRev, 7)
  check('write: the draft is not rebuilt', calls.written.length, 0)
}

{
  // A shell that offers the composer's quote face shows the passage as the
  // same quote preview the official「引用文本」button uses, and keeps the
  // answer as text right below it. The draft is never rebuilt.
  const booted = await boot({})
  booted.runtime.setQuick(true)
  booted.sandbox.getSelection = selectionStub('被引用的原文', { nodeType: 1, closest: () => null })
  booted.runtime.captureSelection()
  booted.runtime.addAnnotation('同意')
  const calls = { quotes: [], inserted: [], written: [] }
  let rev = 0
  booted.runtime.attachComposer({
    readDraft: () => '',
    readPhase: () => 'plain',
    setDraft: (value) => calls.written.push(value),
    captureInsertion: () => ({ start: 0, end: 0, draftRev: (rev += 1) }),
    insertText: (text, span) => {
      calls.inserted.push({ text, span })
      return true
    },
    insertQuote: (text, summary) => {
      calls.quotes.push({ text, summary })
      return true
    },
  })
  check('quote: the write uses the quote face', booted.runtime.writeAnnotations(), true)
  check('quote: the passage went in as a quote', calls.quotes.map((call) => call.text).join('|'), '被引用的原文')
  check('quote: no summary is invented for the passage', calls.quotes[0]?.summary, undefined)
  check('quote: the answer follows as text', calls.inserted.map((call) => call.text).join('|'), '\n我的回答：同意')
  check('quote: the draft is not rebuilt', calls.written.length, 0)
}

{
  // One batch keeps its quote nodes in order: after each answer two blank
  // lines separate one note from the next, the same gap the text path uses.
  const booted = await boot({})
  booted.runtime.setQuick(true)
  const item = flowItemStub('turn-quote-batch', '甲乙')
  booted.sandbox.getSelection = selectionStub('甲', item)
  booted.runtime.captureSelection()
  booted.runtime.addAnnotation('同意')
  booted.sandbox.getSelection = selectionStub('乙', item)
  booted.runtime.captureSelection()
  booted.runtime.addAnnotation('保留')
  const calls = { quotes: [], inserted: [] }
  let rev = 0
  booted.runtime.attachComposer({
    readDraft: () => '',
    readPhase: () => 'plain',
    setDraft: () => {
      throw new Error('unexpected rebuild')
    },
    captureInsertion: () => ({ start: 0, end: 0, draftRev: (rev += 1) }),
    insertText: (text) => {
      calls.inserted.push(text)
      return true
    },
    insertQuote: (text) => {
      calls.quotes.push(text)
      return true
    },
  })
  check('quote: a batch writes every passage', booted.runtime.writeAnnotations(), true)
  check('quote: passages stay in order', calls.quotes.join('|'), '甲|乙')
  check(
    'quote: answers and the gap stay in order',
    calls.inserted.join('|'),
    '\n我的回答：同意|\n\n\n|\n我的回答：保留',
  )
}

{
  // A refused quote (a shell that will not take one right now) falls back to
  // the plain text block, so the note is never lost.
  const booted = await boot({})
  booted.runtime.setQuick(true)
  booted.sandbox.getSelection = selectionStub('退路原文', { nodeType: 1, closest: () => null })
  booted.runtime.captureSelection()
  booted.runtime.addAnnotation('同意')
  const calls = { inserted: [] }
  booted.runtime.attachComposer({
    readDraft: () => '',
    readPhase: () => 'plain',
    setDraft: () => {},
    captureInsertion: () => ({ start: 0, end: 0, draftRev: 1 }),
    insertText: (text) => {
      calls.inserted.push(text)
      return true
    },
    insertQuote: () => false,
  })
  check('quote: a refused quote still writes', booted.runtime.writeAnnotations(), true)
  check('quote: the fallback is the text block', calls.inserted.join('|'), '> 退路原文\n我的回答：同意')
}

{
  // A refused splice (the draft moved) falls back to the rebuild, so a note
  // is never lost to a stale caret.
  const booted = await boot({})
  booted.runtime.setQuick(true)
  booted.sandbox.getSelection = selectionStub('兜底写入', { nodeType: 1, closest: () => null })
  booted.runtime.captureSelection()
  booted.runtime.addAnnotation('同意')
  const written = []
  booted.runtime.attachComposer({
    readDraft: () => '原草稿',
    setDraft: (value) => written.push(value),
    captureInsertion: () => ({ start: 3, end: 3, draftRev: 2 }),
    insertText: () => false,
  })
  check('write: a refused splice still writes', booted.runtime.writeAnnotations(), true)
  check('write: the rebuild kept the draft', written[0], '原草稿\n\n\n> 兜底写入\n我的回答：同意')
}

{
  // A draft that already ends with a blank line is not padded with another.
  const booted = await boot({})
  booted.runtime.setQuick(true)
  booted.sandbox.getSelection = selectionStub('已有空行', { nodeType: 1, closest: () => null })
  booted.runtime.captureSelection()
  booted.runtime.addAnnotation('同意')
  const written = []
  booted.runtime.attachComposer({ readDraft: () => '原草稿\n\n', setDraft: (value) => written.push(value) })
  check('write: a padded draft still writes', booted.runtime.writeAnnotations(), true)
  check('write: the gap stays two lines', written[0], '原草稿\n\n\n> 已有空行\n我的回答：同意')
}

{
  // One batch keeps its notes apart: each note is its quote with the answer on
  // the line below it, and two blank lines between one note and the next.
  const booted = await boot({})
  booted.runtime.setQuick(true)
  const item = flowItemStub('turn-13', '第一段原文')
  booted.sandbox.getSelection = selectionStub('第一段', item)
  booted.runtime.captureSelection()
  booted.runtime.setAnnotationNote('一条意见')
  check('write: first note added', booted.runtime.addAnnotation(), true)
  booted.sandbox.getSelection = selectionStub('第二段', item)
  booted.runtime.captureSelection()
  booted.runtime.setAnnotationNote('另一条意见')
  check('write: second note added', booted.runtime.addAnnotation(), true)
  const written = []
  booted.runtime.attachComposer({ readDraft: () => '', setDraft: (value) => written.push(value) })
  check('write: a batch writes once', booted.runtime.writeAnnotations(), true)
  check(
    'write: notes are two blank lines apart, answers under their quotes',
    written[0],
    '> 第一段\n我的回答：一条意见\n\n\n> 第二段\n我的回答：另一条意见',
  )
}

{
  // Shift+Enter is a newline, not a selection: a keyup inside a field must
  // not read the caret as a passage and pull the card over the composer.
  const booted = await boot({})
  booted.runtime.setQuick(true)
  const item = flowItemStub('turn-20', '这一段在对话里，不该被键盘捕获')
  booted.sandbox.getSelection = selectionStub('一段在对话里', item)
  const editor = { nodeType: 1, closest: (selector) => (selector.includes('contenteditable') ? editor : null) }
  booted.sandbox.document.activeElement = editor
  booted.dispatch('keyup', { key: 'Enter', shiftKey: true, target: editor })
  await sleep(400) // past the 260ms debounce, so a capture would have happened
  check('typing: Shift+Enter in a field does not capture', booted.runtime.getSnapshot().annotationDraft, null)
  booted.sandbox.document.activeElement = null
  booted.dispatch('keyup', { key: 'ArrowLeft', shiftKey: true, target: item })
  await waitFor(() => booted.runtime.getSnapshot().annotationDraft?.quote === '一段在对话里', { timeout: 3000 })
  check('typing: a shifted keyup in the transcript still captures', booted.runtime.getSnapshot().annotationDraft?.quote, '一段在对话里')
}
// --- preset order: the arrows move a row and the order survives ----------

{
  const booted = await boot({})
  const ids = () => booted.runtime.getSnapshot().presets.map((preset) => preset.id)
  check('presets: builtin order', JSON.stringify(ids()), '["brief","fast","four-line"]')
  check('presets: move down accepted', booted.runtime.movePreset('brief', 1), true)
  check('presets: order after the move', JSON.stringify(ids()), '["fast","brief","four-line"]')
  check(
    'presets: order persisted',
    JSON.stringify(JSON.parse(booted.localStorage.getItem('dsh-nudge:presets')).map((preset) => preset.id)),
    '["fast","brief","four-line"]',
  )
  check('presets: cannot move past the top', booted.runtime.movePreset('fast', -1), false)
  check('presets: cannot move past the bottom', booted.runtime.movePreset('four-line', 1), false)
  check('presets: unknown id refused', booted.runtime.movePreset('nope', 1), false)
}

// --- settings survive an update that wrote an older preset shape ---------

{
  const storage = storageStub()
  storage.setItem('dsh-nudge:presets', JSON.stringify({ presets: ['旧版快捷回复', { name: '旧名', body: '旧版正文' }] }))
  storage.setItem('dsh-nudge:ui', JSON.stringify({ collapsed: true, position: { x: 40, y: 60 } }))
  const booted = await boot({ storage, expanded: false })
  const state = booted.runtime.getSnapshot()
  check('update: a wrapped legacy list is still read', state.presets.length, 2)
  check('update: a bare-string entry keeps its text', state.presets[0].text, '旧版快捷回复')
  check('update: a legacy body field keeps its text', state.presets[1].text, '旧版正文')
  check('update: a legacy name field keeps its label', state.presets[1].label, '旧名')
  check(
    'update: the legacy shape is rewritten as a plain list',
    JSON.stringify(JSON.parse(booted.localStorage.getItem('dsh-nudge:presets')).map((preset) => preset.text)),
    '["旧版快捷回复","旧版正文"]',
  )
  check('update: the window position survives', state.collapsed, true)
}

// --- settings section mirrors every switch on the window -----------------

{
  const booted = await boot({})
  const Settings = booted.registrations.find((item) => item.entry.name === 'settings.section').Component
  const tree = expandTree(Settings())
  check('settings: one row per window switch', (findAllByClass(tree, 'dsh-nudge-toggle') ?? []).length, 3)
  const arrowNodes = (node) =>
    (findAllByClass(node, 'dsh-nudge-btn') ?? []).filter(
      (item) => item.children?.[0] === '↑' || item.children?.[0] === '↓',
    )
  check('settings: reorder buttons are gone', arrowNodes(tree).length, 0)
  const tipRows = findAllByClass(tree, 'dsh-nudge-tip-row') ?? []
  check('settings: one row per idle line', tipRows.length, booted.runtime.getSnapshot().tips.length)
  check(
    'settings: idle rows show the line as text',
    tipRows.every((row) => (findAllByClass(row, 'dsh-nudge-tip-name') ?? []).length === 1),
    true,
  )
  check(
    'settings: idle rows carry no field until asked',
    tipRows.reduce((sum, row) => sum + findAllByTag(row, 'input').length, 0),
    0,
  )
  check(
    'settings: idle rows keep a handle and tools',
    tipRows.every(
      (row) =>
        (findAllByClass(row, 'dsh-nudge-preset-grip') ?? []).length === 1 &&
        (findAllByClass(row, 'dsh-nudge-preset-tools') ?? []).length === 1,
    ),
    true,
  )
  const presetRows = findAllByClass(tree, 'dsh-nudge-preset-row') ?? []
  const rows = presetRows.filter((row) => row.props['data-preset-id'] !== undefined)
  check('settings: one collapsed row per preset', rows.length, 3)
  check('settings: rows start collapsed', rows.every((row) => row.props['data-open'] === 'false'), true)
  check('settings: no body while collapsed', (findAllByClass(tree, 'dsh-nudge-preset-body') ?? []).length, 0)
  check('settings: no editor until asked', (findAllByClass(tree, 'dsh-nudge-preset-editor') ?? []).length, 0)
  check(
    'settings: collapsed rows carry no field',
    rows.reduce((sum, row) => sum + findAllByTag(row, 'input').length + findAllByTag(row, 'textarea').length, 0),
    0,
  )
  check('settings: only the add form keeps fields', (findAllByClass(tree, 'dsh-nudge-preset-add') ?? []).length, 1)
  check(
    'settings: every row offers edit and delete',
    rows.reduce((sum, row) => sum + (findAllByClass(row, 'dsh-nudge-preset-tools') ?? []).length, 0),
    3,
  )
  const toolbar = findAllByClass(tree, 'dsh-nudge-preset-toolbar')[0]
  check('settings: the toolbar carries expand, collapse, import and export', (findAllByClass(toolbar, 'dsh-nudge-btn') ?? []).length, 4)
  check('settings: delivery group rendered', (findAllByClass(tree, 'dsh-nudge-settings-group') ?? []).length, 3)
  check(
    'settings: delivery offers both modes, four borders and six colours',
    (findAllByClass(tree, 'dsh-nudge-chip') ?? []).length,
    12,
  )

  // Opening a row paints its read-only body; editing swaps in two fields.
  const openedId = booted.runtime.getSnapshot().presets[0].id
  booted.runtime.togglePresetOpen(openedId)
  const opened = expandTree(Settings())
  const bodies = findAllByClass(opened, 'dsh-nudge-preset-body') ?? []
  check('settings: an open row paints its body', bodies.length, 1)
  const bodyText = JSON.stringify(bodies[0]?.children ?? [])
  includes('settings: the body is the bare preset text', bodyText, booted.runtime.getSnapshot().presets[0].text.split('\n')[0])
  booted.runtime.startPresetEdit(openedId)
  const editing = expandTree(Settings())
  const editors = findAllByClass(editing, 'dsh-nudge-preset-editor') ?? []
  check('settings: editing paints one editor', editors.length, 1)
  check(
    'settings: the editor is a name field and a text field',
    findAllByTag(editors[0], 'input').length + findAllByTag(editors[0], 'textarea').length,
    2,
  )
  const textBefore = booted.runtime.getSnapshot().presets[0].text
  booted.runtime.cancelPresetEdit()
  check('settings: cancel leaves the editor', booted.runtime.getSnapshot().presetEditingId, null)
  check('settings: cancel leaves the preset text alone', booted.runtime.getSnapshot().presets[0].text, textBefore)
}

// --- idle lines share the preset chrome, one line at a time ---------------

{
  const booted = await boot({})
  const Settings = booted.registrations.find((item) => item.entry.name === 'settings.section').Component
  const before = booted.runtime.getSnapshot().tips[0]
  check('tips: editing needs an index in range', booted.runtime.startTipEdit(-1), false)
  check('tips: cancel without an editor is a no-op', booted.runtime.cancelTipEdit(), false)
  check('tips: the first line opens its editor', booted.runtime.startTipEdit(0), true)
  check('tips: the editor follows the state', booted.runtime.getSnapshot().tipEditingIndex, 0)
  const editing = expandTree(Settings())
  const rows = findAllByClass(editing, 'dsh-nudge-tip-row') ?? []
  const openRow = rows.filter((row) => findAllByTag(row, 'input').length > 0)
  check('tips: only the edited row carries a field', openRow.length, 1)
  const actions = findAllByClass(openRow[0], 'dsh-nudge-preset-actions') ?? []
  check('tips: the editor counts one field', findAllByTag(openRow[0], 'input').length, 1)
  check('tips: the editor offers save and cancel', (findAllByClass(actions[0], 'dsh-nudge-btn') ?? []).length, 2)
  check('tips: saving an edit closes the editor', booted.runtime.updateTip(0, `${before}改`), true)
  check('tips: the edit is closed after saving', booted.runtime.getSnapshot().tipEditingIndex, null)
  check('tips: the edit is persisted', booted.runtime.getSnapshot().tips[0], `${before}改`)
  check('tips: a blank line is still refused', booted.runtime.updateTip(0, '   '), false)
  check('tips: cancel drops the draft edit state', booted.runtime.cancelTipEdit(), false)

  // Drag and drop moves a line to an absolute slot and keeps the editor on it.
  const tips = [...booted.runtime.getSnapshot().tips]
  booted.runtime.startTipEdit(0)
  check('tips: move to a later slot', booted.runtime.moveTipTo(0, 1), true)
  check('tips: the line landed at index 1', booted.runtime.getSnapshot().tips[1], tips[0])
  check('tips: the editor followed the line', booted.runtime.getSnapshot().tipEditingIndex, 1)
  check('tips: a move onto itself changes nothing', booted.runtime.moveTipTo(1, 1), false)
  check('tips: an out-of-range source is refused', booted.runtime.moveTipTo(99, 0), false)
  check(
    'tips: the order is persisted',
    JSON.parse(booted.localStorage.getItem('dsh-nudge:tips'))[1],
    tips[0],
  )
  check('tips: moving back restores the order', booted.runtime.moveTipTo(1, 0), true)
  check('tips: the editor followed it back', booted.runtime.getSnapshot().tipEditingIndex, 0)
  booted.runtime.cancelTipEdit()
  check(
    'tips: removing a line before the editor shifts it up',
    (() => {
      booted.runtime.startTipEdit(2)
      booted.runtime.removeTip(0)
      return booted.runtime.getSnapshot().tipEditingIndex
    })(),
    1,
  )
}

// --- the whole annotation round trip, in the order a user runs it ---------
//   select → add → select again → add → agree / disagree → edit → delete →
//   write / send → Esc → click outside. The painted-passage click needs the
//   real CSS Custom Highlight API, so it stays a live-window check.
{
  const booted = await boot({})
  const writes = []
  booted.runtime.attachComposer({ readDraft: () => '', setDraft: (value) => writes.push(value) })
  booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '会话 A', retainedBy: { mainView: 1 } } } })
  await tick()
  booted.runtime.setQuick(true)
  const plain = { nodeType: 1, closest: () => null }
  const capture = (passage) => {
    booted.sandbox.getSelection = selectionStub(passage, plain)
    return booted.runtime.captureSelection()
  }

  // 1–2. two passages in a row: the second capture must not be swallowed.
  check('chain: passage one captured', capture('引用一'), true)
  check('chain: passage one added', booted.runtime.addAnnotation(), true)
  check('chain: passage two captured', capture('引用二'), true)
  check('chain: passage two added', booted.runtime.addAnnotation(), true)
  check('chain: two annotations in the tray', booted.runtime.getSnapshot().annotations.length, 2)

  // 3. agree / disagree are annotations too.
  capture('引用三')
  check('chain: agree accepted', booted.runtime.quickReply('agree'), true)
  check('chain: agree note recorded', booted.runtime.getSnapshot().annotations[2].note, '同意')
  capture('引用四')
  check('chain: disagree accepted', booted.runtime.quickReply('disagree'), true)
  check('chain: disagree note recorded', booted.runtime.getSnapshot().annotations[3].note, '不同意')

  // 4. edit an existing annotation, then abandon a second edit.
  const first = booted.runtime.getSnapshot().annotations[0].id
  check('chain: edit opens', booted.runtime.startEditAnnotation(first), true)
  check('chain: edit targets the row', booted.runtime.getSnapshot().annotationEditingId, first)
  booted.runtime.setAnnotationNote('改过的批注')
  check('chain: edit saved', booted.runtime.saveEditedAnnotation(), true)
  check('chain: edit text stored', booted.runtime.getSnapshot().annotations[0].note, '改过的批注')
  booted.runtime.startEditAnnotation(first)
  booted.runtime.setAnnotationNote('丢掉这段')
  booted.runtime.cancelAnnotationEdit()
  check('chain: abandoned edit leaves no target', booted.runtime.getSnapshot().annotationEditingId, null)
  check('chain: abandoned edit leaves the text alone', booted.runtime.getSnapshot().annotations[0].note, '改过的批注')

  // 5. delete one.
  const second = booted.runtime.getSnapshot().annotations[1].id
  check('chain: delete accepted', booted.runtime.removeAnnotation(second), true)
  check('chain: deleted from the tray', booted.runtime.getSnapshot().annotations.length, 3)

  // 6. write the rest into the composer.
  check('chain: write accepted', booted.runtime.writeAnnotations(), true)
  check('chain: one draft written', writes.length, 1)
  check('chain: draft keeps the surviving passages', writes[0].includes('引用一') && writes[0].includes('不同意'), true)
  check('chain: draft carries the edited note', writes[0].includes('改过的批注'), true)
  check('chain: the written notes stay in the tray', booted.runtime.getSnapshot().annotations.length, 3)
  check('chain: every surviving note is marked written', booted.runtime.getSnapshot().annotations.every((item) => item.written === true), true)

  // 7. send one, straight away.
  check('chain: send passage captured', capture('引用五'), true)
  booted.runtime.addAnnotation()
  check('chain: send accepted', booted.runtime.sendAnnotations(), true)
  check('chain: one prompt delivered', booted.calls.prompt.length, 1)
  check('chain: prompt carries the passage', booted.calls.prompt[0].request.content[0].text.includes('引用五'), true)
  check('chain: sending takes only the pending note', booted.runtime.getSnapshot().annotations.length, 3)
  check('chain: waiting after send', booted.runtime.getSnapshot().phase, 'waiting')

  // 8. Esc closes the card.
  capture('Esc 前的引用')
  let prevented = 0
  booted.dispatch('keydown', { key: 'Escape', preventDefault: () => (prevented += 1) })
  check('chain: Esc closes the card', booted.runtime.getSnapshot().annotationDraft, null)
  check('chain: Esc is consumed', prevented, 1)

  // 9. a click outside closes it; a click on our own card does not.
  capture('点外前的引用')
  booted.dispatch('pointerdown', { target: { closest: () => null } })
  check('chain: outside click closes the card', booted.runtime.getSnapshot().annotationDraft, null)
  capture('点卡片时的引用')
  booted.dispatch('pointerdown', { target: { closest: (selector) => (selector ? {} : null) } })
  check('chain: click on the card keeps it open', booted.runtime.getSnapshot().annotationDraft?.quote, '点卡片时的引用')
}

// --- annotations: stowing the card must not kill the capture -------------
// The card opens 200ms after the release and focuses its note field. A scroll
// that trails the release (smooth scrolling, auto-scroll) must not swallow that
// pending capture; an open card stows itself but keeps the draft, so a following
// Shift+press can still extend the passage.
{
  const booted = await boot({})
  booted.runtime.setQuick(true)
  booted.sandbox.getSelection = selectionStub('滚动前选中的原文', { nodeType: 1, closest: () => null })
  booted.dispatch('mouseup', { clientX: 120, clientY: 240 })
  check('selection: window scroll listener wired', booted.dispatchWindow('scroll', { target: { closest: () => null } }), true)
  await waitFor(() => booted.runtime.getSnapshot().annotationDraft?.quote === '滚动前选中的原文', { timeout: 3000 })
  // The card is what takes the focus: a trailing scroll must not eat it.
  check('selection: a trailing scroll still opens the card', booted.runtime.getSnapshot().annotationDraft?.quote, '滚动前选中的原文')
}

{
  const booted = await boot({})
  booted.runtime.setQuick(true)
  const plain = { nodeType: 1, closest: () => null }
  let removed = 0
  const capture = (text) => {
    booted.sandbox.getSelection = selectionStub(text, plain, undefined, () => {
      removed += 1
    })
    return booted.runtime.captureSelection()
  }

  check('selection: scroll capture', capture('滚动时保留的原文'), true)
  booted.dispatchWindow('scroll', { target: { closest: () => null } })
  const stowed = booted.runtime.getSnapshot()
  check('selection: scroll stows the card', stowed.annotationCardHidden, true)
  check('selection: scroll keeps the draft', stowed.annotationDraft?.quote, '滚动时保留的原文')
  check('selection: scroll keeps the native selection', removed, 0)

  check('selection: outside capture', capture('点外保留的原文'), true)
  booted.dispatch('pointerdown', { target: { closest: () => null } })
  const closed = booted.runtime.getSnapshot()
  check('selection: outside click closed the card', closed.annotationDraft, null)
  check('selection: outside click re-shows the card next time', closed.annotationCardHidden, false)
  check('selection: outside click keeps the native selection', removed, 0)

  check('selection: commit capture', capture('提交后清掉的原文'), true)
  check('selection: commit accepted', booted.runtime.addAnnotation(), true)
  check('selection: committing a note still clears the native selection', removed, 1)
}

// --- annotations: Shift+press extends the passage without a native anchor --
// Focusing the card collapsed the native selection, so the browser's own
// Shift+click has nothing to grow from. The draft's saved range is the anchor
// and the press point is turned into a caret range by the plugin itself.
{
  const booted = await boot({})
  booted.runtime.setQuick(true)
  const plain = { nodeType: 1, closest: () => null }
  let removed = 0
  booted.sandbox.getSelection = selectionStub('第一段原文', plain, undefined, () => {
    removed += 1
  })
  check('extend: capture', booted.runtime.captureSelection(), true)
  check('extend: draft stored', booted.runtime.getSnapshot().annotationDraft?.quote, '第一段原文')

  // A Shift+press is part of selecting, not a click away from the card.
  let prevented = 0
  booted.dispatch('pointerdown', {
    shiftKey: true,
    target: plain,
    preventDefault: () => (prevented += 1),
  })
  check('extend: shift+press keeps the draft', booted.runtime.getSnapshot().annotationDraft?.quote, '第一段原文')

  // The browser hands the press point back as a caret; the plugin extends to it.
  let current = '第一段原文'
  const grown = {
    commonAncestorContainer: plain,
    startContainer: plain,
    startOffset: 0,
    endContainer: plain,
    endOffset: 12,
    collapse() {},
    cloneRange: () => ({ ...grown }),
    getBoundingClientRect: () => ({ left: 10, top: 20, right: 200, bottom: 40, width: 190, height: 20 }),
  }
  booted.sandbox.document.caretRangeFromPoint = () => ({ startContainer: plain, startOffset: 12 })
  booted.sandbox.getSelection = () => ({
    rangeCount: 1,
    isCollapsed: false,
    toString: () => current,
    removeAllRanges() {},
    setBaseAndExtent() {
      current = '第一段原文和后面一段'
    },
    getRangeAt: () => grown,
  })

  check(
    'extend: mousedown listener wired',
    booted.dispatch('mousedown', {
      shiftKey: true,
      clientX: 50,
      clientY: 60,
      target: plain,
      preventDefault: () => (prevented += 1),
    }),
    true,
  )
  check('extend: the draft carries the longer quote', booted.runtime.getSnapshot().annotationDraft?.quote, '第一段原文和后面一段')
  check('extend: the card is visible again', booted.runtime.getSnapshot().annotationCardHidden, false)
  check('extend: the press is consumed', prevented, 1)
  check('extend: extending never clears the native selection', removed, 0)
}

// --- annotations: an upward selection extends upward ---------------------
// The native Shift+click grows from the end the gesture started from. For an
// upward drag that end is the LOWER edge, so extending upward must keep the rows
// below instead of replacing the whole selection with the rows above.
{
  const booted = await boot({})
  booted.runtime.setQuick(true)
  const plain = { nodeType: 1, closest: () => null }
  const upper = { nodeType: 3, textContent: '上边一行', parentElement: plain }
  const lower = { nodeType: 3, textContent: '下边一行', parentElement: plain }
  const baseCalls = []
  const range = {
    commonAncestorContainer: plain,
    startContainer: upper,
    startOffset: 0,
    endContainer: lower,
    endOffset: 4,
    collapse() {},
    cloneRange: () => ({ ...range }),
    getBoundingClientRect: () => ({ left: 10, top: 20, right: 200, bottom: 40, width: 190, height: 20 }),
  }
  // Serialized upward drag: the gesture started at the lower edge.
  booted.sandbox.getSelection = () => ({
    rangeCount: 1,
    isCollapsed: false,
    toString: () => '上边一行\n\n下边一行',
    anchorNode: lower,
    anchorOffset: 4,
    focusNode: upper,
    focusOffset: 0,
    removeAllRanges() {},
    setBaseAndExtent(baseNode, baseOffset, focusNode, focusOffset) {
      baseCalls.push({ baseNode, baseOffset, focusNode, focusOffset })
    },
    getRangeAt: () => range,
  })
  check('extend up: capture', booted.runtime.captureSelection(), true)
  check(
    'extend up: the draft keeps the gesture start',
    booted.runtime.getSnapshot().annotationDraft?.anchorPoint?.node,
    lower,
  )

  booted.sandbox.document.caretRangeFromPoint = () => ({ startContainer: upper, startOffset: 0 })
  booted.dispatch('mousedown', { shiftKey: true, clientX: 30, clientY: 30, target: plain, preventDefault() {} })
  check('extend up: one extension happened', baseCalls.length, 1)
  check('extend up: it grows from the lower edge', baseCalls[0]?.baseNode, lower)
  check('extend up: it grows toward the press', baseCalls[0]?.focusNode, upper)
}

// --- annotations: a stowed card still extends -----------------------------
// Scrolling stows the card but keeps the draft, so the Shift+press that follows
// must grow the passage and bring the card back.
// must grow the passage and bring the card back.
{
  const booted = await boot({})
  booted.runtime.setQuick(true)
  const plain = { nodeType: 1, closest: () => null }
  booted.sandbox.getSelection = selectionStub('滚动后的引文', plain)
  booted.runtime.captureSelection()
  booted.dispatchWindow('scroll', { target: { closest: () => null } })
  check('stow: the card is hidden', booted.runtime.getSnapshot().annotationCardHidden, true)

  let current = '滚动后的引文'
  const grown = {
    commonAncestorContainer: plain,
    startContainer: plain,
    startOffset: 0,
    endContainer: plain,
    endOffset: 10,
    collapse() {},
    cloneRange: () => ({ ...grown }),
    getBoundingClientRect: () => ({ left: 10, top: 20, right: 200, bottom: 40, width: 190, height: 20 }),
  }
  booted.sandbox.document.caretRangeFromPoint = () => ({ startContainer: plain, startOffset: 10 })
  booted.sandbox.getSelection = () => ({
    rangeCount: 1,
    isCollapsed: false,
    toString: () => current,
    removeAllRanges() {},
    setBaseAndExtent() {
      current = '滚动后的引文加上新的一段'
    },
    getRangeAt: () => grown,
  })
  booted.dispatch('mousedown', { shiftKey: true, clientX: 40, clientY: 80, target: plain, preventDefault() {} })
  check('stow: shift+press grows the stowed passage', booted.runtime.getSnapshot().annotationDraft?.quote, '滚动后的引文加上新的一段')
  check('stow: shift+press brings the card back', booted.runtime.getSnapshot().annotationCardHidden, false)
}

// --- the status row is a permanent bar, not a transient line --------------

{
  const booted = await boot({})
  const View = booted.registrations.find((item) => item.entry.name === 'shell.overlay').Component
  const idle = findByClass(View(), 'dsh-nudge-flash')
  check('status bar is mounted while idle', Boolean(idle), true)
  check('status bar shows an idle line while idle', typeof idle?.children?.[0], 'string')
  check('status bar idle line is not empty', (idle?.children?.[0] ?? '').length > 0, true)
  check(
    'status bar keeps a fixed line box (toggling cannot resize the window)',
    source.includes('.dsh-nudge-flash{margin:8px 14px 0;font-size:11.5px;line-height:1.4;min-height:16px'),
    true,
  )
  booted.runtime.setQuick(true)
  const active = findByClass(View(), 'dsh-nudge-flash')
  check('status bar shows the toggle message', typeof active?.children?.[0], 'string')
  check('status bar marks itself active', active?.props?.className, 'dsh-nudge-flash active')
  check('status bar announces politely', active?.props?.['aria-live'], 'polite')
  check(
    'status bar keeps its text to one line (a long idle line cannot wrap)',
    source.includes('white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'),
    true,
  )
  check('status bar holds a toggle message for 5 seconds', source.includes('const FLASH_HOLD_MS = 5000'), true)
  check(
    'status bar rotates a line every 5 seconds too',
    source.includes('const TIP_ROTATE_MS = FLASH_HOLD_MS'),
    true,
  )
}

// --- idle lines: rotation, editing, reset --------------------------------

{
  const booted = await boot({})
  const { runtime } = booted
  const start = runtime._debug.state().tips.slice()
  check('tips: built-in lines are loaded', start.length >= 2, true)
  runtime.advanceTip()
  check('tips: rotation moves to the next line', runtime._debug.state().tipIndex, 1)
  runtime.setQuick(true) // writes a confirmation line into the same row
  const held = runtime._debug.state().tipIndex
  check('tips: a confirmation line takes over the row', runtime._debug.state().flash.length > 0, true)
  runtime.advanceTip()
  check('tips: rotation pauses while that line is held', runtime._debug.state().tipIndex, held)
  const added = runtime.addTip('  一句自定义提示  ')
  check('tips: a line can be added', added.ok, true)
  check('tips: the added line is trimmed', runtime._debug.state().tips.at(-1), '一句自定义提示')
  check(
    'tips: the list is written to storage',
    JSON.parse(booted.localStorage.getItem('dsh-nudge:tips')).length,
    runtime._debug.state().tips.length,
  )
  check('tips: one line can be rewritten', runtime.updateTip(0, '改过的第一句'), true)
  check('tips: the rewrite is visible', runtime._debug.state().tips[0], '改过的第一句')
  check('tips: a blank line is refused', runtime.updateTip(0, '   '), false)
  check('tips: one line can be removed', runtime.removeTip(0), true)
  const beforeMove = runtime._debug.state().tips.slice(0, 2)
  check('tips: a line can be moved down', runtime.moveTip(0, 1), true)
  check('tips: the order is swapped', runtime._debug.state().tips[1], beforeMove[0])
  check('tips: the order is written to storage', JSON.parse(booted.localStorage.getItem('dsh-nudge:tips'))[1], beforeMove[0])
  check('tips: moving past the top is refused', runtime.moveTip(0, -1), false)
  const pasted = runtime.addTips('粘贴一\n粘贴二\r\n粘贴三\n\n粘贴一\n')
  check('tips: a pasted block is split into lines', pasted.added, 3)
  check('tips: the pasted lines keep their order', runtime._debug.state().tips.slice(-3).join('|'), '粘贴一|粘贴二|粘贴三')
  check('tips: a duplicate in the paste is refused', runtime.addTips('粘贴二').ok, false)
  check('tips: an empty paste is refused', runtime.addTips('  \n \n').ok, false)
  while (runtime._debug.state().tips.length > 1) runtime.removeTip(0)
  check('tips: the last line cannot be removed', runtime.removeTip(0), false)
  runtime.resetTips()
  check('tips: reset restores the built-ins', runtime._debug.state().tips[0], start[0])
  const settings = booted.registrations.find((item) => item.entry.name === 'settings.section')
  const tipDraft = findByClass(settings.Component(), 'dsh-nudge-tip-draft')
  const pasteBox = findAllByTag(tipDraft, 'textarea')[0]
  check('tips: the paste box is a textarea', pasteBox?.type, 'textarea')
  check('tips: the paste box starts empty', pasteBox?.props?.value, '')
  pasteBox?.props?.onPaste?.({
    clipboardData: { getData: () => '批量一\n批量二\n批量一' },
    preventDefault() {},
  })
  check('tips: pasting a list adds its lines straight away', runtime._debug.state().tips.slice(-2).join('|'), '批量一|批量二')
}

// --- the fold arrows are gone; the titles do the folding ------------------

{
  check('no fold-arrow button is left in the bundle', source.includes('module-chevron'), false)
  const booted = await boot({})
  const View = booted.registrations.find((item) => item.entry.name === 'shell.overlay').Component
  const name = findByClass(View(), 'dsh-nudge-name')
  check('the window title is a control', name?.props?.role, 'button')
  name?.props?.onClick?.()
  check('clicking the window title folds the window', booted.runtime._debug.state().collapsed, true)
  // Dragging the bar captures the pointer, which retargets the click to the
  // bar itself: folding has to work from there too.
  booted.runtime.setCollapsed(false)
  const bar = findByClass(View(), 'dsh-nudge-title')
  bar?.props?.onClick?.({ target: bar, currentTarget: bar })
  check('clicking the title bar itself folds the window', booted.runtime._debug.state().collapsed, true)
  booted.runtime.setCollapsed(false)
  const buttonOrigin = { closest: (selector) => (selector === 'button' ? { tag: 'BUTTON' } : null) }
  bar?.props?.onClick?.({ target: buttonOrigin, currentTarget: bar })
  check('a click on a title-bar button does not fold the window', booted.runtime._debug.state().collapsed, false)
  booted.runtime.setCollapsed(false)
  const heads = findAllByClass(View(), 'dsh-nudge-module-main')
  check('both module titles are controls', heads.length, 2)
  const before = booted.runtime._debug.state().annotationExpanded
  heads[0].props.onClick()
  check(
    'clicking the annotation title folds its section',
    booted.runtime._debug.state().annotationExpanded,
    !before,
  )
}

// --- durable settings: the Host half owns the restart-proof copy ---------

/** A fetch stub for the Host route: answers the record, records every call. */
function hostStub({ store } = {}) {
  const calls = []
  const fetch = (url, init) => {
    calls.push({ url, init })
    const isRead = (init?.method ?? 'GET') === 'GET'
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve(isRead ? { ok: true, store: store ?? null } : { ok: true }),
    })
  }
  return { calls, fetch }
}

{
  // A restart lands on a new loopback port, i.e. an empty `localStorage`; the
  // record the Host half kept is the only way the settings come back.
  const storage = storageStub()
  const host = hostStub({
    store: {
      version: 1,
      ui: { collapsed: true, pos: { x: 12, y: 34 } },
      delivery: 'queue',
      turbo: true,
      quick: true,
      autoPaste: true,
      preset: 'custom-9',
      presets: [{ id: 'custom-9', label: '恢复的口径', text: '恢复正文' }],
    },
  })
  const booted = await boot({ storage, fetch: host.fetch })
  await waitFor(() => booted.runtime.getSnapshot().quick === true, { timeout: 3000 })
  const state = booted.runtime.getSnapshot()
  check('restore: quick switch comes back', state.quick, true)
  check('restore: auto-paste switch comes back', state.autoPaste, true)
  check('restore: turbo switch comes back', state.turbo, true)
  check('restore: delivery mode comes back', booted.runtime.effectiveDelivery(), 'followup')
  check('restore: the authored preset comes back', state.presets[0]?.text, '恢复正文')
  check('restore: the chosen preset comes back', state.presetId, 'custom-9')
  check('restore: the window comes back collapsed', state.collapsed, true)
  check('restore: the window position comes back on its side', state.pos?.x, 16)
  check('restore: the page storage is refilled', booted.localStorage.getItem('dsh-nudge:quick'), '1')
  check('restore: the record is read over the Host route', host.calls[0]?.url, '/dsh-nudge/store')
}

{
  // Every write is mirrored, so the next launch has something to restore.
  const storage = storageStub()
  const host = hostStub({ store: null })
  const booted = await boot({ storage, fetch: host.fetch })
  await sleep(20)
  booted.runtime.setQuick(true)
  booted.runtime.moveTo(120, 240)
  booted.runtime.saveUi()
  await waitFor(() => host.calls.some((call) => call.init?.method === 'POST'), { timeout: 3000 })
  const posts = host.calls.filter((call) => call.init?.method === 'POST')
  check('mirror: a burst of edits becomes one write', posts.length, 1)
  const payload = JSON.parse(posts[0]?.init?.body ?? '{}')
  check('mirror: the payload carries the switch', payload.store?.quick, true)
  check('mirror: the payload carries the window geometry', payload.store?.ui?.pos?.x, 120)
  check('mirror: the payload is versioned', payload.store?.version, 1)
  check('mirror: the write goes to the Host route', posts[0]?.url, '/dsh-nudge/store')
}

{
  // Same origin restarted: the page is fresher for the fields it holds, so the
  // file is refreshed from it — and it adopts the fields the page never set.
  const storage = storageStub()
  storage.setItem('dsh-nudge:quick', '1')
  const host = hostStub({ store: { version: 1, delivery: 'queue' } })
  const booted = await boot({ storage, fetch: host.fetch })
  await waitFor(() => host.calls.some((call) => call.init?.method === 'POST'), { timeout: 3000 })
  check('restart: the local record still wins', booted.runtime.getSnapshot().quick, true)
  check('restart: a field the page never set comes back', booted.runtime.effectiveDelivery(), 'followup')
  check('restart: the local record is pushed up', host.calls.some((call) => call.init?.method === 'POST'), true)
}

{
  // No Host half at all (preview page, plain harness): nothing throws.
  let threw = false
  try {
    const booted = await boot({})
    booted.runtime.setQuick(true)
    await sleep(400)
  } catch (error) {
    threw = true
    console.log(`FAIL  boot without a Host half threw: ${error?.message ?? error}`)
  }
  check('no Host half: settings still work', threw, false)
}


// --- idle lines: the editor stays on its line through any move -----------

{
  // Editing the second of four lines while the first was dragged to the end
  // used to leave the editor on a neighbour, and a save then overwrote it.
  const booted = await boot({})
  const { runtime } = booted
  runtime.addTip('第四句')
  const tips = [...runtime.getSnapshot().tips]
  check('tips move: four lines to move', tips.length, 4)
  const editedLine = () => runtime.getSnapshot().tips[runtime.getSnapshot().tipEditingIndex]

  runtime.startTipEdit(1)
  runtime.moveTipTo(0, 3)
  check('tips move: dragging the first line to the end keeps the editor on its line', editedLine(), tips[1])

  // Every drag, from every slot to every slot, with the editor on every line.
  let dragDrift = 0
  for (let from = 0; from < 4; from += 1) {
    for (let to = 0; to < 4; to += 1) {
      for (let at = 0; at < 4; at += 1) {
        if (from === to) continue
        runtime.startTipEdit(at)
        const before = editedLine()
        runtime.moveTipTo(from, to)
        if (editedLine() !== before) dragDrift += 1
      }
    }
  }
  check('tips move: no drag moves the editor off its line', dragDrift, 0)

  // The arrow keys move one step; the editor follows the same way.
  let stepDrift = 0
  for (let index = 0; index < 4; index += 1) {
    for (const delta of [-1, 1]) {
      for (let at = 0; at < 4; at += 1) {
        runtime.startTipEdit(at)
        const before = editedLine()
        runtime.moveTip(index, delta)
        if (editedLine() !== before) stepDrift += 1
      }
    }
  }
  check('tips move: no arrow step moves the editor off its line', stepDrift, 0)

  // The row is keyed by its line, so a moved row keeps its half-typed text.
  const Settings = booted.registrations.find((item) => item.entry.name === 'settings.section').Component
  const line = runtime.getSnapshot().tips[1]
  const keyOf = () => findByProp(Settings(), 'value', line)?.props?.key
  const keyBefore = keyOf()
  check('tips move: every row carries a key', typeof keyBefore, 'string')
  runtime.moveTipTo(1, 3)
  check('tips move: a moved row keeps its identity', keyOf(), keyBefore)
}

// --- leaving the page writes the pending settings -------------------------

{
  // The mirror waits for a burst of edits to settle; a window closed in that
  // gap used to drop the last change.
  const host = hostStub({ store: null })
  const booted = await boot({ storage: storageStub(), fetch: host.fetch })
  await sleep(20)
  const posts = () => host.calls.filter((call) => call.init?.method === 'POST')
  booted.runtime.setQuick(true)
  check('page leave: nothing is written mid-burst', posts().length, 0)
  booted.dispatchWindow('pagehide', {})
  check('page leave: closing the page writes at once', posts().length, 1)
  check('page leave: the write carries the last edit', JSON.parse(posts()[0]?.init?.body ?? '{}').store?.quick, true)
  await sleep(400)
  check('page leave: the settled write does not repeat it', posts().length, 1)

  booted.runtime.setTurbo(true)
  booted.document.visibilityState = 'visible'
  booted.dispatch('visibilitychange', {})
  check('page leave: a visible page keeps waiting', posts().length, 1)
  booted.document.visibilityState = 'hidden'
  booted.dispatch('visibilitychange', {})
  check('page leave: a hidden page writes at once', posts().length, 2)
  booted.dispatchWindow('pagehide', {})
  check('page leave: with nothing pending, nothing is written', posts().length, 2)
}

{
  // Before the record has been read, leaving must still not post: a POST
  // replaces the whole file, and this page has not seen it yet.
  const posts = []
  const fetch = (url, init) => {
    if (init?.method === 'POST') {
      posts.push(init)
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) })
    }
    return new Promise(() => {})
  }
  const booted = await boot({ storage: storageStub(), fetch })
  booted.runtime.setQuick(true)
  booted.dispatchWindow('pagehide', {})
  check('page leave: an unread record is never overwritten', posts.length, 0)
}

// --- settings: each list reports under its own box ------------------------

/**
 * Render a settings section whose own `useState` slots persist between passes,
 * so a click's effect on the section's state shows in the next render. Only the
 * section's own body is stateful; the rows it renders stay on the plain stub.
 */
function statefulSection(Component) {
  const slots = []
  return function render() {
    const original = ReactStub.useState
    let cursor = 0
    ReactStub.useState = (initial) => {
      const at = cursor
      cursor += 1
      if (!(at in slots)) slots[at] = typeof initial === 'function' ? initial() : initial
      return [
        slots[at],
        (next) => {
          slots[at] = typeof next === 'function' ? next(slots[at]) : next
        },
      ]
    }
    let root
    try {
      root = Component()
    } finally {
      ReactStub.useState = original
    }
    return expandTree(root)
  }
}

{
  // Both lists used to share one note, rendered only under the idle lines, so
  // the import count of the prompts showed up a whole section further down.
  const booted = await boot({})
  const Settings = booted.registrations.find((item) => item.entry.name === 'settings.section').Component
  const render = statefulSection(Settings)
  const buttonNamed = (node, label) =>
    (findAllByClass(node, 'dsh-nudge-btn') ?? []).find((button) => button.children?.[0] === label)
  const notesIn = (node) =>
    (findAllByClass(node, 'dsh-nudge-settings-note') ?? []).map((note) => note.children?.[0]).filter(Boolean)
  const sectionsOf = (tree) => {
    const sections = findAllByClass(tree, 'dsh-nudge-settings-section') ?? []
    return {
      presets: sections.find((section) => buttonNamed(section, '批量导入') !== undefined),
      tips: sections.find((section) => findByClass(section, 'dsh-nudge-tip-draft') !== null),
    }
  }

  let tree = render()
  buttonNamed(tree, '批量导入')?.props?.onClick?.()
  tree = render()
  const box = findByClass(tree, 'dsh-nudge-preset-import')
  check('notes: the import box opens', box !== null, true)
  findAllByTag(box, 'textarea')[0]?.props?.onChange?.({ target: { value: '新口径甲\n正文甲\n\n\n\n新口径乙\n正文乙' } })
  tree = render()
  buttonNamed(findByClass(tree, 'dsh-nudge-preset-import'), '导入')?.props?.onClick?.()
  tree = render()
  let sections = sectionsOf(tree)
  check('notes: the two lists sit in different sections', Boolean(sections.presets && sections.tips && sections.presets !== sections.tips), true)
  check('notes: the import count shows with the prompts', notesIn(sections.presets).join('|'), '已导入 2 条')
  check('notes: the idle-line box stays quiet', notesIn(sections.tips).length, 0)

  const pasteBox = findAllByTag(findByClass(tree, 'dsh-nudge-tip-draft'), 'textarea')[0]
  pasteBox?.props?.onPaste?.({ clipboardData: { getData: () => '新的一句\n又一句' }, preventDefault() {} })
  tree = render()
  sections = sectionsOf(tree)
  check('notes: the paste count shows under the idle-line box', notesIn(sections.tips).join('|'), '已添加 2 句')
  check('notes: the import count stays with the prompts', notesIn(sections.presets).join('|'), '已导入 2 条')
}

// --- the annotation lifecycle: one surface, one resting state -------------
//
// The card, the in-place editor and the tray share one state. Whichever path
// ends one of them has to leave the other fields at rest, so these checks drive
// every closing path through the runtime and compare the whole surface.

{
  const REST = {
    annotationDraft: null,
    annotationCardHidden: false,
    annotationNote: '',
    annotationEditingId: null,
    annotationEditRect: null,
  }
  const surface = (state) => {
    const off = Object.keys(REST).filter((key) => state[key] !== REST[key])
    return off.length === 0 ? 'at rest' : off.join(',')
  }

  /**
   * One stored note, then an open draft with a half-typed note over it.
   * `withComposer` attaches the write target, so a write can be accepted.
   */
  async function openEverything(booted, withComposer = true) {
    booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '会话', retainedBy: { mainView: 1 } } } })
    await tick()
    booted.runtime.setQuick(true)
    if (withComposer) booted.runtime.attachComposer({ readDraft: () => '', setDraft: () => {} })
    booted.sandbox.getSelection = selectionStub('第一段原文', { nodeType: 1, closest: () => null })
    booted.runtime.captureSelection()
    booted.runtime.setAnnotationNote('已经写好的批注')
    booted.runtime.addAnnotation()
    const id = booted.runtime.getSnapshot().annotations[0]?.id
    booted.sandbox.getSelection = selectionStub('第二段原文', { nodeType: 1, closest: () => null })
    booted.runtime.captureSelection()
    booted.runtime.setAnnotationNote('写到一半')
    return id
  }

  const closers = [
    ['dismissing the draft', (runtime) => runtime.dismissAnnotationDraft()],
    ['cancelling the edit', (runtime) => runtime.cancelAnnotationEdit()],
    ['adding the note', (runtime) => runtime.addAnnotation()],
    ['writing into the draft', (runtime) => runtime.writeAnnotations()],
    ['sending', (runtime) => runtime.sendAnnotations()],
    ['switching quick notes off', (runtime) => runtime.setQuick(false)],
  ]
  for (const [label, close] of closers) {
    const booted = await boot({})
    await openEverything(booted)
    close(booted.runtime)
    check(`lifecycle: ${label} leaves the surface at rest`, surface(booted.runtime.getSnapshot()), 'at rest')
  }

  {
    // A refused write must not throw the passage away: the surface stays.
    const booted = await boot({})
    await openEverything(booted, false)
    check('lifecycle: a write with no composer is refused', booted.runtime.writeAnnotations(), false)
    check('lifecycle: the draft survives a refused write', Boolean(booted.runtime.getSnapshot().annotationDraft), true)
  }

  {
    // A card and an editor never coexist: opening one closes the other.
    const booted = await boot({})
    const id = await openEverything(booted)
    booted.runtime.startEditAnnotation(id, null)
    check('lifecycle: the editor closes the draft', booted.runtime.getSnapshot().annotationDraft, null)
    booted.sandbox.getSelection = selectionStub('第三段原文', { nodeType: 1, closest: () => null })
    booted.runtime.captureSelection()
    check('lifecycle: a new draft closes the editor', booted.runtime.getSnapshot().annotationEditingId, null)
  }

  {
    // Removing the note under the editor closes it; removing any other note
    // leaves the editor and what was typed in it alone.
    const booted = await boot({})
    const id = await openEverything(booted)
    booted.runtime.addAnnotation()
    booted.runtime.startEditAnnotation(id, null)
    const other = booted.runtime.getSnapshot().annotations.find((item) => item.id !== id)?.id
    booted.runtime.removeAnnotation(other)
    check('lifecycle: removing another note keeps the editor', booted.runtime.getSnapshot().annotationEditingId, id)
    booted.runtime.removeAnnotation(id)
    check('lifecycle: removing the edited note leaves the surface at rest', surface(booted.runtime.getSnapshot()), 'at rest')
  }
}

{
  // The focus retry asks the runtime instead of reading a constant the view
  // cannot see: that is what made the retry throw the moment it was needed.
  const booted = await boot({})
  check('focus retry: a node inside the window is ours', booted.runtime.isSelfNode({ closest: () => ({}) }), true)
  check('focus retry: a node on the page is not', booted.runtime.isSelfNode({ closest: () => null }), false)
  check('focus retry: no node is not ours', booted.runtime.isSelfNode(null), false)
  booted.sandbox.getSelection = selectionStub('待发送的一段', { nodeType: 1, closest: () => null })
  booted.runtime.captureSelection()
  booted.runtime.addAnnotation()
  check('tray: one derivation of the pending notes', booted.runtime.pendingAnnotations().length, 1)
  check('tray: a note with no text is still one note', booted.runtime.getSnapshot().annotations.length, 1)
}

// --- invariants: the two allowlists that used to drift silently ----------
//
// The settings table names the fields the Host record carries and STORE_KEYS
// is the Host's own allowlist. A row added to one side only is dropped without
// a word, so the two are compared here instead of being remembered. The
// dictionaries get the same treatment: the two languages must expose the same
// keys, and every key must be referenced by a literal, because a key only the
// dictionaries know about is dead copy nobody notices.
{
  const booted = await boot({})
  const names = booted.runtime._debug.settingsNames()
  check('settings: every row has a host store key', names.filter((name) => STORE_KEYS.includes(name) === false).join(','), '')
  check('settings: every host store key has a row', STORE_KEYS.filter((key) => names.includes(key) === false).join(','), '')
  const { zh, en } = booted.runtime._debug.locales()
  const zhKeys = Object.keys(zh).sort()
  const enKeys = Object.keys(en).sort()
  check('locale: zh and en key sets match', zhKeys.join('|') === enKeys.join('|'), true)
  const unused = zhKeys.filter((key) => source.includes(`'${key}'`) === false && source.includes(`"${key}"`) === false)
  check('locale: every key is referenced by a literal', unused.join(','), '')
}

// --- the bridge: the shipped client against the real Host half -----------
//
// The halves used to be checked apart — a fetch stub on one side, a record
// written by hand on the other — which is how the delivery mode drifted and
// stopped surviving a restart. These checks mount the real route handler over a
// real file in a temporary profile, so the seam itself is what gets tested.

{
  const home = await mkdtemp(join(tmpdir(), 'dsh-nudge-bridge-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const hostModule = await import('../index.js')

  /**
   * The Host half, mounted on a stub server context, behind a fetch that goes
   * through the real handler. `getDelayMs` models a slow read.
   */
  function mountHost(options = {}) {
    const calls = []
    let handler
    hostModule.apply({
      effect: (fn) => {
        fn()
        return () => {}
      },
      webServer: {
        register: (route) => {
          handler = route.handler
          return () => {}
        },
      },
      get: () => undefined,
    })
    const fetch = (url, init) =>
      new Promise((resolve) => {
        calls.push({ url, init })
        const respond = () => {
          const body = typeof init?.body === 'string' ? init.body : undefined
          const req = {
            method: init?.method ?? 'GET',
            url,
            socket: { remoteAddress: '127.0.0.1' },
            async *[Symbol.asyncIterator]() {
              if (body !== undefined) yield Buffer.from(body)
            },
          }
          const res = {
            status: 200,
            writeHead(status) {
              this.status = status
            },
            end(text) {
              let json
              try {
                json = typeof text === 'string' ? JSON.parse(text) : undefined
              } catch {
                json = undefined
              }
              resolve({ ok: this.status < 400, status: this.status, json: () => Promise.resolve(json) })
            },
          }
          Promise.resolve(handler(req, res)).catch(() =>
            resolve({ ok: false, status: 500, json: () => Promise.resolve(undefined) }),
          )
        }
        if ((init?.method ?? 'GET') === 'GET' && options.getDelayMs) setTimeout(respond, options.getDelayMs)
        else respond()
      })
    return { calls, fetch }
  }

  {
    // The queued mode: the client stores `followup`, the record says `queue`.
    // One translation in the settings table keeps them apart no longer.
    const first = mountHost()
    const a = await boot({ storage: storageStub(), fetch: first.fetch })
    await sleep(20)
    a.runtime.setDelivery('followup')
    a.runtime.setTurbo(true)
    await waitFor(() => hostModule.readStore({}).store?.delivery === 'queue', { timeout: 3000 })
    const record = hostModule.readStore({}).store
    check('bridge: the record names the queued mode', record?.delivery, 'queue')
    check('bridge: the record keeps the switch', record?.turbo, true)
    const b = await boot({ storage: storageStub(), fetch: mountHost().fetch })
    await waitFor(() => b.runtime.getSnapshot().turbo === true, { timeout: 3000 })
    check('bridge: the queued mode comes back', b.runtime.effectiveDelivery(), 'followup')
    check('bridge: the switch comes back', b.runtime.getSnapshot().turbo, true)
  }

  {
    // A page that writes before the record arrives still adopts it. Writing
    // first used to replace the file with one window position.
    hostModule.writeStore({}, {
      version: 1,
      quick: true,
      preset: 'custom-9',
      presets: [{ id: 'custom-9', label: '恢复的口径', text: '恢复正文' }],
    })
    const slow = mountHost({ getDelayMs: 150 })
    const a = await boot({ storage: storageStub(), fetch: slow.fetch, expanded: false })
    a.runtime.setCollapsed(false)
    await waitFor(() => a.runtime.getSnapshot().quick === true, { timeout: 4000 })
    check('bridge: an early write does not hide the record', a.runtime.getSnapshot().quick, true)
    check('bridge: the early write does not erase it', hostModule.readStore({}).store?.presets?.[0]?.text, '恢复正文')
  }

  {
    // Adoption is per field: what the page already holds stays, and what it
    // never set comes back from the record.
    hostModule.writeStore({}, { version: 1, frame: 0, tips: ['恢复的一句'] })
    const storage = storageStub()
    storage.setItem('dsh-nudge:frame', '1')
    const a = await boot({ storage, fetch: mountHost({ getDelayMs: 30 }).fetch })
    await waitFor(() => a.runtime.getSnapshot().tips.join('|') === '恢复的一句', { timeout: 3000 })
    check('bridge: a field the page holds keeps its value', a.runtime.getSnapshot().frame, 1)
    check('bridge: a field the page lacks is adopted', a.runtime.getSnapshot().tips.join('|'), '恢复的一句')
  }

  process.env.DSH_HOME = previousHome
  await rm(home, { recursive: true, force: true })
}

// --- branch button: cut a child session and take the draft along ---------

{
  const setup = async (options = {}) => {
    const booted = await boot(options)
    booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '源会话', retainedBy: { mainView: 1 } } } })
    const entry = booted.registrations.find((item) => item.entry.name === 'conversation.input.left')
    const box = { draft: '', removed: [], ids: [] }
    booted.runtime.attachComposer({
      readDraft: () => box.draft,
      setDraft: (value) => {
        box.draft = value
      },
      readAttachments: () => box.ids,
      removeAttachment: (id) => box.removed.push(id),
    })
    return { booted, entry, box }
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

  {
    const { booted, entry, box } = await setup()
    check('branch: the row is registered', Boolean(entry), true)
    check('branch: the gate starts closed', booted.runtime.getSnapshot().composerHasDraft, false)
    check(
      'branch: an empty draft disables the button',
      findByClass(entry.Component(), 'dsh-nudge-bar-fork')?.props?.disabled,
      true,
    )
    check('branch: an empty press starts nothing', booted.runtime.forkDraft(), false)
    check('branch: no child is cut on an empty press', booted.calls.fork.length, 0)

    booted.runtime.setComposerHasDraft(true)
    box.draft = '帮我看看这个方案'
    check(
      'branch: a draft enables the button',
      findByClass(entry.Component(), 'dsh-nudge-bar-fork')?.props?.disabled,
      false,
    )
    check('branch: the press starts', booted.runtime.forkDraft(), true)
    await settle()
    check('branch: the source session is forked', booted.calls.fork[0]?.sessionId, 'A')
    check('branch: the child inherits an increased title', booted.calls.fork[0]?.increaseTitle, true)
    check('branch: the message goes to the child', booted.calls.prompt[0]?.request?.sessionId, 'F1')
    check('branch: the message is the draft', booted.calls.prompt[0]?.request?.content?.[0]?.text, '帮我看看这个方案')
    check('branch: the child is shown', booted.calls.openSession[0], 'F1')
    check('branch: the draft is cleared once sent', box.draft, '')
    check('branch: a clean send leaves no note', booted.runtime.getSnapshot().note, '')
  }

  {
    // A refused fork keeps everything: no child shown, no draft cleared.
    const { booted, box } = await setup({ forkError: new Error('no branch') })
    booted.runtime.setComposerHasDraft(true)
    box.draft = '原草稿'
    check('branch: a refusal still starts the attempt', booted.runtime.forkDraft(), true)
    await settle()
    check('branch: a refusal keeps the draft', box.draft, '原草稿')
    check('branch: a refusal is reported', booted.runtime.getSnapshot().error.includes('no branch'), true)
    check('branch: a refused branch shows no child', booted.calls.openSession.length, 0)
  }

  {
    // The child refusing the message is a failure too: the draft stays.
    const { booted, box } = await setup({ promptResult: { ok: false } })
    booted.runtime.setComposerHasDraft(true)
    box.draft = '还要发出去'
    booted.runtime.forkDraft()
    await settle()
    check('branch: a refused message keeps the draft', box.draft, '还要发出去')
    check('branch: a refused message keeps the source view', booted.calls.openSession.length, 0)
  }

  {
    // Pictures ride along and leave the source draft; a file receipt cannot
    // cross agents, so it stays behind and the note says so.
    const { booted, box } = await setup()
    booted.runtime.setComposerHasDraft(true)
    box.draft = '看看图'
    box.ids = ['img-1', 'file-2']
    booted.runtime.forkDraft()
    await settle()
    const parts = booted.calls.prompt[0]?.request?.content ?? []
    check('branch: the picture travels with the message', parts.filter((part) => part.type === 'image').length, 1)
    check('branch: the file receipt stays behind', parts.filter((part) => part.type === 'file').length, 0)
    check('branch: nothing picked is dropped silently', booted.runtime.getSnapshot().note.length > 0, true)
    check('branch: the kept attachment is not released', box.removed.length, 0)
  }

  {
    // With only pictures, every attachment is released after the send.
    const { booted, box } = await setup()
    booted.runtime.setComposerHasDraft(true)
    box.draft = '两张图'
    box.ids = ['img-1', 'img-2']
    booted.runtime.forkDraft()
    await settle()
    check('branch: sent pictures leave the draft', box.removed.join('|'), 'img-1|img-2')
    check('branch: a fully carried draft shows no note', booted.runtime.getSnapshot().note, '')
  }

  {
    // The button acts on the draft, not on the quick inputs: an install with
    // none to show still gets its seat.
    const storage = storageStub()
    storage.setItem('dsh-nudge:presets', '[]')
    const booted = await boot({ storage })
    booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '源会话', retainedBy: { mainView: 1 } } } })
    const entry = booted.registrations.find((item) => item.entry.name === 'conversation.input.left')
    check('branch: the row survives an empty quick-input list', Boolean(entry?.Component?.()), true)
    check(
      'branch: the button keeps its seat without quick inputs',
      Boolean(findByClass(entry.Component(), 'dsh-nudge-bar-fork')),
      true,
    )
  }
}

// --- panel search: narrow the list, Enter takes the first match ---------

{
  const booted = await boot({})
  booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '源会话', retainedBy: { mainView: 1 } } } })
  const entry = booted.registrations.find((item) => item.entry.name === 'conversation.input.left')
  const presets = booted.runtime.getSnapshot().presets
  check('panel search: nothing is filtered at rest', booted.runtime.getSnapshot().presetQuery, '')
  check('panel search: the box rides in the panel', Boolean(findByClass(entry.Component(), 'dsh-nudge-bar-search')), true)
  check(
    'panel search: the whole list shows until a key lands',
    (findAllByClass(entry.Component(), 'dsh-nudge-chip-pill') ?? []).length,
    presets.length,
  )

  const writes = []
  booted.runtime.attachComposer({
    readDraft: () => '已有内容',
    setDraft: (value) => writes.push(value),
  })
  const box = () => findByClass(entry.Component(),
  'dsh-nudge-bar-search')

  box().props.onChange({ target: { value: '没有这一条' } })
  check('panel search: the query is stored', booted.runtime.getSnapshot().presetQuery, '没有这一条')
  const empty = findByClass(entry.Component(), 'dsh-nudge-presets-empty')
  check('panel search: a filter with no hit says so', empty?.children?.[0], '没有匹配的快捷输入')
  check(
    'panel search: a filter with no hit shows no chip',
    (findAllByClass(entry.Component(), 'dsh-nudge-chip-pill') ?? []).length,
    0,
  )

  box().props.onChange({ target: { value: presets[0].label } })
  check(
    'panel search: a hit narrows the list',
    (findAllByClass(entry.Component(), 'dsh-nudge-chip-pill') ?? []).length < presets.length,
    true,
  )
  check(
    'panel search: a narrowed list hides the add chip',
    findByClass(entry.Component(), 'dsh-nudge-chip-add'),
    null,
  )
  check(
    'panel search: a narrowed list hides the edit chip',
    findByClass(entry.Component(), 'dsh-nudge-chip-edit'),
    null,
  )

  box().props.onKeyDown({ key: 'Enter', preventDefault() {} })
  check('panel search: Enter writes the first match', writes[0], '已有内容\n' + presets[0].text)
  check('panel search: the query steps aside once used', booted.runtime.getSnapshot().presetQuery, '')
  check(
    'panel search: the whole list is back',
    (findAllByClass(entry.Component(), 'dsh-nudge-chip-pill') ?? []).length,
    presets.length,
  )
  check(
    'panel search: the add chip comes back with the list',
    Boolean(findByClass(entry.Component(), 'dsh-nudge-chip-add')),
    true,
  )

  box().props.onChange({ target: { value: presets[1].label } })
  box().props.onKeyDown({ key: 'Enter', ctrlKey: true, preventDefault() {} })
  check(
    'panel search: Ctrl+Enter sends the first match',
    booted.calls.prompt[0]?.request?.content?.[0]?.text,
    '已有内容\n' + presets[1].text,
  )

  box().props.onChange({ target: { value: '简报' } })
  booted.sandbox.document.activeElement = null
  findByClass(entry.Component(), 'dsh-nudge-bar-all-menu')?.props?.onKeyDown?.({ key: 'Escape' })
  check('panel search: Escape drops the query', booted.runtime.getSnapshot().presetQuery, '')

  const spy = { focused: 0, selected: 0, focus() { this.focused += 1 }, select() { this.selected += 1 } }
  booted.sandbox.document.querySelector = (selector) => (selector === '.dsh-nudge-bar-search' ? spy : null)
  findByClass(entry.Component(), 'dsh-nudge-bar-all')?.props?.onMouseEnter?.()
  check('panel search: hovering the list button takes the caret', spy.focused, 1)
  check('panel search: the first hover leaves nothing to replace', spy.selected, 1)
  // Leaving and coming back is a new search: the old query is selected, so the
  // next keystroke replaces it instead of appending.
  findByClass(entry.Component(), 'dsh-nudge-bar-all')?.props?.onMouseEnter?.()
  check('panel search: a second hover selects the old query', spy.selected, 2)

  booted.runtime.setNudgeEditing(true)
  check('panel search: edit mode keeps the box out', findByClass(entry.Component(), 'dsh-nudge-bar-search'), null)
  booted.runtime.setNudgeEditing(false)

  // Picking a result drops the panel at once: the pointer is still on the row,
  // so the hover alone would hold it open.
  box().props.onChange({ target: { value: presets[0].label } })
  const picked = findByClass(entry.Component(), 'dsh-nudge-chip-pill')
  picked?.props?.onClick?.({ currentTarget: { dataset: {} } })
  check('panel search: a pick shuts the panel', Boolean(findByClass(entry.Component(), 'dsh-nudge-bar-all-shut')), true)
  check('panel search: a pick clears the query', booted.runtime.getSnapshot().presetQuery, '')
  findByClass(entry.Component(), 'dsh-nudge-bar-all')?.props?.onMouseLeave?.()
  check(
    'panel search: leaving the row clears the shut flag',
    Boolean(findByClass(entry.Component(), 'dsh-nudge-bar-all-shut')),
    false,
  )
}

// --- the composer row: its own order, its own badges --------------------

{
  const booted = await boot({})
  booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '会话', retainedBy: { mainView: 1 } } } })
  await tick()
  const presets = booted.runtime.getSnapshot().presets
  const [first, second, third] = presets

  // A pin from the panel appends to the row's own order.
  check('bar pin: the first pin lands', booted.runtime.setPresetBar(first.id, true).ok, true)
  check('bar pin: the row order takes it', booted.runtime.getSnapshot().barOrder.join('|'), first.id)
  check('bar pin: the prompt is marked', booted.runtime.getSnapshot().presets.find((item) => item.id === first.id)?.pinned, true)
  booted.runtime.setPresetBar(second.id, true)
  check('bar pin: the second pin appends', booted.runtime.getSnapshot().barOrder.join('|'), [first.id, second.id].join('|'))

  // The order is the row's alone: dragging it never moves the prompt list.
  booted.runtime.moveBarBeside(second.id, first.id, false)
  check('bar order: the drag reorders the row', booted.runtime.getSnapshot().barOrder.join('|'), [second.id, first.id].join('|'))
  check('bar order: the prompt list keeps its own order', booted.runtime.getSnapshot().presets.map((item) => item.id).slice(0, 2).join('|'), [first.id, second.id].join('|'))
  check(
    'bar order: the old drag still moves the prompt list',
    (() => {
      const before = booted.runtime.getSnapshot().presets.map((item) => item.id).join('|')
      booted.runtime.movePresetBeside(second.id, first.id, false)
      const after = booted.runtime.getSnapshot().presets.map((item) => item.id).join('|')
      booted.runtime.movePresetBeside(second.id, first.id, true)
      return before !== after
    })(),
    true,
  )

  // Four is the row; the fifth is refused with the notice.
  booted.runtime.setPresetBar(third.id, true)
  const fourth = presets[3] ?? booted.runtime.addPreset('第四条', '第四条内容')
  const fourthId = typeof fourth === 'string' ? fourth : fourth.id
  booted.runtime.setPresetBar(fourthId, true)
  const extra = booted.runtime.addPreset('第五条', '第五条内容')
  const refused = booted.runtime.setPresetBar(extra.id, true)
  check('bar pin: the fifth is refused', refused.ok, false)
  check('bar pin: the refusal says why', refused.error, '输入框下面最多放 4 条快捷输入。')
  check('bar pin: the refused prompt stays off the row', booted.runtime.getSnapshot().barOrder.length, 4)

  // Taking one off the row keeps the prompt in the panel.
  booted.runtime.setPresetBar(second.id, false)
  check('bar pin: an unpin leaves the order', booted.runtime.getSnapshot().barOrder.join('|'), [first.id, third.id, fourthId].join('|'))
  check('bar pin: the prompt itself stays', booted.runtime.getSnapshot().presets.some((item) => item.id === second.id), true)

  // The settings switch writes the same order.
  booted.runtime.setPresetPinned(second.id, true)
  check('bar pin: the settings switch appends too', booted.runtime.getSnapshot().barOrder.join('|'), [first.id, third.id, fourthId, second.id].join('|'))

  // Removing a prompt drops it from the row order as well.
  booted.runtime.removePreset(third.id)
  check('bar pin: a removed prompt leaves the order', booted.runtime.getSnapshot().barOrder.join('|'), [first.id, fourthId, second.id].join('|'))
}

{
  // The badges ride the edit handles: + adds, − takes off; the row row shows − only.
  const booted = await boot({})
  booted.sessionsList.set({ ids: ['A'], byId: { A: { title: '会话', retainedBy: { mainView: 1 } } } })
  await tick()
  const presets = booted.runtime.getSnapshot().presets
  booted.runtime.setPresetBar(presets[0].id, true)
  const entry = booted.registrations.find((item) => item.entry.name === 'conversation.input.left')
  booted.runtime.setNudgeEditing(true)
  const tree = entry.Component()
  const badges = findAllByClass(tree, 'dsh-nudge-chip-badge')
  check('bar badge: the panel carries one badge per chip', badges.length, presets.length)
  check('bar badge: the pinned chip offers the take-off mark', badges[0]?.children?.[0], '−')
  check('bar badge: the unpinned chip offers the add mark', badges[1]?.children?.[0], '＋')
  const rowBadges = findAllByClass(tree, 'dsh-nudge-bar-badge')
  check('bar badge: the row carries one per pinned chip', rowBadges.length, 1)
  booted.runtime.setPresetBar(presets[0].id, false)
  check('bar badge: the row badge takes the chip off', (findAllByClass(entry.Component(), 'dsh-nudge-bar-badge') ?? []).length, 0)
  booted.runtime.setNudgeEditing(false)
}

console.log(failures === 0 ? '\nclient checks: all passed' : `\nclient checks: ${failures} failure(s)`)
process.exit(failures === 0 ? 0 : 1)
