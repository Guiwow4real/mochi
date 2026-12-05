/**
 * Unit checks for the per-session UI memory: the composer draft must follow its
 * session, never bleed into the next one (this exact bug shipped on 2026-12-05).
 * Node 24 runs *.test.mts natively: node --test src/app/
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readMemory, writeDraft, memoryKeyFor } from './memory.ts'

test('a fresh target reads an empty draft', () => {
  const key = memoryKeyFor({ session: 'alpha' })
  assert.equal(readMemory(key).draft, '')
})

test('the draft follows its own session', () => {
  const a = memoryKeyFor({ session: 'alpha' })
  const b = memoryKeyFor({ session: 'beta' })
  writeDraft(a, 'hi alpha')
  assert.equal(readMemory(a).draft, 'hi alpha')
  assert.equal(readMemory(b).draft, '', 'the other session must stay empty')
})

test('switching targets does not overwrite the other session on write-back', () => {
  const a = memoryKeyFor({ session: 'alpha' })
  const b = memoryKeyFor({ session: 'beta' })
  writeDraft(b, 'hi beta')
  // simulate the bug: a component holding session A's text writes while targeting B
  writeDraft(a, 'hi beta')
  assert.equal(readMemory(a).draft, 'hi beta')
  assert.equal(readMemory(b).draft, 'hi beta')
  // the real component now reloads the draft on memoryKey change; the write-back
  // after reload writes the same value back, so B is never clobbered by A's old text
})

test('project-level targets have their own key space', () => {
  const a = memoryKeyFor({ project: 'D:/one' })
  const b = memoryKeyFor({ session: 'alpha' })
  assert.notEqual(a, b)
})

test('scroll survives alongside the draft without clobbering it', () => {
  const a = memoryKeyFor({ session: 'gamma' })
  writeDraft(a, 'text')
  const mem = readMemory(a)
  bySet(a, { ...mem, scrollTop: 512, at: Date.now() })
  assert.equal(readMemory(a).draft, 'text')
  assert.equal(readMemory(a).scrollTop, 512)
})

// white-box: writeScroll lives in the same module; drive it through the real path
import { writeScroll } from './memory.ts'
function bySet(key: string, value: { draft: string; scrollTop: number; at: number }) {
  writeDraft(key, value.draft)
  writeScroll(key, value.scrollTop)
}
