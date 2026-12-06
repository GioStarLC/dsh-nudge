/**
 * The zero-DOM composer bridge.
 *
 * The input overlay hands the runtime the composer action face; the bridge holds it.
 *
 * Built into `client.js` by `scripts/build.mjs`; edit this file, not the bundle.
 */
import { React } from './react.js'

    /**
     * Zero-DOM registrant in the conversation input overlay. The slot composes
     * the composer's public action face (`inputActions`) and the input store
     * hook (`useInput`) into the entry's props; this bridge hands both to the
     * window runtime so the window can append a chosen prompt, or write notes
     * with the shell's own quote previews, instead of sending. The editor DOM
     * is never touched.
     * @param runtime - the window runtime.
     * @returns the slot component.
     */
    function makeComposerBridge(runtime) {
      return function NudgeComposerBridge(props) {
        const inputActions = props?.inputActions
        const useInput = props?.useInput
        const latest = React.useRef(undefined)
        if (typeof useInput === 'function') {
          latest.current = useInput((snapshot) => snapshot)
        }
        const handle = React.useRef(undefined)
        if (handle.current === undefined) {
          handle.current = {
            setDraft:
              typeof inputActions?.setDraft === 'function'
                ? (value) => inputActions.setDraft(value)
                : undefined,
            readDraft: () => latest.current?.draft ?? '',
            // The phase tells a sent message apart from a deleted quote; the
            // input state publishes it next to the draft.
            readPhase: () => latest.current?.phase,
            // The pictures and files waiting in the draft, and the shell's own
            // removal path: the send carries them out, then clears them exactly
            // as a manual remove would.
            readAttachments: () => latest.current?.attachmentIds ?? [],
            removeAttachment:
              typeof inputActions?.removeAttachment === 'function'
                ? (id) => inputActions.removeAttachment(id)
                : undefined,
            // Insertion at the caret: the shell's own splice, which leaves
            // the rest of the document (and its undo step) alone. The write
            // path prefers it over rebuilding the whole draft.
            captureInsertion:
              typeof inputActions?.captureInsertion === 'function'
                ? () => inputActions.captureInsertion()
                : undefined,
            insertText:
              typeof inputActions?.insertText === 'function'
                ? (text, span) => inputActions.insertText(text, span)
                : undefined,
            // The shell's own quote node: the passage is shown as its quote
            // preview (quote mark, hover for the full text, click to remove)
            // and still serializes to the Markdown a plain write produced.
            insertQuote:
              typeof inputActions?.insertQuote === 'function'
                ? (value, summary) => inputActions.insertQuote(value, summary)
                : undefined,
          }
        }
        // The branch button beside the row needs one fact about the draft,
        // and only its empty/non-empty edge: publish that, never the text, so
        // typing never re-renders the row.
        const draftHeld =
          (typeof latest.current?.draft === 'string' ? latest.current.draft.trim() : '') !== '' ||
          (Array.isArray(latest.current?.attachmentIds) && latest.current.attachmentIds.length > 0)
        React.useEffect(() => {
          runtime.setComposerHasDraft(draftHeld)
        }, [draftHeld])
        React.useEffect(() => () => runtime.setComposerHasDraft(false), [])
        // Render only stores the handle (no store update, so React never sees
        // a cross-component update during render); the effect activates it and
        // refreshes the focus flag, and releases it on unmount.
        runtime.attachComposer(handle.current, false)
        React.useEffect(() => {
          const current = handle.current
          runtime.attachComposer(current)
          return () => runtime.detachComposer(current)
        }, [inputActions])
        return null
      }
    }

    // ---------------------------------------------------------------------
    // module
    // ---------------------------------------------------------------------

export { makeComposerBridge }
