/**
 * Geometry for the relay app when Safari overlays a software keyboard.
 *
 * iOS does not shrink the layout viewport for the keyboard; Safari instead
 * scrolls the page upward to reveal the focused field. Pinning a fixed element
 * or following visualViewport.offsetTop still leaves that scroll range (and
 * fixed rendering itself is unreliable on recent iOS releases). The stable
 * approach is to shrink the document root itself to the keyboard-free height
 * while a text field is focused. With no overflow there is nothing Safari can
 * scroll, and the flex app naturally keeps its composer at the bottom.
 */

// A software keyboard is far taller than a browser toolbar. Smaller height
// differences are dynamic browser chrome (or an iOS residual offset), not a
// keyboard that should move the app origin.
const KEYBOARD_MIN_HEIGHT = 120;

/**
 * Compute whether the root height should be pinned to the visual viewport.
 * @param {object} input - current visual and layout viewport measurements.
 * @param {number} [input.visualHeight] - visualViewport.height.
 * @param {number} [input.layoutHeight] - window.innerHeight.
 * @param {number} [input.fallbackHeight] - fallback when no visualViewport exists.
 * @param {number} [input.scale] - visualViewport.scale; pinch zoom leaves geometry untouched.
 * @param {boolean} [input.editableFocused] - whether a text-entry control currently owns focus.
 * @returns {{height: number | null, keyboard: boolean} | null} height null means release the pinned root.
 */
export function computeViewportFrame({ visualHeight, layoutHeight, fallbackHeight = 0, scale = 1, editableFocused = false } = {}) {
  if (Number.isFinite(scale) && scale > 1.05) return null;
  const rawHeight = Number.isFinite(visualHeight) && visualHeight > 0 ? visualHeight : fallbackHeight;
  if (!Number.isFinite(rawHeight) || rawHeight <= 0) return null;
  const appHeight = Math.max(1, Math.round(rawHeight));
  const layout = Number.isFinite(layoutHeight) && layoutHeight > 0 ? Math.round(layoutHeight) : appHeight;
  const covered = Math.max(0, layout - appHeight);
  if (!editableFocused || covered < 1) return { height: null, keyboard: false };
  return { height: appHeight, keyboard: covered > KEYBOARD_MIN_HEIGHT };
}
