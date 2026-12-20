import test from 'node:test'
import assert from 'node:assert/strict'
import { computeViewportFrame } from '../public/relay/assets/viewport.js'

test('desktop and unzoomed viewport fills the layout height at origin', () => {
  assert.deepEqual(computeViewportFrame({ height: 852, offsetTop: 0, layoutHeight: 852, fallbackHeight: 852, scale: 1 }), {
    height: 852, top: 0, keyboard: false,
  })
  assert.deepEqual(computeViewportFrame({ height: 720, offsetTop: 12, layoutHeight: 720, fallbackHeight: 720, scale: 1 }), {
    height: 720, top: 0, keyboard: false,
  })
})

test('iOS keyboard follows the visual viewport height and page offset', () => {
  assert.deepEqual(computeViewportFrame({ height: 500.4, offsetTop: 280.2, layoutHeight: 852, scale: 1 }), {
    height: 500, top: 280, keyboard: true,
  })
})

test('keyboard offset is clamped to the layout viewport and stale offsets are ignored', () => {
  assert.deepEqual(computeViewportFrame({ height: 500, offsetTop: 500, layoutHeight: 852 }), {
    height: 500, top: 352, keyboard: true,
  })
  // A residual iOS offsetTop after dismissal must not leave the app shifted up.
  assert.deepEqual(computeViewportFrame({ height: 852, offsetTop: 220, layoutHeight: 852 }), {
    height: 852, top: 0, keyboard: false,
  })
  assert.deepEqual(computeViewportFrame({ height: 760, offsetTop: 60, layoutHeight: 852 }), {
    height: 760, top: 0, keyboard: false,
  })
})

test('pinch zoom keeps the previous geometry and missing visualViewport falls back', () => {
  assert.equal(computeViewportFrame({ height: 400, offsetTop: 100, layoutHeight: 852, scale: 1.5 }), null)
  assert.deepEqual(computeViewportFrame({ height: undefined, offsetTop: undefined, layoutHeight: 720, fallbackHeight: 720, scale: 1 }), {
    height: 720, top: 0, keyboard: false,
  })
  assert.equal(computeViewportFrame({ height: 0, fallbackHeight: 0, layoutHeight: 0 }), null)
})
