/**
 * The pinned prompts on the composer's own left row.
 *
 * A slot entry that renders each pinned prompt as one pill of fixed width: the
 * name is centred and the pill keeps room on both sides for the two ends. At
 * rest that room is empty; hovering (or focusing) fades two small icons into
 * it and names each end by tinting the half under the pointer. The left half
 * writes the prompt into the draft, the right half appends it and sends. The
 * pill never changes size, so nothing on the row moves.
 *
 * Built into `client.js` by `scripts/build.mjs`; edit this file, not the bundle.
 */
import { React, h } from './react.js'

    /** How many pinned prompts the bar shows before it folds the rest. */
    const MAX_BAR_PROMPTS = 4

    /**
     * Style for the pinned prompts. It rides the entry itself: the bar lives in
     * the shell's input row, outside the window's own stylesheet.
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
.dsh-nudge-bar-more{position:relative;display:inline-flex}
.dsh-nudge-bar-more .dsh-nudge-bar-chip{height:24px;padding:0 10px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));border-radius:999px;cursor:pointer}
.dsh-nudge-bar-more .dsh-nudge-bar-chip:hover{background:var(--dn-hover,rgba(127,127,127,.12));color:var(--dsw-alias-label-primary,#1a1a1a)}
.dsh-nudge-bar-more .dsh-nudge-bar-menu{display:none}
.dsh-nudge-bar-more:hover .dsh-nudge-bar-menu,.dsh-nudge-bar-more:focus-within .dsh-nudge-bar-menu{display:flex}
.dsh-nudge-bar-menu{position:absolute;left:0;bottom:calc(100% + 6px);z-index:60;flex-direction:column;min-width:132px;max-height:240px;overflow:auto;padding:4px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));border-radius:10px;background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 10px 30px rgba(0,0,0,.16)}
.dsh-nudge-bar-menu-item{height:28px;padding:0 8px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary,#1a1a1a);font:inherit;font-size:12px;line-height:1;text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer}
.dsh-nudge-bar-menu-item:hover{background:var(--dn-hover,rgba(127,127,127,.12))}
`

    /** One 12px stroke glyph, drawn in the pill's reserved room. */
    const icon = (side, d) =>
      h(
        'svg',
        {
          className: `dsh-nudge-bar-ico ${side}`,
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

    /**
     * Pinned prompts on the composer's own left row. The left half of a pill
     * appends the prompt to the draft on a new line; the right half appends it
     * and sends the draft as it stands. The bar never sends on its own — that
     * needs the explicit press — and never moves the window.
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
        const pinned = presets.filter((preset) => preset.pinned === true)
        if (pinned.length === 0) return null
        const shown = pinned.slice(0, MAX_BAR_PROMPTS)
        const rest = pinned.slice(MAX_BAR_PROMPTS)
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
            icon(className.startsWith('l') ? 'l' : 'r', d),
          )
        const chip = (preset) =>
          h(
            'span',
            { key: preset.id, className: 'dsh-nudge-bar-item', title: `${preset.label}\n${preset.text}` },
            h('span', { className: 'dsh-nudge-bar-chip' }, preset.label),
            side(preset, 'l dsh-nudge-bar-insert', runtime.text('insert'), 'M6 2.5v7M2.5 6h7', () =>
              runtime.insertPreset(preset.id),
            ),
            side(preset, 'r dsh-nudge-bar-send', runtime.text('sendPrompt'), 'M6 9.5V2.5M2.8 5.6 6 2.4l3.2 3.2', () =>
              runtime.sendDraft(preset.id),
            ),
          )
        return h(
          'div',
          { className: 'dsh-nudge-input-bar' },
          h('style', { key: 'dsh-nudge-bar-css' }, INPUT_BAR_CSS),
          ...shown.map(chip),
          rest.length === 0
            ? null
            : h(
                'span',
                { key: 'more', className: 'dsh-nudge-bar-more' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-nudge-bar-chip',
                    'aria-haspopup': 'menu',
                    'aria-label': runtime.text('morePrompts'),
                    onMouseDown: keepFocus,
                  },
                  runtime.text('morePrompts'),
                ),
                h(
                  'div',
                  { className: 'dsh-nudge-bar-menu', role: 'menu' },
                  ...rest.map((preset) =>
                    h(
                      'button',
                      {
                        key: preset.id,
                        type: 'button',
                        role: 'menuitem',
                        className: 'dsh-nudge-bar-menu-item',
                        title: preset.text,
                        onClick: () => runtime.insertPreset(preset.id),
                      },
                      preset.label,
                    ),
                  ),
                ),
              ),
        )
      }
    }

export { makeInputBar, MAX_BAR_PROMPTS }
