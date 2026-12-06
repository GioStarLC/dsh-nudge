/**
 * Live-ish preview renderer for the client half.
 *
 * Instead of hand-assembling throwaway /tmp/*.html files and re-deriving the
 * component markup, this boots the shipped `client.js` bundle through the same
 * VM harness the checks use, drives it into a named scene via its public debug
 * runtime, serializes the *real* rendered tree plus the bundle's own <style>
 * nodes, and screenshots it with a headless browser.
 *
 * One command -> one PNG at a stable path. Point an image viewer at that path
 * and re-run after an edit; no per-check HTML craft required.
 *
 *   node scripts/preview.mjs                # default: "card-idle", light
 *   node scripts/preview.mjs waiting        # a named scene
 *   node scripts/preview.mjs --all          # every scene, light + dark
 *   node scripts/preview.mjs popup --dark   # one scene, dark palette
 *   node scripts/preview.mjs --list         # what scenes exist
 *
 * Output: preview-out/<scene>[-dark].png (and .html alongside it).
 * Env:   PREVIEW_BROWSER  override the browser binary
 *        PREVIEW_SCALE    device scale factor (default 2)
 */
import { writeFile, mkdir, access } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { boot, tick, renderToHtml, findByClass, pointerAt, storageStub } from './harness.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const OUT_DIR = join(ROOT, 'preview-out')
const SCALE = process.env.PREVIEW_SCALE ?? '2'

const BROWSER_CANDIDATES = [
  process.env.PREVIEW_BROWSER,
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  // Windows: the same browsers live under Program Files.
  ...['PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA'].flatMap((key) => {
    const base = process.env[key]
    if (!base) return []
    return [
      join(base, 'Google/Chrome/Application/chrome.exe'),
      join(base, 'Microsoft/Edge/Application/msedge.exe'),
      join(base, 'BraveSoftware/Brave-Browser/Application/brave.exe'),
      join(base, 'Chromium/Application/chrome.exe'),
    ]
  }),
].filter(Boolean)

/** Local calendar day, matching the client's own counter buckets. */
function localDayKey(date) {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function dayKeyOffset(offset) {
  const now = new Date()
  return localDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset))
}

/**
 * A spread of recent counters so the stats section renders its real shape in
 * previews (empty stores would only ever show the empty state).
 */
function statsPreviewStorage() {
  const storage = storageStub()
  const days = {
    [dayKeyOffset(0)]: { send: 3, insert: 1, annotation: 2, presets: { brief: 2, fast: 1, 'four-line': 1 } },
    [dayKeyOffset(-1)]: { send: 1, annotation: 1, presets: { brief: 1 } },
    [dayKeyOffset(-2)]: { insert: 2, presets: { brief: 1, fast: 1 } },
    [dayKeyOffset(-4)]: { send: 2, insert: 1, annotation: 1, presets: { brief: 1, fast: 1, 'custom-list': 1 } },
    [dayKeyOffset(-5)]: { annotation: 1 },
    [dayKeyOffset(-8)]: { send: 1, presets: { fast: 1 } },
    [dayKeyOffset(-11)]: { send: 2, annotation: 1, presets: { brief: 1, 'four-line': 1 } },
    [dayKeyOffset(-14)]: { insert: 1, presets: { brief: 1 } },
  }
  storage.setItem('dsh-nudge:stats', JSON.stringify({ days }))
  storage.setItem(
    'dsh-nudge:presets',
    JSON.stringify([
      { id: 'brief', label: '简述', text: '简述一下：目标、已完成、下一步、是否需要我。' },
      { id: 'fast', label: '快一点', text: '快一点，别先急着测试，先开发完。' },
      {
        id: 'four-line',
        label: '四行',
        text: '按固定四行汇报当前状态：Goal / Done / Next / Needs you；无内容写「无」。',
      },
      { id: 'custom-list', label: '整理成清单', text: '把刚才的结论整理成一份可执行的清单。' },
    ]),
  )
  return storage
}

/**
 * Named scenes -> a drive function over a freshly booted instance.
 * Each returns `{ tree, width, height, background }`.
 * `tree` is produced by calling the registered slot Component.
 */
const SCENES = {
  // What a launch paints now: the collapsed pill, pinned to one side.
  'pill-launch': {
    bg: '#f3f4f6',
    expanded: false,
    drive: async (b) => {
      b.sessionsList.set({ ids: ['A'], byId: { A: { title: '示例会话', retainedBy: { mainView: 1 } } } })
      await tick()
      return { view: 'shell.overlay', width: 360, height: 120 }
    },
  },
  'card-idle': {
    bg: '#f3f4f6',
    drive: async (b) => {
      b.sessionsList.set({ ids: ['A'], byId: { A: { title: '示例会话', retainedBy: { mainView: 1 } } } })
      await tick()
      return { view: 'shell.overlay', width: 520, height: 240 }
    },
  },
  'card-waiting': {
    bg: '#f3f4f6',
    drive: async (b) => {
      b.sessionsList.set({ ids: ['A'], byId: { A: { title: '示例会话', retainedBy: { mainView: 1 } } } })
      await tick()
      b.runtime.ask()
      await tick()
      return { view: 'shell.overlay', width: 520, height: 240 }
    },
  },
  'card-error': {
    bg: '#f3f4f6',
    drive: async (b) => {
      b.runtime.ask() // no open session => error phase
      await tick()
      return { view: 'shell.overlay', width: 520, height: 260 }
    },
  },
  // The window's own edit mode: the row is draggable and one entry is open in
  // the in-place form, so the capture shows both halves of the feature.
  // The same row at rest, for a side-by-side against quick-edit.
  'quick-row': {
    bg: '#f3f4f6',
    drive: async (b) => {
      b.sessionsList.set({ ids: ['A'], byId: { A: { title: '示例会话', retainedBy: { mainView: 1 } } } })
      await tick()
      return { view: 'shell.overlay', width: 520, height: 420 }
    },
  },
  'quick-edit': {
    bg: '#f3f4f6',
    storage: statsPreviewStorage,
    drive: async (b) => {
      b.sessionsList.set({ ids: ['A'], byId: { A: { title: '示例会话', retainedBy: { mainView: 1 } } } })
      await tick()
      b.runtime.setNudgeEditing(true)
      b.runtime.startNudgeEdit('four-line')
      await tick()
      return { view: 'shell.overlay', width: 520, height: 420 }
    },
  },
  settings: {
    bg: '#f3f4f6',
    storage: statsPreviewStorage,
    drive: async (b) => {
      b.sessionsList.set({ ids: ['A'], byId: { A: { title: '示例会话', retainedBy: { mainView: 1 } } } })
      await tick()
      return { view: 'settings.section', width: 560, height: 1600 }
    },
  },
  // The composer's own left row: three pinned prompts plus the entry that
  // lists every quick input. Rendered on its own because the bar lives in the
  // shell's input row.
  'input-bar': {
    bg: '#f3f4f6',
    drive: async (b) => {
      for (const id of ['brief', 'fast', 'four-line']) b.runtime.setPresetPinned(id, true)
      await tick()
      return { view: 'conversation.input.left', width: 420, height: 96 }
    },
  },
  // The list panel held open by an open form: the panel is the window's own
  // quick-input row, so the capture shows chips, the add chip and the form.
  'input-bar-panel': {
    bg: '#f3f4f6',
    // The panel opens upward: leave room above the row in the capture.
    padTop: 420,
    drive: async (b) => {
      for (const id of ['brief', 'fast', 'four-line']) b.runtime.setPresetPinned(id, true)
      // One long name, unpinned: only the panel shows it, so the capture shows
      // how much of a name the list can carry.
      b.runtime.addPreset('整理成四行汇报当前状态', '按四行汇报：Goal / Done / Next / Needs you。')
      b.runtime.startNudgeDraft('bar')
      await tick()
      return { view: 'conversation.input.left', width: 640, height: 560 }
    },
  },
  // The same panel in edit mode: every chip becomes a drag handle.
  'input-bar-edit': {
    bg: '#f3f4f6',
    padTop: 260,
    drive: async (b) => {
      for (const id of ['brief', 'fast', 'four-line']) b.runtime.setPresetPinned(id, true)
      b.runtime.setNudgeEditing(true)
      await tick()
      return { view: 'conversation.input.left', width: 640, height: 380 }
    },
  },
  // The same row with a draft waiting: the branch button beside the list
  // entry lights up, since the draft is what it carries.
  'input-bar-fork': {
    bg: '#f3f4f6',
    drive: async (b) => {
      for (const id of ['brief', 'fast', 'four-line']) b.runtime.setPresetPinned(id, true)
      b.runtime.setComposerHasDraft(true)
      await tick()
      return { view: 'conversation.input.left', width: 420, height: 96 }
    },
  },
  // The panel narrowed by a query: the box that did the narrowing sits above
  // the row, and only the matching quick input stays in it.
  'input-bar-search': {
    bg: '#f3f4f6',
    padTop: 420,
    drive: async (b) => {
      for (const id of ['brief', 'fast', 'four-line']) b.runtime.setPresetPinned(id, true)
      // The capture cannot hover, so the open form holds the panel visible.
      b.runtime.startNudgeDraft('bar')
      const first = b.runtime.getSnapshot().presets[0]
      b.runtime.setPresetQuery(first.label)
      await tick()
      return { view: 'conversation.input.left', width: 640, height: 560 }
    },
  },
  // Mid-press: the pill is part-filled from the left, the way a held press
  // looks a moment before it sends. The charge is an animation, so the still
  // writes the fill width into the markup itself.
  'input-bar-charge': {
    bg: '#f3f4f6',
    html: (inner) =>
      inner.replace('class="dsh-nudge-chip-fill"', 'class="dsh-nudge-chip-fill" style="width:62%"'),
    drive: async (b) => {
      for (const id of ['brief', 'fast', 'four-line']) b.runtime.setPresetPinned(id, true)
      await tick()
      return { view: 'conversation.input.left', width: 420, height: 96 }
    },
  },
  // Edit mode across both places: the panel's handles carry + / −, and the
  // composer row turns into draggable pills with a remove badge.
  'input-bar-panel-edit': {
    bg: '#f3f4f6',
    padTop: 420,
    drive: async (b) => {
      for (const id of ['brief', 'fast', 'four-line']) b.runtime.setPresetPinned(id, true)
      b.runtime.addPreset('整理成四行汇报', '按四行汇报：Goal / Done / Next / Needs you。')
      b.runtime.setNudgeEditing(true)
      await tick()
      return { view: 'conversation.input.left', width: 640, height: 560 }
    },
  },
  'annotation-popup': {
    bg: '#f6f7f9',
    drive: async (b) => {
      b.runtime.setQuick(true)
      b.sandbox.getSelection = () => ({
        rangeCount: 1,
        isCollapsed: false,
        toString: () => '这是被选中的原文内容',
        getRangeAt: () => ({
          commonAncestorContainer: { nodeType: 1, closest: () => null },
          getBoundingClientRect: () => ({ left: 120, top: 300, right: 420, bottom: 322, width: 300, height: 22 }),
        }),
      })
      b.runtime.captureSelection({ x: 400, y: 320 })
      await tick()
      return { view: 'shell.overlay', width: 720, height: 460 }
    },
  },
  'annotation-edit': {
    bg: '#f6f7f9',
    drive: async (b) => {
      b.runtime.setQuick(true)
      b.sandbox.getSelection = () => ({
        rangeCount: 1,
        isCollapsed: false,
        toString: () => '这是被选中的原文内容',
        getRangeAt: () => ({
          commonAncestorContainer: { nodeType: 1, closest: () => null },
          getBoundingClientRect: () => ({ left: 120, top: 300, right: 420, bottom: 322, width: 300, height: 22 }),
        }),
      })
      b.runtime.captureSelection()
      b.runtime.addAnnotation('第一版批注')
      const id = b.runtime.getSnapshot().annotations[0].id
      b.runtime.startEditAnnotation(id, { left: 120, top: 300, right: 420, bottom: 322, width: 300, height: 22 })
      b.runtime.setAnnotationNote('把这里改成直接说结论，把过程和取舍挪到后面。')
      await tick()
      return { view: 'shell.overlay', width: 720, height: 460 }
    },
  },
  // The tray holds one fixed height: rows scroll inside it, the guide line and
  // the actions keep their rows. Three notes and none look the same size.
  'annotation-tray': {
    bg: '#f6f7f9',
    drive: async (b) => {
      b.runtime.setQuick(true)
      const passages = ['这是被选中的第一段原文', '第二段要核对的结论', '第三段需要补一句出处']
      for (const passage of passages) {
        b.sandbox.getSelection = () => ({
          rangeCount: 1,
          isCollapsed: false,
          toString: () => passage,
          getRangeAt: () => ({
            commonAncestorContainer: { nodeType: 1, closest: () => null },
            getBoundingClientRect: () => ({ left: 120, top: 300, right: 420, bottom: 322, width: 300, height: 22 }),
          }),
        })
        b.runtime.captureSelection()
        b.runtime.addAnnotation(passage === '第二段要核对的结论' ? '这里补一个数据，别只给结论。' : '同意')
      }
      b.runtime.setAnnotationExpanded(true)
      b.runtime.dismissAnnotationDraft()
      await tick()
      return { view: 'shell.overlay', width: 520, height: 640 }
    },
  },
  'annotation-empty': {
    bg: '#f6f7f9',
    drive: async (b) => {
      b.runtime.setQuick(true)
      b.runtime.setAnnotationExpanded(true)
      await tick()
      return { view: 'shell.overlay', width: 520, height: 640 }
    },
  },
  'settings-panel': {
    bg: '#f6f7f9',
    storage: statsPreviewStorage,
    drive: async (b) => {
      // No shell settings route in the preview harness: the gear's fallback
      // paints the form inside the window, which is what gets captured.
      b.sandbox.document = { querySelector: () => null, querySelectorAll: () => [] }
      await b.runtime.openSettings()
      await tick()
      return { view: 'shell.overlay', width: 720, height: 640 }
    },
  },
}

function findView(booted, viewName) {
  const registration = booted.registrations.find((item) => item.entry.name === viewName)
  if (!registration) throw new Error(`slot "${viewName}" not registered; have: ${booted.registrations.map((r) => r.entry.name).join(', ')}`)
  return registration.Component
}

/** Wrap a serialized component tree in a standalone page. */
function pageHtml(inner, { width, height, background, dark, padTop = 24 }) {
  const themeVars = dark
    ? '--dsw-alias-bg-layer-1:#1b1c20;--dsw-alias-label-primary:#f2f3f5;--dsw-alias-label-secondary:#a9abb3;--dsw-alias-border-l1:rgba(255,255,255,.14);--dsw-alias-state-idle-primary:#8b8e98;'
    : '--dsw-alias-bg-layer-1:#ffffff;--dsw-alias-label-primary:#1a1a1e;--dsw-alias-label-secondary:#5b5d66;--dsw-alias-border-l1:rgba(24,24,28,.14);--dsw-alias-state-idle-primary:#8e9099;'
  const bg = dark ? '#0f1013' : background
  return `<!doctype html><html lang="zh-CN" data-dn-preview><head><meta charset="utf-8">
<style>
  html,body{margin:0}
  body{width:${width}px;height:${height}px;background:${bg};padding:${padTop}px 24px;box-sizing:border-box;
       font-family:"PingFang SC","Microsoft YaHei",system-ui,sans-serif;--dn-preview:1;${themeVars}}
  /* keep fixed-position plugin chrome visually centered inside the capture box */
  #dn-stage{position:relative;width:100%;height:100%}
  #dn-stage .dsh-nudge-card,#dn-stage .dsh-nudge-pill,#dn-stage .dsh-nudge-settings{
    position:relative !important;left:auto !important;top:auto !important;transform:none !important;margin:0 auto;
  }
  /* The popups really are position:fixed (they hang off a selection or a
     passage, not off the window), and the window clips its own children. Keep
     them floating over the staged card so the capture shows the real thing. */
  #dn-stage .dsh-nudge-popup{
    position:fixed !important;left:50% !important;top:50% !important;transform:translate(-50%,-50%) !important;margin:0;
  }
  /* neutralize entry animations so a single screenshot is the settled frame */
  *{animation:none !important;transition:none !important}
</style></head>
<body><div id="dn-stage">${inner}</div></body></html>`
}

/** Launch one headless browser to screenshot an HTML file to a PNG. */
function screenshot(browser, htmlPath, pngPath, width, height) {
  return new Promise((resolvePromise, reject) => {
    const args = [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      `--force-device-scale-factor=${SCALE}`,
      `--window-size=${width + 48},${height + 48}`,
      `--screenshot=${pngPath}`,
      `file://${htmlPath}`,
    ]
    const child = spawn(browser, args, { stdio: 'ignore' })
    const timer = setTimeout(() => child.kill('SIGKILL'), 30000)
    child.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      if (code === 0) resolvePromise()
      else reject(new Error(`browser exited ${code}`))
    })
  })
}

async function renderScene(name, { dark }) {
  const scene = SCENES[name]
  if (!scene) throw new Error(`unknown scene "${name}"`)
  const booted = await boot({
    ...(scene.storage ? { storage: scene.storage() } : {}),
    ...(scene.expanded === false ? { expanded: false } : {}),
    ...(scene.fetch ? { fetch: scene.fetch } : {}),
  })
  const { view, width, height } = await scene.drive(booted)
  const Component = findView(booted, view)
  const tree = Component()
  const inner = renderToHtml(tree) || '<p style="color:#999">（此场景无可见内容）</p>'
  // A scene may adjust the markup right before the capture: pressed states and
  // other CSS-driven looks cannot be reached by rendering alone.
  const shown = typeof scene.html === 'function' ? scene.html(inner) : inner
  const html = pageHtml(shown, { width, height, background: scene.bg, dark, padTop: scene.padTop })

  const suffix = dark ? '-dark' : ''
  const htmlPath = join(OUT_DIR, `${name}${suffix}.html`)
  const pngPath = join(OUT_DIR, `${name}${suffix}.png`)
  await writeFile(htmlPath, html, 'utf8')
  await screenshot(BROWSER, htmlPath, pngPath, width, height)
  return { name, pngPath, htmlPath }
}

// --- main ---------------------------------------------------------------

const argv = process.argv.slice(2)
const flags = new Set(argv.filter((a) => a.startsWith('--')))
const named = argv.filter((a) => !a.startsWith('--'))

if (flags.has('--list')) {
  console.log('scenes:', Object.keys(SCENES).join(', '))
  process.exit(0)
}

/** The first candidate that actually exists on this machine. */
async function pickBrowser() {
  for (const candidate of BROWSER_CANDIDATES) {
    try {
      await access(candidate)
      return candidate
    } catch {}
  }
  return null
}

const BROWSER = await pickBrowser()
if (!BROWSER) {
  console.error('No browser found. Set PREVIEW_BROWSER to a Chrome/Chromium/Brave binary.')
  process.exit(2)
}

await mkdir(OUT_DIR, { recursive: true })

const wanted = flags.has('--all') ? Object.keys(SCENES) : named.length ? named : ['card-idle']
const darks = flags.has('--all') || flags.has('--dark') ? [false, true] : [flags.has('--dark') ? true : false]

let failed = 0
for (const name of wanted) {
  if (!SCENES[name]) {
    console.error(`unknown scene "${name}" (try --list)`)
    failed += 1
    continue
  }
  for (const dark of darks) {
    try {
      const { pngPath } = await renderScene(name, { dark })
      console.log(`✓ ${name}${dark ? ' (dark)' : ''} -> ${pngPath}`)
    } catch (error) {
      failed += 1
      console.error(`✗ ${name}${dark ? ' (dark)' : ''}: ${error.message}`)
    }
  }
}
process.exit(failed === 0 ? 0 : 1)
