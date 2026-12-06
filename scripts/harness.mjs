/**
 * Shared client-half harness: load the shipped `client.js` bundle in a VM with
 * a stubbed module loader (React + Client context) and return the debug runtime
 * the bundle exposes. Used by both the check script and the preview script so
 * both drive the *same* code path the rendered controls use.
 *
 * Not an entry point on its own — import it from scripts/check-client.mjs or
 * scripts/preview.mjs.
 */
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

export const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export const tick = () => sleep(20)

/**
 * Poll `predicate` until it returns a truthy value, then return true; false
 * when the timeout expires.
 *
 * The client's own delays — the selection debounce, the settle delay, the
 * mirror burst — are part of what the checks verify, so they keep real timers
 * and poll for the outcome instead of assuming one fixed sleep is enough on
 * every machine. A predicate that throws counts as "not yet": the state it
 * reads may not exist until the boot finishes.
 */
export async function waitFor(predicate, options = {}) {
  const timeout = options.timeout ?? 2000
  const step = options.step ?? 10
  const deadline = Date.now() + timeout
  for (;;) {
    let value
    try {
      value = predicate()
    } catch {
      value = false
    }
    if (value) return true
    const left = deadline - Date.now()
    if (left <= 0) return false
    await sleep(Math.min(step, left))
  }
}

/** Depth-first search for one rendered element by CSS class. */
export function findByClass(node, className) {
  if (!node || typeof node !== 'object') return null
  const classes = node.props && typeof node.props.className === 'string' ? node.props.className.split(/\s+/) : []
  if (classes.includes(className)) return node
  for (const child of node.children ?? []) {
    const hit = findByClass(child, className)
    if (hit) return hit
  }
  return null
}

/** Collect every rendered element carrying a CSS class. */
export function findAllByClass(node, className, out = []) {
  if (!node || typeof node !== 'object') return out
  const classes = node.props && typeof node.props.className === 'string' ? node.props.className.split(/\s+/) : []
  if (classes.includes(className)) out.push(node)
  for (const child of node.children ?? []) findAllByClass(child, className, out)
  return out
}

/** The first rendered element whose prop equals a value. */
export function findByProp(node, key, value) {
  if (!node || typeof node !== 'object') return null
  if (node.props && node.props[key] === value) return node
  for (const child of node.children ?? []) {
    const hit = findByProp(child, key, value)
    if (hit) return hit
  }
  return null
}

/** One observable store stub (getSnapshot/subscribe), like a Client store. */
export function observable(initial) {
  const listeners = new Set()
  return {
    value: initial,
    getSnapshot() {
      return this.value
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    set(next) {
      this.value = next
      for (const listener of [...listeners]) listener()
    },
  }
}

/**
 * One synthetic pointer event.
 *
 * `dragNode` is the node the press is delivered to. A drag paints the window
 * position onto that node's `style` and commits to the store on drop, so a
 * check reads the painted value from the same object it handed in.
 */
export function pointerAt(clientX, clientY, target, dragNode) {
  return {
    button: 0,
    pointerId: 7,
    clientX,
    clientY,
    preventDefault() {},
    target: target ?? { closest: () => null },
    currentTarget: dragNode ?? { setPointerCapture() {}, style: {}, closest: () => null },
  }
}

/** SVG presentation attributes React spells in camelCase. */
const SVG_CAMEL_ATTRS = new Map([
  ['strokeWidth', 'stroke-width'],
  ['strokeLinecap', 'stroke-linecap'],
  ['strokeLinejoin', 'stroke-linejoin'],
  ['vectorEffect', 'vector-effect'],
  ['stopColor', 'stop-color'],
  ['stopOpacity', 'stop-opacity'],
])

/** A minimal React stub: the factory only reads createElement and hooks. */
export const ReactStub = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  Fragment: 'Fragment',
  useRef: (initial) => ({ current: initial }),
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {},
  useSyncExternalStore: (subscribe, getSnapshot) => getSnapshot(),
}

/** A localStorage stub. */
export function storageStub() {
  const data = new Map()
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
  }
}

/**
 * Boot one bundle instance.
 *
 * Every launch paints the collapsed pill, but almost every check drives the
 * card, so the boot opens it through the window's own click path by default.
 * A check about the launch itself passes `expanded: false` and sees the pill.
 * @param options - `{ bindings, promptResult, language, innerWidth, innerHeight, chunks, expanded }`.
 * @returns the sandbox handles used by the checks and the preview renderer.
 */
export async function boot(options = {}) {
  const calls = { prompt: [], released: [], fork: [], openSession: [] }
  const injects = []
  const registrations = []
  const effects = []
  const sessionsList = observable({ ids: [], byId: {} })
  const statusMap = observable(new Map())
  const remoteSession = {
    prompt(request, signal) {
      calls.prompt.push({ request, signal })
      return Promise.resolve(options.promptResult ?? { ok: true, value: { accepted: true } })
    },
  }
  const binds = options.bindings ?? {}
  const services = {
    sessions: {
      list: sessionsList,
      binding: (id) => (binds[id] ? { eventSource: binds[id] } : undefined),
      // The shell's branch path: the child id defaults to F1 and a check can
      // force a refusal with `forkError`.
      fork: (request) => {
        calls.fork.push(request)
        if (options.forkError) return Promise.reject(options.forkError)
        return Promise.resolve(options.forkId ?? 'F1')
      },
    },
    uiSession: { sessionStatus: statusMap },
    'remote.session': remoteSession,
    remote: { session: remoteSession },
    // The shell's draft-attachment face: encode what the composer holds. A
    // check can force an encode failure to exercise the text-only fallback.
    conversation: {
      serializeDraftAttachments: async (ids) => {
        if (options.attachmentsFail === true) throw new Error('attachment unavailable')
        return {
          attachments: ids.map((id) =>
            id.startsWith('file-')
              ? { type: 'file', receiptId: `receipt-${id}` }
              : {
                  type: 'image',
                  mediaType: 'image/png',
                  data: `data:${id}`,
                  name: `${id}.png`,
                },
          ),
        }
      },
      releaseDraftAttachment: (id) => {
        calls.released.push(id)
      },
    },
    uiWorkspace: {
      openSession: (id) => {
        calls.openSession.push(id)
      },
    },
    locale: undefined,
    shortcuts: options.shortcuts,
  }
  const ctx = {
    get: (name) => services[name],
    effect(fn, label) {
      const dispose = fn()
      effects.push({ label, dispose })
      return () => {
        if (typeof dispose === 'function') dispose()
      }
    },
    slots: {
      inject(name, callback) {
        injects.push(name)
        return callback()
      },
      register(entry, Component) {
        registrations.push({ entry, Component })
        return () => {
          const index = registrations.findIndex((item) => item.Component === Component)
          if (index >= 0) registrations.splice(index, 1)
        }
      },
    },
  }

  const localStorage = options.storage ?? storageStub()
  /**
   * Document listeners are recorded instead of dropped, so the checks can
   * dispatch the same capture-phase events a browser would (Ctrl+C on an open
   * card, a settled selection) without a DOM implementation.
   */
  const docListeners = new Map()
  /**
   * Window listeners are recorded too: scroll is where the card decides whether
   * a selection is still in progress, and checks need to dispatch it the same
   * way a browser does.
   */
  const winListeners = new Map()
  /**
   * Mutation observers, when a check asks for them: the bundle then watches the
   * transcript exactly as it does in the browser, and the check drives one
   * record batch by calling the callback itself.
   */
  const observers = []
  const documentStub = {
    querySelector: () => null,
    querySelectorAll: () => [],
    activeElement: null,
    addEventListener(type, fn) {
      if (typeof fn !== 'function') return
      if (!docListeners.has(type)) docListeners.set(type, new Set())
      docListeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn)
    },
  }
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    Date,
    Math,
    Intl,
    JSON,
    Promise,
    AbortController,
    navigator: { language: options.language ?? 'zh-CN' },
    document: documentStub,
    localStorage,
    innerWidth: options.innerWidth ?? 1440,
    innerHeight: options.innerHeight ?? 900,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    addEventListener(type, fn) {
      if (typeof fn !== 'function') return
      if (!winListeners.has(type)) winListeners.set(type, new Set())
      winListeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn)
    },
  }
  // Only when a check supplies one: the bundle then mirrors its settings to the
  // Host half and adopts the durable record on boot, exactly as in the browser.
  if (typeof options.fetch === 'function') sandbox.fetch = options.fetch
  sandbox.window = sandbox
  // Only when a check asks for it: a MutationObserver whose callbacks the check
  // fires itself with `mutate()`, standing in for the shell changing the page.
  if (options.observer === true) {
    sandbox.MutationObserver = class MutationObserver {
      constructor(callback) {
        this.callback = callback
        observers.push(this)
      }
      observe() {}
      disconnect() {
        const index = observers.indexOf(this)
        if (index >= 0) observers.splice(index, 1)
      }
    }
  }
  // Only when a check asks for it: the CSS Custom Highlight API the annotation
  // marks are painted with. Without the registry the bundle's repaint returns
  // early, exactly as it does in a browser that has no such API.
  if (options.highlights === true) {
    sandbox.CSS = { highlights: new Map() }
    sandbox.Highlight = class Highlight {
      constructor(...ranges) {
        this.ranges = ranges
      }
      // The real Highlight is set-like: it has a size and iterates its ranges.
      get size() {
        return this.ranges.length
      }
      [Symbol.iterator]() {
        return this.ranges[Symbol.iterator]()
      }
    }
  }
  /**
   * Package-local chunks (`require.async('./client.<name>.js')`) are fetched from
   * the repository, next to the bundle, and registered exactly as the browser
   * loader registers them: by their own `__ModuleLoader__.load({ chunk })` call.
   */
  const chunks = new Map()
  const requireStub = (id) => {
    if (id === 'react') return ReactStub
    throw new Error(`unexpected require: ${id}`)
  }
  requireStub.async = async (spec) => {
    // `{ chunks: false }` models an install copy shipped without the chunk file.
    if (options.chunks === false) throw new Error('chunk loader disabled')
    if (!spec.startsWith('./')) throw new Error(`unexpected require.async: ${spec}`)
    const fileName = spec.slice(2)
    const loaded = chunks.get(fileName)
    if (loaded !== undefined) return loaded
    const chunkSource = await readFile(new URL(`../${fileName}`, import.meta.url), 'utf8')
    vm.runInContext(chunkSource, sandbox, { filename: fileName })
    const registered = chunks.get(fileName)
    if (registered === undefined) throw new Error(`chunk ${fileName} registered nothing`)
    return registered
  }
  sandbox.__ModuleLoader__ = {
    load(definition) {
      const exported = definition.factory(requireStub)
      if (typeof definition.chunk === 'string') chunks.set(definition.chunk, exported)
      else sandbox.__module = exported
    },
  }
  vm.createContext(sandbox)
  vm.runInContext(source, sandbox, { filename: 'client.js' })
  sandbox.__module.apply(ctx)
  if (options.expanded !== false) {
    // Opening the card writes the window geometry; a check about the launch
    // itself must still see the storage the launch wrote, so put it back.
    const before = localStorage.getItem('dsh-nudge:ui')
    sandbox.__dshNudge?.setCollapsed(false)
    if (before === null) localStorage.removeItem('dsh-nudge:ui')
    else localStorage.setItem('dsh-nudge:ui', before)
  }
  /** Fire one recorded document listener pass, like a capture-phase browser event. */
  const dispatch = (type, event) => {
    let handled = false
    for (const fn of [...(docListeners.get(type) ?? [])]) {
      handled = true
      fn(event ?? {})
    }
    return handled
  }
  /** Deliver one batch of page mutations to every live observer. */
  const mutate = (records = []) => {
    for (const observer of [...observers]) observer.callback(records, observer)
    return observers.length
  }
  /** Fire one recorded window listener pass, like a capture-phase browser event. */
  const dispatchWindow = (type, event) => {
    let handled = false
    for (const fn of [...(winListeners.get(type) ?? [])]) {
      handled = true
      fn(event ?? {})
    }
    return handled
  }
  return {
    sandbox,
    runtime: sandbox.__dshNudge,
    dispatch,
    dispatchWindow,
    mutate,
    document: documentStub,
    docListeners,
    winListeners,
    observers,
    calls,
    injects,
    registrations,
    effects,
    sessionsList,
    statusMap,
    localStorage,
  }
}

// --- JSX-tree -> HTML serialization (for the preview renderer) -----------

const VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'source'])
const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }
const escapeHtml = (value) => String(value).replace(/[&<>"]/g, (ch) => HTML_ESCAPES[ch])

/** Flatten nested children arrays into a single list. */
function flattenChildren(children) {
  const out = []
  for (const child of children ?? []) {
    if (Array.isArray(child)) out.push(...flattenChildren(child))
    else out.push(child)
  }
  return out
}

/**
 * Serialize a React-stub element tree to an HTML string.
 * - string/number children become text (escaped)
 * - `style` objects become inline styles
 * - className passes through
 * - function/event props are dropped
 * Nested function components are rendered one level at a time instead of being
 * flattened to a bare <div>, so the preview shows what the component renders.
 * Unknown element types render as <div>.
 */
export function renderToHtml(node) {
  if (node == null || node === false || node === true) return ''
  if (typeof node === 'string' || typeof node === 'number') return escapeHtml(node)
  if (Array.isArray(node)) return node.map(renderToHtml).join('')
  if (typeof node !== 'object') return ''

  const { type, props, children } = node
  if (type === 'Fragment' || type == null) return flattenChildren(children).map(renderToHtml).join('')
  if (typeof type === 'function') {
    const rendered = type({ ...(props ?? {}), children: flattenChildren(children) })
    return renderToHtml(rendered === undefined ? null : rendered)
  }

  const tag = typeof type === 'string' ? type : 'div'
  const attrs = []
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue
    if (typeof value === 'function' || key === 'children' || key === 'key' || key === 'ref') continue
    if (key === 'style' && typeof value === 'object') {
      const css = Object.entries(value)
        .map(([k, v]) => `${k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())}:${v}`)
        .join(';')
      attrs.push(`style="${escapeHtml(css)}"`)
    } else if (key === 'className') {
      attrs.push(`class="${escapeHtml(value)}"`)
    } else if (key === 'dangerouslySetInnerHTML' && value?.__html) {
      // handled below
    } else if (SVG_CAMEL_ATTRS.has(key)) {
      attrs.push(`${SVG_CAMEL_ATTRS.get(key)}="${escapeHtml(value)}"`)
    } else if (typeof value !== 'object') {
      attrs.push(`${key}="${escapeHtml(value)}"`)
    }
  }
  const attrText = attrs.length ? ' ' + attrs.join(' ') : ''

  // A textarea's content is its text, not its value attribute: a browser
  // ignores `value="…"` on it, so a filled field would preview as an empty box.
  if (tag === 'textarea' && typeof props?.value === 'string') {
    return `<textarea${attrText}>${escapeHtml(props.value)}</textarea>`
  }
  if (props?.dangerouslySetInnerHTML?.__html) {
    return `<${tag}${attrText}>${props.dangerouslySetInnerHTML.__html}</${tag}>`
  }
  if (VOID_TAGS.has(tag)) return `<${tag}${attrText}>`
  const inner = flattenChildren(children).map(renderToHtml).join('')
  return `<${tag}${attrText}>${inner}</${tag}>`
}
