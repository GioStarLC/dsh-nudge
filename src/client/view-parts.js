/**
 * The floating window's leaf parts: cards, the note tray and the quick-input form.
 *
 * Every component here is a pure function of its props (and the `t` it is
 * handed); the runtime arrives as callbacks, so these can be read and changed
 * without knowing what else the window holds.
 *
 * Built into `client.js` by `scripts/build.mjs`; edit this file, not the bundle.
 */
import { h } from './react.js'

      /** Keep the caret where it is: clicks on the window must not steal focus. */
      function keepFocus(event) {
        event.preventDefault()
      }

      /**
       * The shell both annotation cards share: the floating box and the dialog
       * semantics. Escape in the field leaves, so the card carries no close
       * button; the bodies differ, the frame does not.
       */
      function popupFrame(props) {
        const { t } = props
        return h(
          'div',
          {
            key: props.key,
            className: props.className ? `dsh-nudge-popup ${props.className}` : 'dsh-nudge-popup',
            style: props.style,
            role: 'dialog',
            'aria-label': t('annotationsTitle'),
          },
          ...(props.children ?? []),
        )
      }

      /**
       * The note field both cards share: Enter saves, Shift+Enter keeps typing,
       * Escape leaves, and typing never re-reads the page selection.
       */
      function noteField(props) {
        const { t } = props
        return h('textarea', {
          key: 'note',
          ref: props.inputRef,
          rows: props.rows,
          className: props.className,
          value: props.value,
          placeholder: t('annotationPlaceholder'),
          'aria-label': t('annotationPlaceholder'),
          onChange: (event) => props.onChange(event.target.value),
          onKeyDown: (event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
              event.preventDefault()
              props.onSubmit()
            } else if (event.key === 'Escape') {
              event.preventDefault()
              props.onDismiss()
            }
          },
        })
      }

      /** Copy the captured passage; the icon reports the result in place. */
      const copyIcon = h(
        'svg',
        { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('rect', {
          x: 5.4,
          y: 5.4,
          width: 7.4,
          height: 7.4,
          rx: 1.6,
          stroke: 'currentColor',
          strokeWidth: 1.3,
        }),
        h('path', {
          d: 'M10.6 5.4V4.2A1.6 1.6 0 0 0 9 2.6H4.2A1.6 1.6 0 0 0 2.6 4.2V9c0 .9.7 1.6 1.6 1.6h1.2',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinecap: 'round',
        }),
      )
      const copiedIcon = h(
        'svg',
        { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', {
          d: 'm3.4 8.4 3 3 6.2-6.4',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      )
      const copyFailedIcon = h(
        'svg',
        { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', {
          d: 'M4.4 4.4l7.2 7.2M11.6 4.4l-7.2 7.2',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
        }),
      )

      /**
       * The selection card: the note field (with the copy icon on its right),
       * then the answer shortcut and the two verdicts. The verdicts carry a
       * glyph so the two stay apart without relying on colour alone.
       *
       * The shortcut switches with the field: with words typed in it, the card
       * is being used to ask something, so the same button commits those words
       * as an ordinary note; only an empty field marks the selection as the
       * answer. One button, because the two outcomes never apply at once.
       *
       * It deliberately does not repeat the quoted passage; the highlight is
       * where the passage lives.
       */
      function CaptureCard(props) {
        const { t } = props
        const copy = props.copy ?? ''
        const typed = typeof props.note === 'string' && props.note.trim() !== ''
        return popupFrame({
          key: props.key,
          t,
          style: props.style,
          children: [
            h(
              'div',
              { key: 'field', className: 'dsh-nudge-popup-field' },
              noteField({
                t,
                inputRef: props.inputRef,
                rows: 1,
                className: 'dsh-nudge-annotation-input',
                value: props.note,
                onChange: props.onNote,
                onSubmit: props.onSubmit,
                onDismiss: props.onDismiss,
              }),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-nudge-popup-copy',
                  title: copy === 'done' ? t('copiedShort') : copy === 'failed' ? t('copyFailedShort') : t('copyHint'),
                  'aria-label': t('copyHint'),
                  'data-copied': copy === '' ? undefined : copy,
                  onClick: props.onCopy,
                },
                copy === 'done' ? copiedIcon : copy === 'failed' ? copyFailedIcon : copyIcon,
              ),
            ),
            h(
              'div',
              { key: 'actions', className: 'dsh-nudge-popup-row' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-nudge-popup-answer',
                  title: typed ? `${t('addAnnotation')} (Enter)` : t('asAnswerHint'),
                  'aria-label': typed ? `${t('addAnnotation')} (Enter)` : t('asAnswerHint'),
                  onClick: typed ? props.onSubmit : props.onAnswer,
                },
                typed ? t('addAnnotation') : t('asAnswer'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-nudge-popup-agree',
                  title: t('agreeHint'),
                  'aria-label': t('agreeHint'),
                  onClick: props.onAgree,
                },
                h('span', { key: 'sym', className: 'dsh-nudge-popup-sym', 'aria-hidden': true }, '✓'),
                t('agree'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-nudge-popup-disagree',
                  title: t('disagreeHint'),
                  'aria-label': t('disagreeHint'),
                  onClick: props.onDisagree,
                },
                h('span', { key: 'sym', className: 'dsh-nudge-popup-sym', 'aria-hidden': true }, '✕'),
                t('disagree'),
              ),
            ),
          ],
        })
      }

      /**
       * The in-place editor for one collected note, hung off the passage (or
       * tray row) that was clicked. It owns the edit, so the window never has
       * to unfold or grow for it.
       *
       * Its body is the capture card's, with the stored note already in the
       * field: one field, one filled commit, nothing else. The passage is not
       * repeated — the highlight is the passage, exactly as on the capture
       * card — and no key legend is spelled out under the actions; Escape and a
       * press outside still leave. Removal stays, but at the far end of the row
       * so it is never the button beside 保存.
       */
      function EditCard(props) {
        const { t } = props
        return popupFrame({
          key: props.key,
          t,
          style: props.style,
          className: 'dsh-nudge-edit-popup',
          children: [
            noteField({
              t,
              inputRef: props.inputRef,
              rows: 2,
              className: 'dsh-nudge-annotation-input dsh-nudge-edit-input',
              value: props.note,
              onChange: props.onNote,
              onSubmit: props.onSubmit,
              onDismiss: props.onDismiss,
            }),
            h(
              'div',
              { key: 'actions', className: 'dsh-nudge-popup-row' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-nudge-popup-save',
                  title: t('saveAnnotation'),
                  onClick: props.onSubmit,
                },
                t('saveAnnotation'),
              ),
              h(
                'button',
                { type: 'button', className: 'dsh-nudge-edit-delete', onClick: props.onDelete },
                t('deleteAnnotation'),
              ),
            ),
          ],
        })
      }

      /**
       * The in-window form that adds or edits one quick input: title, body and
       * the two actions. Both callers differ only in which fields they bind and
       * which class names the form wears, so the shape is written once.
       */
      function quickInputForm(props) {
        const { t } = props
        const onKeyDown = (kind) => (event) => {
          if (event.isComposing) return
          if (event.key === 'Enter' && (kind === 'single' || event.metaKey === true || event.ctrlKey === true)) {
            event.preventDefault()
            props.onSubmit()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            props.onCancel()
          }
        }
        return h(
          'div',
          { key: props.key, className: props.className },
          h(
            'div',
            { className: 'dsh-nudge-quick-add-head' },
            h('span', { className: 'dsh-nudge-field-label' }, props.head),
          ),
          h(
            'label',
            { className: 'dsh-nudge-quick-add-field' },
            h('span', { className: 'dsh-nudge-field-label' }, t('quickAddTitle')),
            h('input', {
              ref: props.inputRef,
              type: 'text',
              value: props.label,
              placeholder: t('quickAddTitle'),
              onChange: (event) => props.onLabel(event.target.value),
              onKeyDown: onKeyDown('single'),
            }),
          ),
          h(
            'label',
            { className: 'dsh-nudge-quick-add-field' },
            h('span', { className: 'dsh-nudge-field-label' }, t('quickAddBody')),
            h('textarea', {
              rows: 3,
              value: props.text,
              placeholder: t('quickAddBody'),
              onChange: (event) => props.onText(event.target.value),
              onKeyDown: onKeyDown('multiline'),
            }),
          ),
          props.error ? h('div', { className: 'dsh-nudge-settings-error', role: 'alert' }, props.error) : null,
          h(
            'div',
            { className: 'dsh-nudge-annotation-actions' },
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-nudge-btn',
                onMouseDown: keepFocus,
                onPointerDown: keepFocus,
                onClick: props.onCancel,
              },
              t('cancelPreset'),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-nudge-btn primary',
                onMouseDown: keepFocus,
                onPointerDown: keepFocus,
                onClick: props.onSubmit,
              },
              t('savePreset'),
            ),
          ),
        )
      }

      /**
       * The note tray: one fixed-height list, the guide line and the two write
       * actions. The fixed height is the point — a note landing must not resize
       * the window — so the hint and the actions stay mounted when empty.
       */
      function AnnotationTray(props) {
        const { t } = props
        const rows =
          props.annotations.length === 0
            ? [
                h(
                  'div',
                  {
                    key: 'annotation-empty',
                    className: 'dsh-nudge-annotation-hint dsh-nudge-annotation-empty',
                  },
                  props.quick ? t('annotationsHint') : t('annotationsOffHint'),
                ),
              ]
            : props.annotations.map((item) =>
                h(
                  'div',
                  { key: item.id, className: 'dsh-nudge-annotation-item' },
                  h(
                    'div',
                    { className: 'dsh-nudge-annotation-item-head' },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-nudge-annotation-open',
                        onClick: (event) =>
                          props.onOpen(item.id, event?.currentTarget?.getBoundingClientRect?.()),
                      },
                      h('span', { className: 'dsh-nudge-annotation-quote', title: item.quote }, item.quote),
                      item.note !== '' ? h('span', { className: 'dsh-nudge-annotation-note' }, item.note) : null,
                      item.written === true
                        ? h('span', { className: 'dsh-nudge-annotation-written' }, t('writtenTag'))
                        : null,
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-nudge-annotation-remove',
                        title: t('deleteAnnotation'),
                        'aria-label': t('deleteAnnotation'),
                        onClick: () => props.onRemove(item.id),
                      },
                      '×',
                    ),
                  ),
                ),
              )
        return h(
          'div',
          { className: 'dsh-nudge-module-body' },
          h(
            'div',
            { key: 'annotation-tray', className: 'dsh-nudge-annotation-tray' },
            h(
              'div',
              { key: 'annotation-list', className: 'dsh-nudge-annotation-list', ref: props.listRef },
              ...rows,
            ),
            // Always mounted: the guidance line keeps its height when the first
            // note arrives, so nothing below it moves.
            h(
              'div',
              {
                key: 'annotation-hint',
                className: 'dsh-nudge-annotation-hint dsh-nudge-annotation-guide',
              },
              // Only a painted mark can be clicked, so the hint waits for the
              // quick-notes switch.
              props.annotations.length > 0 && props.quick ? t('highlightHint') : '',
            ),
            // Always mounted too; both buttons simply have nothing to do until a
            // note is waiting.
            h(
              'div',
              { key: 'annotation-actions', className: 'dsh-nudge-annotation-actions' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-nudge-btn',
                  disabled: props.pendingNotes === 0,
                  onClick: props.onWrite,
                },
                t('writeAnnotations'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-nudge-btn primary',
                  disabled: props.pendingNotes === 0,
                  onClick: props.onSend,
                },
                t('sendAnnotations'),
              ),
            ),
          ),
        )
      }

export { CaptureCard, EditCard, AnnotationTray, quickInputForm, popupFrame, noteField, keepFocus }
