/**
 * The prompts on the composer's own left row.
 *
 * Pinned prompts render as pills of fixed width: the name is centred and the
 * pill keeps room on both sides for the two ends. At rest that room is empty;
 * hovering (or focusing) fades two small icons into it. The left half writes
 * the prompt into the draft, the right half appends it and sends. The pill
 * never changes size, so nothing on the row moves.
 *
 * The row ends with one list button. Its panel is the window's own quick-input
 * row, lifted here: every quick input as a chip with the same two halves, the
 * add chip, and the edit chip that turns the row into drag handles. The list
 * is the same list, so the panel adds, edits and reorders it in place. The
 * panel opens on hover or on focus; an open form or the edit mode keeps it
 * open once the pointer leaves, and Escape hands the focus back.
 *
 * Built into `client.js` by `scripts/build.mjs`; edit this file, not the bundle.
 */
import { React, h } from './react.js'
import { CHIP_CSS, varsRule } from './css.js'
import { MAX_BAR_PROMPTS } from './constants.js'
import { ChipRow, chipPress, useChipRow } from './view-chips.js'
import { quickInputForm } from './view-parts.js'


    /**
     * Style for the row. It rides the entry itself: the row lives in the
     * shell's input row, outside the window's own stylesheet, so the panel
     * brings the window's chip sheet with it.
     */
    const INPUT_BAR_CSS = `
.dsh-nudge-input-bar{position:relative;display:inline-flex;align-items:center;gap:8px;min-width:0}
/* One pill per pinned prompt: a click writes it into the box, a hold sends. */
.dsh-nudge-bar-item{box-sizing:content-box;position:relative;display:inline-flex;align-items:center;justify-content:center;min-width:0;max-width:14em;height:24px;padding:0 12px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));border-radius:999px;background:transparent;overflow:hidden;-webkit-appearance:none;appearance:none;font:inherit;cursor:pointer;transition:border-color 110ms ease}
.dsh-nudge-bar-item:hover,.dsh-nudge-bar-item:focus-within{border-color:var(--dsw-alias-border-l2,rgba(127,127,127,.38))}
.dsh-nudge-bar-item:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#5686fe);outline-offset:-1px}
/* Edit mode on the row: the pills drag, and each carries its remove badge. */
.dsh-nudge-input-bar-editing .dsh-nudge-bar-item{cursor:grab;touch-action:none;user-select:none;overflow:visible}
.dsh-nudge-bar-item.dragging{cursor:grabbing;z-index:3;border-color:var(--dsw-alias-border-l2,rgba(127,127,127,.38));background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 8px 18px -8px rgba(15,23,42,.5)}
.dsh-nudge-bar-badge{position:absolute;top:-6px;right:-6px;z-index:3;display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;padding:0;border:1px solid var(--dsw-alias-brand-primary,#5686fe);border-radius:50%;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-brand-primary,#5686fe);font:inherit;font-size:11px;line-height:1;cursor:pointer}
.dsh-nudge-bar-badge:hover{background:color-mix(in srgb,var(--dsw-alias-brand-primary,#5686fe) 14%,transparent)}
.dsh-nudge-bar-badge:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#5686fe);outline-offset:1px}
/* The panel is wider than the rows that feed it, so its names show in full
   and only an unusually long one still ellipsizes. */
.dsh-nudge-bar-all-menu .dsh-nudge-chip-pill .dsh-nudge-chip-label{max-width:12em}
.dsh-nudge-bar-chip{position:relative;z-index:1;min-width:0;max-width:4.6em;padding:0;border:0;background:transparent;color:var(--dsw-alias-label-secondary,#5a5a66);font:inherit;font-size:12px;line-height:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:color 120ms ease}
.dsh-nudge-bar-item:hover .dsh-nudge-bar-chip,.dsh-nudge-bar-item:focus-within .dsh-nudge-bar-chip{color:var(--dsw-alias-label-primary,#1a1a1a)}
/* The all-prompts entry: one square list button at the end of the row. */
.dsh-nudge-bar-all{position:relative;display:inline-flex}
/* The menu floats 8px above the button; this strip keeps the pointer inside
   the hover area while it crosses that gap. */
.dsh-nudge-bar-all::after{content:'';position:absolute;left:0;right:0;bottom:100%;height:8px;z-index:59}
.dsh-nudge-bar-all-btn{display:inline-flex;align-items:center;justify-content:center;width:38px;height:24px;padding:0;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary,#5a5a66);cursor:pointer;transition:background 110ms ease,color 110ms ease,border-color 110ms ease}
.dsh-nudge-bar-all:hover .dsh-nudge-bar-all-btn,.dsh-nudge-bar-all:focus-within .dsh-nudge-bar-all-btn{background:var(--dn-hover,rgba(127,127,127,.12));border-color:var(--dsw-alias-border-l2,rgba(127,127,127,.38));color:var(--dsw-alias-label-primary,#1a1a1a)}
.dsh-nudge-bar-all-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#5686fe);outline-offset:-1px}
/* The branch button: the list button's seat, apart from the quick inputs. */
.dsh-nudge-bar-fork{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary,#5a5a66);cursor:pointer;transition:background 110ms ease,color 110ms ease,border-color 110ms ease,opacity 110ms ease}
.dsh-nudge-bar-fork:hover:not(:disabled){background:var(--dn-hover,rgba(127,127,127,.12));border-color:var(--dsw-alias-border-l2,rgba(127,127,127,.38));color:var(--dsw-alias-label-primary,#1a1a1a)}
.dsh-nudge-bar-fork:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#5686fe);outline-offset:-1px}
.dsh-nudge-bar-fork:disabled{opacity:.45;cursor:default}
/* The skills entry: the list button's seat, opening the shell's Skills page. */
.dsh-nudge-bar-skills{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary,#5a5a66);cursor:pointer;transition:background 110ms ease,color 110ms ease,border-color 110ms ease}
.dsh-nudge-bar-skills:hover{background:var(--dn-hover,rgba(127,127,127,.12));border-color:var(--dsw-alias-border-l2,rgba(127,127,127,.38));color:var(--dsw-alias-label-primary,#1a1a1a)}
.dsh-nudge-bar-skills:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#5686fe);outline-offset:-1px}
/* The panel's search box: the caret lands here as the panel opens, so a
   couple of keys narrow the list. */
.dsh-nudge-bar-search{box-sizing:border-box;width:100%;height:26px;padding:0 8px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));border-radius:8px;background:transparent;color:inherit;font:inherit;font-size:12px;outline:none}
.dsh-nudge-bar-search:focus{border-color:var(--dsw-alias-brand-primary,#5686fe)}
/* The panel: the window's row. It opens on hover or focus, and stays open
   while a form or the edit mode is active, so the work in it is not lost when
   the pointer leaves. */
.dsh-nudge-bar-all .dsh-nudge-bar-all-menu{display:none}
.dsh-nudge-bar-all:hover .dsh-nudge-bar-all-menu,.dsh-nudge-bar-all:focus-within .dsh-nudge-bar-all-menu,.dsh-nudge-bar-all.dsh-nudge-bar-all-open .dsh-nudge-bar-all-menu{display:flex}
/* A pick shuts the panel while the pointer still rests on the row; the next
   hover clears the flag and reopens it. */
.dsh-nudge-bar-all.dsh-nudge-bar-all-shut .dsh-nudge-bar-all-menu{display:none!important}
.dsh-nudge-bar-all-menu{position:absolute;left:0;right:auto;bottom:calc(100% + 8px);z-index:60;flex-direction:column;gap:10px;width:max-content;min-width:264px;max-width:348px;max-height:min(62vh,440px);overflow:auto;padding:10px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));border-radius:12px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1a1a1a);box-shadow:0 12px 34px rgba(0,0,0,.16);font:13px/1.55 ui-sans-serif,system-ui,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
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
    /** A stem leaving a branch: the session this row cuts off. */
    const FORK_ICON = 'M3 2.2v7.6M3 6.4h3.1a2.4 2.4 0 0 0 2.4-2.4V2.2'
    /** A star: the skills entry that opens the Skills page in Settings. */
    const SKILLS_ICON = 'M6 1.7l1.15 2.85 3.05.25-2.3 2 .7 2.95L6 8.35 3.4 9.75l.7-2.95-2.3-2 3.05-.25z'

    /**
     * The prompts on the composer's own left row. The left half of a pill
     * appends the prompt to the draft on a new line; the right half appends it
     * and sends the draft as it stands. The row never sends on its own — that
     * needs the explicit press — and never moves the window.
     *
     * The list button at the end opens the same row the window shows: every
     * quick input as a chip, plus the add and edit chips. Editing and
     * reordering happen in place, against the one stored list.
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
        const editing = state.nudgeEditing === true
        const t = runtime.text
        // One drag controller over the whole list: the panel shows every
        // prompt, so a drop can anchor on a neighbour the window never renders.
        const panel = useChipRow(runtime, presets, editing, 'bar')
        const addInputRef = React.useRef(null)
        const editInputRef = React.useRef(null)
        const useLayoutFocus = React.useLayoutEffect ?? React.useEffect
        // The panel's add form is a writing box: opening it puts the caret in
        // the title field, exactly like the window's form does.
        useLayoutFocus(() => {
          if (state.nudgeDraftOpen !== true) return
          const node = addInputRef.current
          if (!node || typeof node.focus !== 'function') return
          try {
            node.focus({ preventScroll: true })
          } catch {
            /* unfocusable */
          }
        }, [state.nudgeDraftOpen])
        // Its editor is one too: the caret lands at the end of the stored
        // title, so opening it never loses a keystroke.
        useLayoutFocus(() => {
          if (state.nudgeEditId === null) return
          const node = editInputRef.current
          if (!node || typeof node.focus !== 'function') return
          try {
            node.focus({ preventScroll: true })
            if (typeof node.setSelectionRange === 'function') {
              const end = typeof node.value === 'string' ? node.value.length : 0
              node.setSelectionRange(end, end)
            }
          } catch {
            /* unfocusable */
          }
        }, [state.nudgeEditId])
        // The row keeps its own order: the pinned prompts as that order names
        // them, then any pinned id it has not caught up with yet.
        const barOrder = Array.isArray(state.barOrder) ? state.barOrder : []
        const pinned = presets.filter((preset) => preset.pinned === true)
        const ordered = []
        for (const id of barOrder) {
          const hit = pinned.find((item) => item.id === id)
          if (hit !== undefined && ordered.indexOf(hit) < 0) ordered.push(hit)
        }
        for (const preset of pinned) {
          if (ordered.indexOf(preset) < 0) ordered.push(preset)
        }
        const shown = ordered.slice(0, MAX_BAR_PROMPTS)
        /** The row own drag controller: it commits to the row order only. */
        const barRow = useChipRow(runtime, shown, editing, 'row', runtime.moveBarBeside)
        // The panel's search: label and body, case-insensitive. An empty query
        // keeps the whole list, so the panel looks as it always did.
        const query = typeof state.presetQuery === 'string' ? state.presetQuery : ''
        const needle = query.trim().toLowerCase()
        const searchShown =
          needle === ''
            ? presets
            : presets.filter((preset) =>
                `${preset.label ?? ''}\n${preset.text ?? ''}`.toLowerCase().includes(needle),
              )
        // Keeping the press from moving focus keeps the caret and the native
        // selection in the composer while the click lands.
        const keepFocus = (event) => {
          if (event && typeof event.preventDefault === 'function') event.preventDefault()
        }
        // Hovering the list button hands the caret to the search box: the panel
        // is for finding one entry, so the keys are already in place. A form
        // that is open keeps the caret it asked for.
        const focusSearch = () => {
          if (typeof document === 'undefined') return
          if (state.nudgeDraftOpen === true || state.nudgeEditId !== null) return
          const node = /** @type {HTMLInputElement | null} */ (document.querySelector('.dsh-nudge-bar-search'))
          if (!node || typeof node.focus !== 'function') return
          try {
            node.focus({ preventScroll: true })
            // A second hover means a new search: the old query stays selected,
            // so the first keystroke replaces it.
            if (typeof node.select === 'function') node.select()
          } catch {
            /* unfocusable */
          }
        }
        // A pick shuts the panel at once: the pointer is still on the row, so
        // the hover alone would hold it open. The next hover reopens it.
        const shut = state.presetPanelShut === true
        const openPanel = () => {
          runtime.setPresetPanelShut(false)
          focusSearch()
        }
        const closePanel = () => runtime.setPresetPanelShut(false)
        /** Take one result, then drop the panel and the query behind it. */
        const pickAndClose = (action) => (id) => {
          action(id)
          runtime.setPresetQuery('')
          runtime.setPresetPanelShut(true)
          if (typeof document === 'undefined') return
          const node = /** @type {HTMLElement | null} */ (document.activeElement)
          if (node && typeof node.blur === 'function') node.blur()
        }
        // The branch button acts on the draft, not on the quick inputs, so it
        // keeps its seat even when the window has none to show.
        const forkDisabled = state.composerHasDraft !== true
        const fork = h(
          'button',
          {
            type: 'button',
            className: 'dsh-nudge-bar-fork',
            'aria-label': runtime.text('forkDraft'),
            title: forkDisabled ? runtime.text('forkDraftDisabled') : runtime.text('forkDraftHint'),
            disabled: forkDisabled,
            onMouseDown: keepFocus,
            onClick: () => runtime.forkDraft(),
          },
          glyph('dsh-nudge-bar-fork-ico', FORK_ICON),
        )
        // The skills entry opens the shell Settings on the Skills page; it
        // rides the row whether or not the window has prompts to show.
        const skills = h(
          'button',
          {
            type: 'button',
            className: 'dsh-nudge-bar-skills',
            'aria-label': runtime.text('openSkills'),
            title: runtime.text('openSkills'),
            onMouseDown: keepFocus,
            onClick: () => runtime.openSkillsSettings(),
          },
          glyph('dsh-nudge-bar-skills-ico', SKILLS_ICON),
        )
        if (presets.length === 0) {
          return h(
            'div',
            {
              ref: barRow.rowRef,
              className: `dsh-nudge-input-bar${editing ? ' dsh-nudge-input-bar-editing' : ''}`,
            },
            h('style', { key: 'dsh-nudge-bar-css' }, INPUT_BAR_CSS + varsRule('.dsh-nudge-input-bar') + CHIP_CSS),
            fork,
            skills,
          )
        }
        // One pill per prompt: a click writes it into the draft, a hold sends.
        // In edit mode the pill turns into a drag handle and carries the
        // badge that takes it off the row.
        const chip = (preset) => {
          if (editing === true) {
            return h(
              'span',
              {
                key: preset.id,
                role: 'button',
                tabIndex: 0,
                'data-preset-id': preset.id,
                className: 'dsh-nudge-bar-item',
                title: `${preset.label}\n${preset.text}`,
                onPointerDown: (event) => barRow.begin(event, preset),
                onPointerMove: barRow.move,
                onPointerUp: (event) => barRow.end(event, false),
                onPointerCancel: (event) => barRow.end(event, false),
                // The keyboard reorders the row the same way the window does.
                onKeyDown: (event) => {
                  if (event?.key !== 'ArrowLeft' && event?.key !== 'ArrowRight') return
                  event.preventDefault()
                  const live = shown.map((item) => item.id)
                  const at = live.indexOf(preset.id)
                  const to = at + (event.key === 'ArrowRight' ? 1 : -1)
                  if (at < 0 || to < 0 || to >= live.length) return
                  runtime.moveBarBeside(preset.id, live[to], event.key === 'ArrowRight')
                },
              },
              h('span', { key: 'grip', className: 'dsh-nudge-chip-grip', 'aria-hidden': 'true' }, '⠿'),
              h('span', { key: 'label', className: 'dsh-nudge-bar-chip' }, preset.label),
              h(
                'button',
                {
                  key: 'badge',
                  type: 'button',
                  className: 'dsh-nudge-bar-badge',
                  title: runtime.text('removeFromBar'),
                  'aria-label': `${runtime.text('removeFromBar')}：${preset.label}`,
                  onMouseDown: keepFocus,
                  onPointerDown: (event) => event?.stopPropagation?.(),
                  onKeyDown: (event) => event?.stopPropagation?.(),
                  onClick: (event) => {
                    event?.stopPropagation?.()
                    runtime.setPresetBar(preset.id, false)
                  },
                },
                '−',
              ),
            )
          }
          return h(
            'button',
            {
              key: preset.id,
              type: 'button',
              className: 'dsh-nudge-bar-item',
              title: `${preset.label}\n${preset.text}\n${runtime.text('chipPressHint')}`,
              ...chipPress(preset, {
                onWrite: (id) => runtime.chipInsert(id),
                onSend: (id) => runtime.chipSend(id),
              }),
            },
            h('span', { key: 'fill', className: 'dsh-nudge-chip-fill', 'aria-hidden': 'true' }),
            h('span', { key: 'label', className: 'dsh-nudge-bar-chip' }, preset.label),
          )
        }
        // Escape hands the focus back, so the panel closes with it; a form's
        // own Escape cancels the form first and never reaches this.
        const leave = (event) => {
          if (event?.key !== 'Escape') return
          runtime.setPresetQuery('')
          if (typeof document === 'undefined') return
          const node = /** @type {HTMLElement | null} */ (document.activeElement)
          if (node !== null && typeof node.blur === 'function') node.blur()
        }
        // Enter takes the first match; with Ctrl (or a Mac's ⌘) it also sends
        // it. The query is dropped once it has done its work.
        const takeMatch = (event) => {
          if (event?.key !== 'Enter' || event.isComposing === true) return
          const first = searchShown[0]
          if (first === undefined) return
          event.preventDefault()
          if (event.ctrlKey === true || event.metaKey === true) runtime.chipSend(first.id)
          else runtime.chipInsert(first.id)
          runtime.setPresetQuery('')
        }
        const editingPreset =
          state.nudgeEditId === null ? null : presets.find((preset) => preset.id === state.nudgeEditId) ?? null
        // A form or the edit mode outlives the pointer: without this the panel
        // would close under the hands that opened the form in it.
        const held =
          editing || (state.nudgeFormFrom === 'bar' && (state.nudgeDraftOpen === true || state.nudgeEditId !== null))
        return h(
          'div',
          {
            ref: barRow.rowRef,
            className: `dsh-nudge-input-bar${editing ? ' dsh-nudge-input-bar-editing' : ''}`,
          },
          h('style', { key: 'dsh-nudge-bar-css' }, INPUT_BAR_CSS + varsRule('.dsh-nudge-input-bar') + CHIP_CSS),
          ...shown.map(chip),
          barRow.caretStyle === null
            ? null
            : h('span', {
                key: 'bar-caret',
                className: 'dsh-nudge-chip-caret',
                style: barRow.caretStyle,
                'aria-hidden': 'true',
              }),
          h(
            'span',
            {
              key: 'all',
              className: `dsh-nudge-bar-all${held ? ' dsh-nudge-bar-all-open' : ''}${shut ? ' dsh-nudge-bar-all-shut' : ''}`,
              onMouseEnter: openPanel,
              onMouseLeave: closePanel,
            },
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
              {
                className: 'dsh-nudge-bar-all-menu',
                role: 'group',
                'aria-label': runtime.text('allPrompts'),
                onKeyDown: leave,
              },
              // The caret lands here as the panel opens: a few keys narrow the
              // list, and Enter takes the first match. Edit mode has its own
              // hands on the list, so the box steps out of the way.
              editing
                ? null
                : h('input', {
                    key: 'search',
                    type: 'text',
                    className: 'dsh-nudge-bar-search',
                    value: query,
                    placeholder: t('presetSearchPlaceholder'),
                    'aria-label': t('presetSearchPlaceholder'),
                    onChange: (event) => runtime.setPresetQuery(event.target.value),
                    onKeyDown: takeMatch,
                  }),
              ChipRow({
                t,
                presets: searchShown,
                activeId: state.presetId,
                editing,
                editingId: state.nudgeEditId,
                caretStyle: panel.caretStyle,
                draftOpen: state.nudgeDraftOpen === true,
                allCount: presets.length,
                emptyNote: needle === '' ? undefined : t('presetSearchEmpty'),
                hideActions: needle !== '',
                rowRef: panel.rowRef,
                onWrite: pickAndClose((id) => runtime.chipInsert(id)),
                onSend: pickAndClose((id) => runtime.chipSend(id)),
                onToggleBar: (id, on) => runtime.setPresetBar(id, on),
                onEdit: (id) => runtime.startNudgeEdit(id, 'bar'),
                onMoveBeside: (id, anchorId, after) => runtime.movePresetBeside(id, anchorId, after),
                onBeginDrag: (event, preset) => panel.begin(event, preset),
                onMoveDrag: panel.move,
                onEndDrag: (event, openEditor) => panel.end(event, openEditor),
                onAdd: () => runtime.startNudgeDraft('bar'),
                onToggleEdit: () => runtime.setNudgeEditing(!editing),
              }),
              state.nudgeFormFrom === 'bar' && editingPreset !== null
                ? quickInputForm({
                    key: 'quick-edit',
                    t,
                    className: 'dsh-nudge-quick-edit',
                    head: t('editPresetHead'),
                    inputRef: editInputRef,
                    label: state.nudgeEditLabel,
                    text: state.nudgeEditText,
                    error: state.nudgeEditError,
                    onLabel: (value) => runtime.setNudgeEditLabel(value),
                    onText: (value) => runtime.setNudgeEditText(value),
                    onSubmit: () => runtime.saveNudgeEdit(),
                    onCancel: () => runtime.cancelNudgeEdit(),
                  })
                : null,
              state.nudgeFormFrom === 'bar' && state.nudgeDraftOpen === true
                ? quickInputForm({
                    key: 'quick-add',
                    t,
                    className: 'dsh-nudge-quick-add',
                    head: t('addPreset'),
                    inputRef: addInputRef,
                    label: state.nudgeDraftLabel,
                    text: state.nudgeDraftText,
                    error: state.nudgeDraftError,
                    onLabel: (value) => runtime.setNudgeDraftLabel(value),
                    onText: (value) => runtime.setNudgeDraftText(value),
                    onSubmit: () => runtime.saveNudgeDraft(),
                    onCancel: () => runtime.cancelNudgeDraft(),
                  })
                : null,
            ),
          ),
          fork,
          skills,
        )
      }
    }

export { makeInputBar, MAX_BAR_PROMPTS }
