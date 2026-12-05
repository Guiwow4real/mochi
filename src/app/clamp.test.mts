/**
 * Unit checks for the timeline clamps: user pastes and finished thinking must render
 * bounded until the reader asks for more, and live thinking must never collapse.
 * Node 24 runs *.test.mts natively: node --test src/app/
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { USER_CLAMP, THOUGHT_CLAMP, clampUser, clampThought, needsUserClamp, needsThoughtClamp } from './clamp.ts'

const bigUser = 'x'.repeat(USER_CLAMP + 500)
const small = 'short prompt'

test('user paste over the clamp is cut with an ellipsis', () => {
  const out = clampUser(bigUser, false)
  assert.equal(out.length, USER_CLAMP + 1)
  assert.ok(out.endsWith('…'))
})

test('user paste renders whole when expanded or under the clamp', () => {
  assert.equal(clampUser(bigUser, true), bigUser)
  assert.equal(clampUser(small, false), small)
})

test('needsUserClamp marks exactly the oversized', () => {
  assert.equal(needsUserClamp(bigUser), true)
  assert.equal(needsUserClamp(small), false)
})

test('finished thinking collapses; live thinking never does', () => {
  const big = 'y'.repeat(THOUGHT_CLAMP + 100)
  const cut = clampThought(big, false, false)
  assert.ok(cut.length < big.length)
  assert.ok(cut.endsWith('…'))
  assert.equal(clampThought(big, false, true), big, 'live stays open')
  assert.equal(clampThought(big, true, false), big, 'expanded stays open')
})

test('short thinking renders whole in any state', () => {
  assert.equal(clampThought(small, false, false), small)
  assert.equal(needsThoughtClamp(small), false)
})
