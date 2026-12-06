/**
 * Branching the conversation: carry the composer draft into a fresh child.
 *
 * The path is the shell's own: `sessions.fork` cuts the child at the latest
 * completed turn, `uiWorkspace.openSession` shows it, and the draft is sent to
 * the child exactly as a typed message would be. The source keeps its history;
 * a failure at any step keeps the draft where it was.
 *
 * Built into `client.js` by `scripts/build.mjs`; edit this file, not the bundle.
 */
import { mintRequestId, resolveTarget, sessionRemoteOf, timeZoneOf } from './context.js'

    /**
     * Build the branch action.
     *
     * The module owns the ordering: encode, then fork, then send, then clear.
     * Each step failing leaves the previous state intact, so a refused branch
     * never eats the draft.
     *
     * @param deps - ctx, getState, setState, text, composerHandle, serializeAttachments.
     * @returns the branch entry point the input row and the checks call.
     */
    function createForkActions({ ctx, getState, setState, text, composerHandle, serializeAttachments }) {
      /** One branch at a time: a second press would make a duplicate child. */
      let busy = false

      /** The draft as it stands, or null when no composer is mounted. */
      function readDraft() {
        const handle = composerHandle()
        if (handle === undefined) return null
        let draft = ''
        try {
          draft = handle.readDraft?.() ?? ''
        } catch {
          draft = ''
        }
        if (typeof draft !== 'string') draft = ''
        let ids = []
        try {
          ids = handle.readAttachments?.() ?? []
        } catch {
          ids = []
        }
        return { handle, draft, ids: Array.isArray(ids) ? ids.slice() : [] }
      }

      /** The source session and the two services the branch needs, when all present. */
      function sourceOf() {
        const target = resolveTarget(ctx) ?? getState().target
        if (!target) return undefined
        let sessions
        let workspace
        try {
          sessions = ctx.get?.('sessions')
        } catch {
          sessions = undefined
        }
        try {
          workspace = ctx.get?.('uiWorkspace')
        } catch {
          workspace = undefined
        }
        if (typeof sessions?.fork !== 'function') return undefined
        if (typeof workspace?.openSession !== 'function') return undefined
        return { sessionId: String(target.sessionId), sessions, workspace }
      }

      /** Report a refused step on the window's own note line. */
      function fail(message) {
        setState({ phase: 'error', error: message, note: '' })
      }

      function describeFailure(error) {
        const code = error && typeof error.code === 'string' ? error.code : ''
        const message = error && typeof error.message === 'string' ? error.message : ''
        if (code === 'session/not-found') return text('sessionClosed')
        return message.length > 0 ? `${text('forkFailed')}：${message}` : text('forkFailed')
      }

      /**
       * Send the draft to a child of the on-screen session. The view only moves
       * once the child has accepted the message.
       * @returns whether the branch was started.
       */
      function forkDraft() {
        if (busy) return false
        const draft = readDraft()
        if (draft === null) return false
        // An empty draft would only make an empty child; the sidebar's own new
        // conversation is the direct way to that.
        if (draft.draft.trim() === '') return false
        const source = sourceOf()
        if (source === undefined) {
          fail(text('forkUnavailable'))
          return false
        }
        const remote = sessionRemoteOf(ctx)
        if (!remote) {
          fail(text('transportMissing'))
          return false
        }
        busy = true
        Promise.resolve()
          // Encode first: a refused encode must not leave an empty child behind.
          .then(() => serializeAttachments(draft.ids))
          .then((parts) => {
            // Pictures ride inside the message; a file attachment's receipt is
            // scoped to the source agent, so it stays behind instead of failing
            // the whole send.
            const extra = []
            let keptFiles = 0
            for (const part of Array.isArray(parts) ? parts : []) {
              if (part?.type === 'image') extra.push(part)
              else if (part?.type === 'file') keptFiles += 1
            }
            return Promise.resolve(source.sessions.fork({ sessionId: source.sessionId, increaseTitle: true })).then(
              (childId) => {
                if (typeof childId !== 'string' || childId === '') {
                  throw new Error('the fork returned no session')
                }
                return Promise.resolve(
                  remote.prompt({
                    requestId: mintRequestId(),
                    sessionId: childId,
                    mode: 'queue',
                    content: [{ type: 'text', text: draft.draft }, ...extra],
                    clientTimeZone: timeZoneOf(),
                  }),
                ).then((result) => {
                  if (result !== null && typeof result === 'object' && result.ok === false) {
                    throw new Error('the new session did not accept the message')
                  }
                  return { childId, keptFiles }
                })
              },
            )
          })
          .then(({ childId, keptFiles }) => {
            // The draft is on its way to the child; clear it from the source
            // before the view leaves it. A kept file attachment stays put, so
            // nothing the user picked is silently lost.
            try {
              draft.handle.setDraft('')
            } catch {
              /* the shell keeps the text if it refuses the clear */
            }
            if (keptFiles === 0) {
              for (const id of draft.ids) {
                try {
                  draft.handle.removeAttachment?.(id)
                } catch {
                  /* the draft keeps it */
                }
              }
            }
            source.workspace.openSession(childId)
            setState({ error: '', note: keptFiles > 0 ? text('forkFilesKept') : '' })
          })
          .catch((error) => {
            fail(describeFailure(error))
          })
          .then(() => {
            busy = false
          })
        return true
      }

      return { forkDraft }
    }

export { createForkActions }
