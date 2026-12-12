/**
 * Unit checks for the timeline clamps: user pastes render bounded until the reader asks for
 * more, and opened reasoning is bounded too, because it renders as markdown.
 * Node 24 runs *.test.mts natively: node --test src/app/
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  USER_CLAMP,
  THOUGHT_RENDER_MAX,
  THOUGHT_HINT_MAX,
  clampUser,
  capThought,
  thoughtHint,
  needsUserClamp,
} from './clamp.ts'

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

test('opened reasoning past the render cap is cut, with an ellipsis instead of silence', () => {
  const big = 'y'.repeat(THOUGHT_RENDER_MAX + 500)
  const cut = capThought(big)
  assert.ok(cut.length < big.length + 4)
  assert.ok(cut.endsWith('…'))
  assert.ok(cut.startsWith('y'.repeat(100)))
})

test('reasoning under the cap renders whole', () => {
  const small = 'The user wants the inspector to stay put.'
  assert.equal(capThought(small), small)
})

test('the collapsed hint is the first real line, shortened', () => {
  assert.equal(thoughtHint('\n\n  first real line  \nsecond'), 'first real line')
  const long = 'z'.repeat(THOUGHT_HINT_MAX + 20)
  const hint = thoughtHint(long)
  assert.equal(hint.length, THOUGHT_HINT_MAX + 1)
  assert.ok(hint.endsWith('…'))
  assert.equal(thoughtHint(''), '')
})
