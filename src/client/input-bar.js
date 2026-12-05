/**
 * The prompts on the composer's own left row.
 *
 * Pinned prompts render as pills of fixed width: the name is centred and the
 * pill keeps room on both sides for the two ends. At rest that room is empty;
 * hovering (or focusing) fades two small icons into it. The left half writes
 * the prompt into the draft, the right half appends it and sends. The pill
 * never changes size, so nothing on the row moves.
 *
 * The row ends with one list button. It opens a panel listing every quick
 * input — pinned or not — and each row in it carries the same two ends: the
 * label writes the prompt into the draft, the arrow on its right appends and
 * sends. The panel opens on hover or on focus, so a click opens it too, and
 * Escape hands the focus back.
 *
 * Built into `client.js` by `scripts/build.mjs`; edit this file, not the bundle.
 */
import { React, h } from './react.js'

    /** How many pinned prompts the row shows before the rest live in the panel. */
    const MAX_BAR_PROMPTS = 4

    /**
     * Style for the row. It rides the entry itself: the row lives in the
     * shell's input row, outside the window's own stylesheet.
     */
    const INPUT_BAR_CSS = `
.dsh-nudge-input-bar{display:inline-flex;align-items:center;gap:8px;min-width:0}
/* Fixed width: the side room is reserved at rest, so hovering only reveals. */
.dsh-nudge-bar-item{position:relative;display:inline-flex;align-items:center;justify-content:center;min-width:0;max-width:14em;height:24px;padding:0 26px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));border-radius:999px}
.dsh-nudge-bar-item:hover,.dsh-nudge-bar-item:focus-within{border-color:var(--dsw-alias-border-l2,rgba(127,127,127,.38))}
.dsh-nudge-bar-chip{min-width:0;max-width:4.6em;padding:0;border:0;background:transparent;color:var(--dsw-alias-label-secondary,#5a5a66);font:inherit;font-size:12px;line-height:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:color 120ms ease}
.dsh-nudge-bar-item:hover .dsh-nudge-bar-chip,.dsh-nudge-bar-item:focus-within .dsh-nudge-bar-chip{color:var(--dsw-alias-label-primary,#1a1a1a)}
.dsh-nudge-bar-side{position:absolute;top:1px;bottom:1px;width:calc(50% - 1px);padding:0;border:0;border-radius:999px;background:transparent;-webkit-appearance:none;appearance:none;cursor:pointer;transition:background 110ms ease}
.dsh-nudge-bar-side.l{left:1px}
.dsh-nudge-bar-side.r{right:1px}
.dsh-nudge-bar-side:hover{background:var(--dn-hover,rgba(127,127,127,.12))}
.dsh-nudge-bar-side:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#5686fe);outline-offset:-1px}
/* The two icons live in the reserved room and only fade in. */
.dsh-nudge-bar-ico{position:absolute;top:50%;margin-top:-6px;width:12px;height:12px;color:var(--dsw-alias-label-secondary,#5a5a66);opacity:0;transform:scale(.7);pointer-events:none;transition:opacity 110ms ease,transform 150ms cubic-bezier(.16,1,.3,1)}
.dsh-nudge-bar-ico.l{left:8px}
.dsh-nudge-bar-ico.r{right:8px}
.dsh-nudge-bar-item:hover .dsh-nudge-bar-ico,.dsh-nudge-bar-item:focus-within .dsh-nudge-bar-ico{opacity:1;transform:none}
/* The all-prompts entry: one square list button at the end of the row. */
.dsh-nudge-bar-all{position:relative;display:inline-flex}
.dsh-nudge-bar-all-btn{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary,#5a5a66);cursor:pointer;transition:background 110ms ease,color 110ms ease,border-color 110ms ease}
.dsh-nudge-bar-all:hover .dsh-nudge-bar-all-btn,.dsh-nudge-bar-all:focus-within .dsh-nudge-bar-all-btn{background:var(--dn-hover,rgba(127,127,127,.12));border-color:var(--dsw-alias-border-l2,rgba(127,127,127,.38));color:var(--dsw-alias-label-primary,#1a1a1a)}
.dsh-nudge-bar-all-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#5686fe);outline-offset:-1px}
.dsh-nudge-bar-all .dsh-nudge-bar-all-menu{display:none}
.dsh-nudge-bar-all:hover .dsh-nudge-bar-all-menu,.dsh-nudge-bar-all:focus-within .dsh-nudge-bar-all-menu{display:flex}
.dsh-nudge-bar-all-menu{position:absolute;right:0;bottom:calc(100% + 6px);z-index:60;flex-direction:column;min-width:184px;max-width:260px;max-height:264px;overflow:auto;padding:4px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));border-radius:10px;background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 10px 30px rgba(0,0,0,.16)}
.dsh-nudge-bar-all-row{display:flex;align-items:center;height:28px;border-radius:6px}
.dsh-nudge-bar-all-row:hover,.dsh-nudge-bar-all-row:focus-within{background:var(--dn-hover,rgba(127,127,127,.12))}
.dsh-nudge-bar-all-pick{flex:1;min-width:0;height:28px;padding:0 8px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary,#1a1a1a);font:inherit;font-size:12px;line-height:1;text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer}
.dsh-nudge-bar-all-pick:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#5686fe);outline-offset:-1px}
/* The send arrow is the row's right half: it fades in with the row. */
.dsh-nudge-bar-all-send{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;margin-right:2px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#5a5a66);cursor:pointer;opacity:0;transition:opacity 110ms ease,background 110ms ease,color 110ms ease}
.dsh-nudge-bar-all-row:hover .dsh-nudge-bar-all-send,.dsh-nudge-bar-all-row:focus-within .dsh-nudge-bar-all-send{opacity:1}
.dsh-nudge-bar-all-send:hover{background:rgba(127,127,127,.16);color:var(--dsw-alias-label-primary,#1a1a1a)}
.dsh-nudge-bar-all-send:focus-visible{opacity:1;outline:2px solid var(--dsw-alias-brand-primary,#5686fe);outline-offset:-1px}
`

    /** One 12px stroke glyph. */
    const glyph = (className, d) =>
      h(
        'svg',
        {
          className,
          viewBox: '0 0 12 12',
          width: 12,
          height: 12,
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': 1.6,
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
          'aria-hidden': 'true',
        },
        h('path', { d }),
      )

    /** Glyph paths: the list mark and the two ends of a row. */
    const LIST_ICON = 'M2 3h8M2 6h8M2 9h8'
    const INSERT_ICON = 'M6 2.5v7M2.5 6h7'
    const SEND_ICON = 'M6 9.5V2.5M2.8 5.6 6 2.4l3.2 3.2'

    /**
     * The prompts on the composer's own left row. The left half of a pill
     * appends the prompt to the draft on a new line; the right half appends it
     * and sends the draft as it stands. The row never sends on its own — that
     * needs the explicit press — and never moves the window.
     *
     * The list button at the end opens the full list: every quick input, in
     * settings order, each row writing on its label and sending on its arrow.
     * @param runtime - the window runtime.
     * @returns the slot component.
     */
    function makeInputBar(runtime) {
      const useSyncExternalStore =
        React.useSyncExternalStore ??
        function useSyncExternalStoreFallback(subscribe, getSnapshot) {
          return getSnapshot()
        }
      return function NudgeInputBar() {
        const state = useSyncExternalStore(runtime.subscribe, runtime.getSnapshot, runtime.getSnapshot)
        const presets = Array.isArray(state.presets) ? state.presets : []
        if (presets.length === 0) return null
        const pinned = presets.filter((preset) => preset.pinned === true)
        const shown = pinned.slice(0, MAX_BAR_PROMPTS)
        // Keeping the press from moving focus keeps the caret and the native
        // selection in the composer while the click lands.
        const keepFocus = (event) => {
          if (event && typeof event.preventDefault === 'function') event.preventDefault()
        }
        // Both ends are buttons laid over the pill; the icons inside them are
        // only decoration, so the click always lands on a half.
        const side = (preset, className, label, d, onClick) =>
          h(
            'button',
            {
              type: 'button',
              className: `dsh-nudge-bar-side ${className}`,
              'aria-label': `${label}：${preset.label}`,
              onMouseDown: keepFocus,
              onClick,
            },
            glyph(`dsh-nudge-bar-ico ${className.startsWith('l') ? 'l' : 'r'}`, d),
          )
        const chip = (preset) =>
          h(
            'span',
            { key: preset.id, className: 'dsh-nudge-bar-item', title: `${preset.label}\n${preset.text}` },
            h('span', { className: 'dsh-nudge-bar-chip' }, preset.label),
            side(preset, 'l dsh-nudge-bar-insert', runtime.text('insert'), INSERT_ICON, () =>
              runtime.insertPreset(preset.id),
            ),
            side(preset, 'r dsh-nudge-bar-send', runtime.text('sendPrompt'), SEND_ICON, () =>
              runtime.sendDraft(preset.id),
            ),
          )
        // Selecting a row drops the focus the panel opened on, so the panel
        // closes once the pointer leaves the row.
        const pick = (preset, event) => {
          event?.currentTarget?.blur?.()
          runtime.insertPreset(preset.id)
        }
        const fire = (preset, event) => {
          event?.currentTarget?.blur?.()
          runtime.sendDraft(preset.id)
        }
        // Arrow keys walk the panel; Enter and Space are the buttons' own.
        /** @returns {any} */
        const focusedNode = () => (typeof document !== 'undefined' ? document.activeElement : null)
        const walk = (event) => {
          const key = event?.key
          if (key === 'Escape') {
            focusedNode()?.blur?.()
            return
          }
          if (key !== 'ArrowDown' && key !== 'ArrowUp') return
          event.preventDefault?.()
          const menu = event.currentTarget
          /** @type {any[]} */
          const picks =
            menu && typeof menu.querySelectorAll === 'function'
              ? Array.from(menu.querySelectorAll('.dsh-nudge-bar-all-pick'))
              : []
          if (picks.length === 0) return
          const current = picks.indexOf(focusedNode())
          const step = key === 'ArrowDown' ? 1 : -1
          const next = current < 0 ? (step > 0 ? 0 : picks.length - 1) : (current + step + picks.length) % picks.length
          picks[next]?.focus?.()
        }
        const row = (preset) =>
          h(
            'div',
            { key: preset.id, className: 'dsh-nudge-bar-all-row', role: 'none' },
            h(
              'button',
              {
                type: 'button',
                role: 'menuitem',
                className: 'dsh-nudge-bar-all-pick',
                title: preset.text,
                'aria-label': `${runtime.text('insert')}：${preset.label}`,
                onClick: (event) => pick(preset, event),
              },
              preset.label,
            ),
            h(
              'button',
              {
                type: 'button',
                role: 'menuitem',
                className: 'dsh-nudge-bar-all-send',
                title: runtime.text('sendPrompt'),
                'aria-label': `${runtime.text('sendPrompt')}：${preset.label}`,
                onClick: (event) => fire(preset, event),
              },
              glyph('dsh-nudge-bar-all-send-ico', SEND_ICON),
            ),
          )
        return h(
          'div',
          { className: 'dsh-nudge-input-bar' },
          h('style', { key: 'dsh-nudge-bar-css' }, INPUT_BAR_CSS),
          ...shown.map(chip),
          h(
            'span',
            { key: 'all', className: 'dsh-nudge-bar-all' },
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-nudge-bar-all-btn',
                'aria-haspopup': 'menu',
                'aria-label': runtime.text('allPrompts'),
                title: runtime.text('allPrompts'),
                onMouseDown: keepFocus,
              },
              glyph('dsh-nudge-bar-all-ico', LIST_ICON),
            ),
            h(
              'div',
              { className: 'dsh-nudge-bar-all-menu', role: 'menu', 'aria-label': runtime.text('allPrompts'), onKeyDown: walk },
              ...presets.map(row),
            ),
          ),
        )
      }
    }

export { makeInputBar, MAX_BAR_PROMPTS }
