import test from 'node:test'
import assert from 'node:assert/strict'
import { computeViewportFrame } from '../public/relay/assets/viewport.js'

test('unfocused and desktop viewports release the root to its default dynamic height', () => {
  assert.deepEqual(computeViewportFrame({ visualHeight: 852, layoutHeight: 852, fallbackHeight: 852, scale: 1 }), {
    height: null, keyboard: false,
  })
  assert.deepEqual(computeViewportFrame({ visualHeight: 720, layoutHeight: 720, fallbackHeight: 720, scale: 1, editableFocused: false }), {
    height: null, keyboard: false,
  })
  // A shrunken viewport with no focused text control is stale/overlay state,
  // not a reason to resize the page.
  assert.deepEqual(computeViewportFrame({ visualHeight: 500, layoutHeight: 852, editableFocused: false }), {
    height: null, keyboard: false,
  })
})

test('focused text input pins the root to the iOS keyboard-free visual height', () => {
  assert.deepEqual(computeViewportFrame({ visualHeight: 500.4, layoutHeight: 852, scale: 1, editableFocused: true }), {
    height: 500, keyboard: true,
  })
})

test('small toolbar-height differences reserve visible space without keyboard chrome changes', () => {
  assert.deepEqual(computeViewportFrame({ visualHeight: 760, layoutHeight: 852, editableFocused: true }), {
    height: 760, keyboard: false,
  })
  assert.deepEqual(computeViewportFrame({ visualHeight: 852, layoutHeight: 852, editableFocused: true }), {
    height: null, keyboard: false,
  })
})

test('pinch zoom keeps the previous geometry and missing visualViewport falls back', () => {
  assert.equal(computeViewportFrame({ visualHeight: 400, layoutHeight: 852, scale: 1.5, editableFocused: true }), null)
  assert.deepEqual(computeViewportFrame({ visualHeight: undefined, layoutHeight: 720, fallbackHeight: 720, scale: 1, editableFocused: true }), {
    height: null, keyboard: false,
  })
  assert.equal(computeViewportFrame({ visualHeight: 0, fallbackHeight: 0, layoutHeight: 0 }), null)
})
