/**
 * The in-window prompt row: the chips, the drag geometry and the settle motion.
 *
 * The row is a pure function of its props; the drag helpers are pure functions
 * of the nodes and boxes their caller passes in.
 *
 * Built into `client.js` by `scripts/build.mjs`; edit this file, not the bundle.
 */
import { CHIP_DRAG_SLOP, CHIP_HOLD_MS, CHIP_SETTLE_MS, CHIP_SHIFT_MS } from './constants.js'
import { chipSlotAt } from './geometry.js'
import { React, h } from './react.js'
import { keepFocus } from './view-parts.js'

      /** Whether this browser wants the chip motion (reduced motion users do not). */
      function chipMotionOn() {
        try {
          if (typeof window === 'undefined') return false
          return window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches !== true
        } catch {
          return false
        }
      }

      /**
       * Every chip's box in view coordinates, measured from its layout
       * (`offsetLeft`/`offsetTop`) rather than its painted rect: a chip that is
       * still sliding from the previous reorder must not skew the next one.
       */
      function chipRowBoxes(row) {
        if (row === null || row === undefined) return []
        let base = null
        try {
          base = typeof row.getBoundingClientRect === 'function' ? row.getBoundingClientRect() : null
        } catch {
          base = null
        }
        if (base === null) return []
        const boxes = []
        const children = row.children ?? []
        for (let index = 0; index < children.length; index += 1) {
          const node = children[index]
          const id = node?.dataset?.presetId
          if (typeof id !== 'string' || id === '') continue
          boxes.push({
            id,
            node,
            left: base.left + node.offsetLeft,
            top: base.top + node.offsetTop,
            width: node.offsetWidth,
            height: node.offsetHeight,
          })
        }
        return boxes
      }

      /**
       * How far one chip has to travel for its box to land in the new slot:
       * the layout delta, plus any offset still painted from an earlier pass.
       */
      function chipShiftOf(prev, box, axis) {
        const delta = prev[axis] - box[axis]
        let painted = box[axis]
        try {
          const rect = typeof box.node?.getBoundingClientRect === 'function' ? box.node.getBoundingClientRect() : null
          if (rect !== null) painted = rect[axis]
        } catch {
          painted = box[axis]
        }
        return Math.round(delta + (painted - box[axis]))
      }

      /** Put the dragged chip under the pointer, whatever slot its layout took. */
      function paintChipUnderPointer(drag, row) {
        const node = drag?.node
        if (row === null || row === undefined || node === undefined || node === null) return
        let base = null
        try {
          base = typeof row.getBoundingClientRect === 'function' ? row.getBoundingClientRect() : null
        } catch {
          base = null
        }
        if (base === null) return
        const left = base.left + node.offsetLeft
        const top = base.top + node.offsetTop
        node.style.transform = `translate(${Math.round(drag.lastX - drag.grabX - left)}px, ${Math.round(
          drag.lastY - drag.grabY - top,
        )}px)`
      }

      /**
       * The insertion point the pointer points at, counted against the boxes
       * frozen at the start of the drag. The row does not move while dragging,
       * so the same pointer position always yields the same slot.
       */
      function chipTargetAt(drag) {
        return chipSlotAt(drag.boxes ?? [], drag.id, drag.lastX, drag.lastY)
      }

      /** The caret that shows the slot above, drawn on the frozen boxes. */
      function chipCaretAt(drag, index, row) {
        if (row === null || row === undefined || drag === null) return null
        const rest = (drag.boxes ?? []).filter((box) => box.id !== drag.id)
        if (rest.length === 0) return null
        let base = null
        try {
          base = typeof row.getBoundingClientRect === 'function' ? row.getBoundingClientRect() : null
        } catch {
          base = null
        }
        if (base === null) return null
        const box = index < rest.length ? rest[index] : rest[rest.length - 1]
        const left = index < rest.length ? box.left - base.left - 2 : box.left + box.width - base.left
        return {
          left: `${Math.round(left)}px`,
          top: `${Math.round(box.top - base.top)}px`,
          height: `${Math.round(box.height)}px`,
        }
      }

      /**
       * The drag one press on a chip starts, or null when the press is not one.
       * The row's boxes are read once, when the press becomes a drag, so a later
       * reorder cannot move the slot under a still pointer.
       */
      function chipDragFrom(event, presetId) {
        if (event === undefined || event === null) return null
        if (event.button !== undefined && event.button !== 0) return null
        if (typeof event.clientX !== 'number' || typeof event.clientY !== 'number') return null
        const node = event.currentTarget
        if (node === undefined || node === null) return null
        if (typeof node.setPointerCapture === 'function' && event.pointerId !== undefined) {
          try {
            node.setPointerCapture(event.pointerId)
          } catch {
            /* capture is best effort */
          }
        }
        let rect = null
        try {
          rect = typeof node.getBoundingClientRect === 'function' ? node.getBoundingClientRect() : null
        } catch {
          rect = null
        }
        return {
          id: presetId,
          node,
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          lastX: event.clientX,
          lastY: event.clientY,
          grabX: rect === null ? 0 : event.clientX - rect.left,
          grabY: rect === null ? 0 : event.clientY - rect.top,
          moved: false,
          /** The row's boxes, read once: the drag is decided against them. */
          boxes: null,
          /** Insertion point among the other chips, or null before the first move. */
          target: null,
        }
      }

      /** Let a dropped chip slide from under the pointer back into its slot. */
      function settleChipNode(node) {
        if (node === undefined || node === null) return
        let from = ''
        try {
          from = typeof window === 'undefined' ? '' : window.getComputedStyle(node).transform
        } catch {
          from = ''
        }
        node.style.transform = ''
        if (from === '' || from === 'none' || chipMotionOn() !== true) return
        if (typeof node.animate !== 'function') return
        try {
          node.animate([{ transform: from }, { transform: 'none' }], {
            duration: CHIP_SETTLE_MS,
            easing: 'ease-out',
          })
        } catch {
          /* the motion is decoration */
        }
      }

      /**
       * One chip is one control: a click writes the prompt into the draft, a
       * hold writes it and sends. The two halves this replaced split every
       * press into a coin toss, and the wrong side sent work the user meant
       * only to stage.
       */
      function chipPress(preset, props) {
        /** The press in flight: its timer and the node that must swallow the click. */
        let hold = null
        /** Drop the charging flag wherever it was raised. */
        const uncharge = (node) => {
          if (node !== null && node !== undefined && node.dataset !== undefined) delete node.dataset.charging
        }
        const stop = () => {
          if (hold === null) return
          clearTimeout(hold.timer)
          uncharge(hold.node)
          hold = null
        }
        return {
          // Keeping the press from moving focus keeps the caret and the native
          // selection in the composer while the click lands.
          onMouseDown: keepFocus,
          onPointerDown: (event) => {
            stop()
            const node = event?.currentTarget ?? null
            // The pill fills from the left while the press is held; the CSS
            // animation runs for exactly the hold window.
            if (node !== null && node.dataset !== undefined) node.dataset.charging = '1'
            hold = {
              node,
              timer: setTimeout(() => {
                hold = null
                uncharge(node)
                // The release still fires a click; mark the node so that click
                // is not a second write on top of the send.
                if (node !== null && node.dataset !== undefined) node.dataset.chipHeld = '1'
                props.onSend(preset.id)
              }, CHIP_HOLD_MS),
            }
          },
          onPointerUp: stop,
          onPointerCancel: stop,
          onPointerLeave: stop,
          onClick: (event) => {
            const node = event?.currentTarget
            if (node !== null && node !== undefined && node.dataset?.chipHeld === '1') {
              delete node.dataset.chipHeld
              return
            }
            props.onWrite(preset.id)
          },
          // The keyboard does what the pointer does: Enter writes, Ctrl/⌘+Enter
          // writes and sends.
          onKeyDown: (event) => {
            if (event?.key !== 'Enter' && event?.key !== ' ') return
            event.preventDefault()
            if (event.ctrlKey === true || event.metaKey === true) props.onSend(preset.id)
            else props.onWrite(preset.id)
          },
        }
      }

      /**
       * A resting chip: one pill carrying the name. A click writes the prompt
       * into the draft; holding it writes and sends. The pill never changes
       * size, so the row never moves.
       */
      function chipPill(preset, active, t, props) {
        return h(
          'button',
          {
            key: preset.id,
            type: 'button',
            'data-preset-id': preset.id,
            className: `dsh-nudge-chip dsh-nudge-chip-pill${active ? ' active' : ''}`,
            title: `${preset.label}\n${preset.text}\n${t('chipPressHint')}`,
            ...chipPress(preset, props),
          },
          h('span', { key: 'fill', className: 'dsh-nudge-chip-fill', 'aria-hidden': 'true' }),
          h('span', { key: 'label', className: 'dsh-nudge-chip-label' }, preset.label),
        )
      }

      /**
       * The quick-input row: one chip per enabled entry, plus the add and edit
       * chips. At rest a chip is a name with two halves that name themselves on
       * hover. In edit mode a chip is a drag handle: a press starts a drag, a
       * release without movement opens that entry, and Enter/left/right do the
       * same from the keyboard. The row itself never reorders mid-drag; the drop
       * commits once.
       */
      /**
       * The drag state machine behind one chip row. The window row and the
       * composer panel each own their refs and state; the measuring, painting
       * and settling passes are shared here so the two rows behave the same.
       *
       * @param {any} runtime - the window runtime.
       * @param {any[]} presets - the prompts this row renders, in row order.
       * @param {boolean} editing - whether the row is in its drag/edit mode.
       * @returns {any} the row ref, the caret style and the four handlers.
       */
      /**
       * The pin badge on an editing chip's corner: adds the prompt to the
       * composer row, or takes it off. It sits on the chip without joining the
       * drag, so a press on it is never a reorder.
       */
      function chipBarBadge(preset, t, props) {
        const on = preset.pinned === true
        return h(
          'button',
          {
            key: 'bar-badge',
            type: 'button',
            className: `dsh-nudge-chip-badge${on ? ' on' : ''}`,
            title: on ? t('removeFromBar') : t('addToBar'),
            'aria-label': `${on ? t('removeFromBar') : t('addToBar')}：${preset.label}`,
            'aria-pressed': on ? 'true' : 'false',
            onMouseDown: keepFocus,
            onPointerDown: (event) => {
              if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
            },
            onKeyDown: (event) => {
              if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
            },
            onClick: (event) => {
              if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
              if (typeof props.onToggleBar === 'function') props.onToggleBar(preset.id, !on)
            },
          },
          on ? '−' : '＋',
        )
      }

      function useChipRow(runtime, presets, editing, from = 'window', moveBeside = null) {
        const rowRef = React.useRef(null)
        const dragRef = React.useRef(null)
        const flipRef = React.useRef(null)
        const settleRef = React.useRef(null)
        const [dropIndex, setDropIndex] = React.useState(null)
        const orderKey = presets.map((preset) => preset.id).join('|')
        const useLayoutFocus = React.useLayoutEffect ?? React.useEffect

        /** The row's boxes; the drag is judged against the copy frozen at its start. */
        function layout() {
          return chipRowBoxes(rowRef.current)
        }

        // The row is frozen for the whole drag: nothing reorders until the drop, so
        // a long chip can no longer change the wrapping under the pointer and flip
        // the target slot back and forth. What is left is the drop itself — the
        // row takes its new order in one commit, and this pass animates it: the
        // displaced chips from the boxes they had, the dropped chip from wherever
        // the pointer left it.
        useLayoutFocus(() => {
          const before = flipRef.current
          flipRef.current = null
          const settle = settleRef.current
          settleRef.current = null
          const dropped = settle === null ? null : settle.node
          if (before !== null && chipMotionOn()) {
            for (const box of layout()) {
              if (box.node === dropped) continue
              const prev = before.get(box.id)
              if (prev === undefined) continue
              const dx = chipShiftOf(prev, box, 'left')
              const dy = chipShiftOf(prev, box, 'top')
              if (dx === 0 && dy === 0) continue
              if (typeof box.node?.animate !== 'function') continue
              try {
                box.node.animate(
                  [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
                  { duration: CHIP_SHIFT_MS, easing: 'cubic-bezier(.2,.8,.2,1)' },
                )
              } catch {
                /* the motion is decoration */
              }
            }
          }
          if (settle !== null && chipMotionOn() && typeof settle.node?.animate === 'function') {
            const box = layout().find((item) => item.node === settle.node)
            if (box !== undefined) {
              const dx = Math.round(settle.left - box.left)
              const dy = Math.round(settle.top - box.top)
              if (dx !== 0 || dy !== 0) {
                try {
                  settle.node.animate(
                    [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
                    { duration: CHIP_SETTLE_MS, easing: 'cubic-bezier(.2,.8,.2,1)' },
                  )
                } catch {
                  /* the motion is decoration */
                }
              }
            }
          }
          const dragging = dragRef.current
          if (dragging !== null && dragging.moved === true) paintChipUnderPointer(dragging, rowRef.current)
        }, [orderKey])

        /**
         * Which slot the pointer is pointing at, counted against the boxes frozen
         * at the start of the drag: the row does not move while dragging, so the
         * same pointer position always yields the same slot — that is what stops
         * a wide chip from flipping its neighbours back and forth. The index is
         * an insertion point among the *other* chips, which is the same thing the
         * drop needs.
         */
        function updateTarget(drag) {
          if ((drag.boxes ?? []).length < 2) return
          const index = chipTargetAt(drag)
          if (drag.target === index) return
          drag.target = index
          setDropIndex(index)
        }

        /** Begin a press on a chip in edit mode; it becomes a drag past a few px. */
        function begin(event, preset) {
          if (editing !== true) return
          const drag = chipDragFrom(event, preset.id)
          if (drag !== null) dragRef.current = drag
        }

        /** Follow the pointer once a press has travelled far enough to be a drag. */
        function move(event) {
          const drag = dragRef.current
          if (drag === null) return
          if (typeof event?.clientX !== 'number' || typeof event?.clientY !== 'number') return
          drag.lastX = event.clientX
          drag.lastY = event.clientY
          if (drag.moved !== true) {
            if (Math.abs(event.clientX - drag.startX) + Math.abs(event.clientY - drag.startY) < CHIP_DRAG_SLOP) return
            drag.moved = true
            drag.boxes = layout()
            try {
              drag.node?.classList?.add('dragging')
            } catch {
              /* the lift is decoration */
            }
          }
          paintChipUnderPointer(drag, rowRef.current)
          if (drag.boxes !== null) updateTarget(drag)
        }

        /**
         * End a press in edit mode. A press that never moved is a click: it opens
         * that entry's editor. One that moved is a drop: the list is committed to
         * the slot the caret was showing, and the row animates into it.
         */
        function end(event, openEditor) {
          const drag = dragRef.current
          if (drag === null) return
          dragRef.current = null
          if (typeof drag.node?.releasePointerCapture === 'function' && drag.pointerId !== undefined) {
            try {
              drag.node.releasePointerCapture(drag.pointerId)
            } catch {
              /* already released */
            }
          }
          try {
            drag.node?.classList?.remove('dragging')
          } catch {
            /* decoration */
          }
          setDropIndex(null)
          if (drag.moved === true) {
            drop(drag)
            return
          }
          if (openEditor !== false) runtime.startNudgeEdit(drag.id, from)
        }

        /**
         * Commit the drop. The row was frozen for the whole drag, so the boxes
         * read at its start are still the ones the pointer was judged against:
         * the target index is an insertion point among the *other* chips, and the
         * same index is what the order needs. One commit here, and the layout
         * effect animates the row into it.
         */
        function drop(drag) {
          const node = drag.node
          let left = null
          let top = null
          try {
            const rect = typeof node?.getBoundingClientRect === 'function' ? node.getBoundingClientRect() : null
            if (rect !== null) {
              left = rect.left
              top = rect.top
            }
          } catch {
            left = null
            top = null
          }
          const rest = (drag.boxes ?? []).filter((box) => box.id !== drag.id)
          const target = drag.target
          if (rest.length === 0 || target === null || target === undefined || left === null) {
            settleChipNode(node)
            return
          }
          const ids = presets.map((preset) => preset.id)
          const current = ids.indexOf(drag.id)
          // Dropping on the slot the chip already occupies changes nothing.
          if (current < 0 || target === current) {
            settleChipNode(node)
            return
          }
          flipRef.current = new Map((drag.boxes ?? []).map((box) => [box.id, box]))
          settleRef.current = { node, left, top }
          if (node !== undefined && node !== null) node.style.transform = ''
          const anchor = target < rest.length ? rest[target] : rest[rest.length - 1]
          const move =
            moveBeside === null
              ? runtime.movePresetBeside(drag.id, anchor.id, target >= rest.length)
              : moveBeside(drag.id, anchor.id, target >= rest.length)
          if (move !== true) {
            flipRef.current = null
            settleRef.current = null
          }
        }

        const caretStyle = editing === true && dropIndex !== null ? chipCaretAt(dragRef.current, dropIndex, rowRef.current) : null
        return { rowRef, caretStyle, begin, move, end }
      }
      function ChipRow(props) {
        const { t } = props
        return h(
          'div',
          {
            ref: props.rowRef,
              className: `dsh-nudge-presets${props.editing ? ' editing' : ''}`,
              role: 'group',
              'aria-label': t('preset'),
            },
            ...props.presets.map((preset) =>
              props.editing
                ? h(
                    'span',
                    {
                      key: preset.id,
                      role: 'button',
                      tabIndex: 0,
                      'data-preset-id': preset.id,
                      // The pill class keeps the box identical to the resting
                      // chip: the row must not rewrap when edit mode opens.
                      className: `dsh-nudge-chip dsh-nudge-chip-pill${props.activeId === preset.id ? ' active' : ''} dsh-nudge-chip-drag${
                        props.editingId === preset.id ? ' editing' : ''
                      }`,
                      title: t('editChipHint'),
                      'aria-label': `${t('editPreset')}：${preset.label}`,
                      onMouseDown: keepFocus,
                      onPointerDown: (event) => props.onBeginDrag(event, preset),
                      onPointerMove: props.onMoveDrag,
                      onPointerUp: (event) => props.onEndDrag(event, true),
                      onPointerCancel: (event) => props.onEndDrag(event, false),
                      // Keys do what the pointer does: Enter opens the entry,
                      // the arrows hand it to its neighbour. A drag release
                      // also fires a click, so the pointer path stays off
                      // `onClick` on purpose.
                      onKeyDown: (event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          props.onEdit(preset.id)
                          return
                        }
                        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                        event.preventDefault()
                        const live = props.presets.map((item) => item.id)
                        const from = live.indexOf(preset.id)
                        const to = from + (event.key === 'ArrowRight' ? 1 : -1)
                        if (from < 0 || to < 0 || to >= live.length) return
                        props.onMoveBeside(preset.id, live[to], event.key === 'ArrowRight')
                      },
                    },
                    h('span', { key: 'grip', className: 'dsh-nudge-chip-grip', 'aria-hidden': 'true' }, '⠿'),
                    h('span', { key: 'label', className: 'dsh-nudge-chip-label' }, preset.label),
                    typeof props.onToggleBar === 'function' ? chipBarBadge(preset, t, props) : null,
                  )
                : chipPill(preset, props.activeId === preset.id, t, props),
            ),
            props.caretStyle === null
              ? null
              : h('span', {
                  key: 'drop-caret',
                  className: 'dsh-nudge-chip-caret',
                  style: props.caretStyle,
                  'aria-hidden': 'true',
                }),
            props.presets.length === 0
              ? h(
                  'span',
                  { key: 'no-presets', className: 'dsh-nudge-presets-empty' },
                  // A filter's own empty line: the list is not empty, it is just
                  // narrowed to nothing.
                  props.emptyNote ?? t(props.allCount === 0 ? 'presetsEmpty' : 'presetsAllDisabled'),
                )
              : null,
            // A narrowed list is results only: adding or editing would put
            // non-matching entries back in front of the eye.
            props.hideActions === true
              ? null
              : h(
                  'button',
                  {
                    key: 'add-preset',
                    type: 'button',
                    className: 'dsh-nudge-chip dsh-nudge-chip-add',
                    title: t('addPreset'),
                    'aria-label': t('addPreset'),
                    'aria-expanded': props.draftOpen,
                    onMouseDown: keepFocus,
                    onPointerDown: keepFocus,
                    onClick: props.onAdd,
                  },
                  `＋ ${t('quickAdd')}`,
                ),
            props.presets.length > 0 && props.hideActions !== true
              ? h(
                  'button',
                  {
                    key: 'edit-presets',
                    type: 'button',
                    className: `dsh-nudge-chip dsh-nudge-chip-edit${props.editing ? ' active' : ''}`,
                    title: t('quickEditHint'),
                    'aria-label': t('quickEditHint'),
                    'aria-pressed': props.editing ? 'true' : 'false',
                    onMouseDown: keepFocus,
                    onPointerDown: keepFocus,
                    onClick: props.onToggleEdit,
                  },
                  `✎ ${t('quickEdit')}`,
                )
              : null,
        )
      }


export { ChipRow, useChipRow, chipPress, chipMotionOn, chipRowBoxes, chipShiftOf, paintChipUnderPointer, chipTargetAt, chipCaretAt, chipDragFrom, settleChipNode }
