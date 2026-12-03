/**
 * Where the annotation cards hang: the pointer, the viewport box, the close.
 *
 * The card is fixed to the release point or the quote box; this module owns
 * only the geometry of that placement and the outside-click dismissal.
 *
 * Built into `client.js` by `scripts/build.mjs`; edit this file, not the bundle.
 */
import { SELF_SELECTOR } from './constants.js'
import { viewport } from './geometry.js'

    /**
     * Build the popup placement over one runtime.
     *
     * @param deps - getState, setState, closeAnnotationSurface.
     * @returns the two placement styles and the dismissal handlers.
     */
    function createPopup(deps) {
      const { getState, setState, closeAnnotationSurface, cancelPendingCapture } = deps

      /**
       * Whether a pointer that ended a selection is plausibly next to it.
       *
       * A `mouseup` is document-wide, so it can belong to a click that has
       * nothing to do with the live selection (a sidebar click that does not
       * collapse it, a drag that ends outside the transcript). Anchoring the
       * card to such a pointer puts it wherever that click happened; the quote
       * box is the only trustworthy anchor then.
       */
      function pointerNearRect(pointer, rect, slack = 24) {
        if (!pointer || !rect) return false
        return (
          pointer.x >= rect.left - slack &&
          pointer.x <= rect.right + slack &&
          pointer.y >= rect.top - slack &&
          pointer.y <= rect.bottom + slack
        )
      }

      /**
       * Viewport box for the selection card.
       *
       * A phrase picked out of one paragraph, heading or list item keeps the
       * one-click shortcut: the card opens above the release point with its
       * first button — 记为答案 — centred on it, so the next click lands without
       * moving the mouse. Every other selection — a whole passage, a code
       * block, a table cell, several blocks, a double-clicked word — is read,
       * copied or quoted instead, so its card hugs the cursor, sitting with its
       * bottom-left corner a gap up and to the right of the release point.
       * When the pointer does not belong to the selection, or the card does not
       * fit above it, the quote box is the anchor.
       */
      function popupPosition() {
        const draft = getState().annotationDraft
        const width = 340
        const margin = 8
        const gap = 10
        const approxHeight = 280
        // Border + padding + half the first button: the button's centre sits
        // this far inside the card. The card is pinned by its bottom edge, so
        // the same measure vertically needs no card height.
        const answerInsetX = 44
        const answerInsetY = 24
        const vw = viewport().width
        const vh = viewport().height
        const boxWidth = Math.min(width, vw - margin * 2)
        const rect = draft?.rect ?? null
        // The pointer ended the gesture, so it is near the reader's hand — but
        // only when it belongs to this selection: a document-wide mouseup can
        // also be a click somewhere else.
        const at =
          draft?.pointer && rect && pointerNearRect(draft.pointer, rect) ? draft.pointer : null
        const clampX = (value) => Math.max(margin, Math.min(value, vw - boxWidth - margin))
        if (draft?.phrasePassage === true) {
          // A phrase of one paragraph: the answer button parks under the
          // release point, one click away. With no room above it, or no pointer
          // of its own, the card hangs over the quote box.
          if (at && at.y + answerInsetY - approxHeight >= margin) {
            const leftValue = clampX(at.x - answerInsetX)
            return {
              left: `${Math.round(leftValue)}px`,
              top: `${Math.round(at.y + answerInsetY)}px`,
              transformOrigin: `${Math.round(Math.max(0, Math.min(at.x - leftValue, boxWidth)))}px 100%`,
              transform: 'translateY(-100%)',
            }
          }
          return placeOverRect(rect, approxHeight)
        }
        if (at) {
          // Everything else hugs the cursor: the card opens up and to the right
          // of the release point, its bottom-left corner a gap away from it,
          // instead of hanging over the passage it quotes.
          const left = clampX(at.x + gap)
          if (at.y - gap - approxHeight >= margin) {
            return {
              left: `${Math.round(left)}px`,
              top: `${Math.round(at.y - gap)}px`,
              transformOrigin: '0px 100%',
              transform: 'translateY(-100%)',
            }
          }
          const top = Math.min(at.y + gap, Math.max(margin, vh - approxHeight - margin))
          return {
            left: `${Math.round(left)}px`,
            top: `${Math.round(top)}px`,
            transformOrigin: '0px 0px',
            transform: 'none',
          }
        }
        return placeOverRect(rect, approxHeight)
      }

      /**
       * Place a 340-wide card over one viewport box: centred on it, above when
       * there is room, otherwise below and clamped into the viewport. Without a
       * box it parks in the top-right corner.
       */
      function placeOverRect(rect, approxHeight) {
        const width = 340
        const margin = 8
        const gap = 10
        const vw = viewport().width
        const vh = viewport().height
        const boxWidth = Math.min(width, vw - margin * 2)
        const clampX = (value) => Math.max(margin, Math.min(value, vw - boxWidth - margin))
        if (!rect) {
          return {
            left: `${Math.max(margin, vw - boxWidth - margin)}px`,
            top: '96px',
            transformOrigin: '0px 0px',
            transform: 'none',
          }
        }
        // A stored quote box may lack width (an older draft); NaN here would
        // invalidate `left` and leave the card at the overlay's origin.
        const rectWidth = Number.isFinite(rect.width) ? rect.width : rect.right - rect.left
        const anchorX = rect.left + rectWidth / 2
        const left = clampX(anchorX - boxWidth / 2)
        const origin = {
          transformOrigin: `${Math.round(Math.max(0, Math.min(anchorX - left, boxWidth)))}px 0px`,
        }
        if (rect.top - gap - approxHeight >= margin) {
          return {
            left: `${Math.round(left)}px`,
            top: `${Math.round(rect.top - gap)}px`,
            ...origin,
            transform: 'translateY(-100%)',
          }
        }
        const below = rect.bottom + gap
        const top = Math.min(below, Math.max(margin, vh - approxHeight - margin))
        return { left: `${Math.round(left)}px`, top: `${Math.round(top)}px`, ...origin, transform: 'none' }
      }

      /**
       * Where the in-place note editor hangs: over the box that opened it.
       *
       * 120 is that card's own height with slack: one two-line field, one
       * action row, the card padding. It only decides whether the card fits
       * above the box, so an oversized figure sends it below needlessly.
       */
      function editPopupPosition() {
        return placeOverRect(getState().annotationEditRect, 120)
      }

      /**
       * Close the selection card, dropping its draft. The native selection is
       * left alone: a press outside the card is not a request to stop selecting.
       * Committing a note clears the native selection in addAnnotation().
       */
      function closePopup() {
        const draft = getState().annotationDraft
        if (draft === null && getState().annotationEditingId === null) return false
        if (typeof document !== 'undefined' && document.activeElement?.closest?.(SELF_SELECTOR)) {
          try {
            /** @type {HTMLElement} */ (document.activeElement).blur()
          } catch {
            /* nothing focused */
          }
        }
        return closeAnnotationSurface()
      }

      /**
       * A press anywhere outside the card closes it: the popup owns no focus
       * until its own field is clicked, so a click elsewhere is just the
       * reader moving on. A Shift+press is the exception: it extends the
       * captured passage, so the draft and its anchor must survive.
       */
      function onOuterPointerDown(event) {
        cancelPendingCapture()
        if (getState().quick !== true) return
        if (getState().annotationDraft === null && getState().annotationEditingId === null) return
        if (event?.shiftKey === true && getState().annotationDraft !== null) return
        const target = event.target
        if (target && typeof target.closest === 'function' && target.closest(SELF_SELECTOR)) return
        closePopup()
      }

      /** Scroll and Escape close the selection card, like the old popup did. */
      function onPopupDismiss(event) {
        // Scrolling inside the card's own field/list must not dismiss it.
        if (
          event &&
          event.target &&
          typeof event.target.closest === 'function' &&
          event.target.closest(SELF_SELECTOR)
        ) {
          return
        }
        // A scroll that trails the release (smooth scrolling, auto-scroll while
        // dragging) is not a request to stop: a pending capture is left alone.
        // A card that is already open stows itself instead of dropping the
        // passage, so a following Shift+press can still extend it.
        if (getState().annotationDraft === null) return
        if (getState().annotationCardHidden === true) return
        setState({ annotationCardHidden: true })
      }

      return {
        pointerNearRect,
        popupPosition,
        placeOverRect,
        editPopupPosition,
        closePopup,
        onOuterPointerDown,
        onPopupDismiss,
      }
    }

export { createPopup }
