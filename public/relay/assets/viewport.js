/**
 * Geometry for the relay app when iOS Safari shrinks and pans the visual
 * viewport for its software keyboard. The app is fixed to the layout viewport,
 * so height alone is not enough: offsetTop must be followed while a keyboard is
 * open, then cleared when only a stale offset remains after dismissal.
 */

// A software keyboard is far taller than a browser toolbar. Smaller height
// differences are dynamic browser chrome (or an iOS residual offset), not a
// keyboard that should move the app origin.
const KEYBOARD_MIN_HEIGHT = 120;

/**
 * Compute the app's fixed top and height in CSS pixels.
 * @param {object} input - current visual and layout viewport measurements.
 * @param {number} [input.height] - visualViewport.height.
 * @param {number} [input.offsetTop] - visualViewport.offsetTop.
 * @param {number} [input.layoutHeight] - window.innerHeight.
 * @param {number} [input.fallbackHeight] - window.innerHeight fallback when no visualViewport exists.
 * @param {number} [input.scale] - visualViewport.scale; pinch zoom is left untouched.
 * @returns {{height: number, top: number, keyboard: boolean} | null} null while pinch-zoomed.
 */
export function computeViewportFrame({ height, offsetTop = 0, layoutHeight, fallbackHeight = 0, scale = 1 } = {}) {
  if (Number.isFinite(scale) && scale > 1.05) return null;
  const rawHeight = Number.isFinite(height) && height > 0 ? height : fallbackHeight;
  if (!Number.isFinite(rawHeight) || rawHeight <= 0) return null;
  const appHeight = Math.max(1, Math.round(rawHeight));
  const layout = Number.isFinite(layoutHeight) && layoutHeight > 0 ? Math.round(layoutHeight) : appHeight;
  const keyboard = layout - appHeight > KEYBOARD_MIN_HEIGHT;
  let top = 0;
  if (keyboard && Number.isFinite(offsetTop) && offsetTop > 0) {
    top = Math.min(Math.round(offsetTop), Math.max(0, layout - appHeight));
  }
  return { height: appHeight, top, keyboard };
}
