/**
 * Unit checks for the sidebar's chain identity: OMP keeps a resumed large session's
 * title but appends into a fresh file linked through parentSession, so one conversation
 * can be many rows. The sidebar must collapse chains, and leave look-alike titles alone.
 * Node 24 runs *.test.mts natively: node --test src/app/
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { chainRoot, continuesRow, type Row } from './sessionMeta.ts'

function row(overrides: Partial<Row>): Row {
  return {
    path: 'C:/s/a.jsonl',
    dir: '--D----',
    sessionId: 'a',
    title: 't',
    titleSource: 'user',
    cwd: 'D:/',
    startedAt: null,
    parentSession: null,
    size: 1,
    modifiedMs: 0,
    ...overrides,
  }
}

test('a lone file is its own root', () => {
  const r = row({ path: 'C:/s/a.jsonl' })
  assert.equal(chainRoot(r, new Map([['C:/s/a.jsonl', r]])), 'C:/s/a.jsonl')
})

test('a chain collapses onto its oldest file (path-shaped link)', () => {
  const a = row({ path: 'C:/s/a.jsonl', sessionId: 'a' })
  const b = row({ path: 'C:/s/b.jsonl', sessionId: 'b', parentSession: 'C:/s/a.jsonl' })
  const c = row({ path: 'C:/s/c.jsonl', sessionId: 'c', parentSession: 'C:/s/b.jsonl' })
  const byPath = new Map([['C:/s/a.jsonl', a], ['C:/s/b.jsonl', b], ['C:/s/c.jsonl', c]])
  assert.equal(chainRoot(a, byPath), 'C:/s/a.jsonl')
  assert.equal(chainRoot(b, byPath), 'C:/s/a.jsonl')
  assert.equal(chainRoot(c, byPath), 'C:/s/a.jsonl')
})

test('a bare-session-id link resolves too', () => {
  const a = row({ path: 'C:/s/a.jsonl', sessionId: 'id-a' })
  const b = row({ path: 'C:/s/b.jsonl', sessionId: 'b', parentSession: 'id-a' })
  const byPath = new Map([['C:/s/a.jsonl', a], ['C:/s/b.jsonl', b]])
  assert.equal(chainRoot(b, byPath), 'C:/s/a.jsonl')
})

test('a missing parent does not loop and does not move the row', () => {
  const b = row({ path: 'C:/s/b.jsonl', sessionId: 'b', parentSession: 'C:/s/gone.jsonl' })
  assert.equal(chainRoot(b, new Map([['C:/s/b.jsonl', b]])), 'C:/s/b.jsonl')
})

test('two look-alike titles with no link stay separate roots', () => {
  const one = row({ path: 'C:/s/one.jsonl', sessionId: 'one', title: 'Build it' })
  const two = row({ path: 'C:/s/two.jsonl', sessionId: 'two', title: 'Build it' })
  const byPath = new Map([['C:/s/one.jsonl', one], ['C:/s/two.jsonl', two]])
  assert.notEqual(chainRoot(one, byPath), chainRoot(two, byPath))
})

test('continuesRow accepts path and id shapes and refuses unrelated links', () => {
  const parent = row({ path: 'C:/s/a.jsonl', sessionId: 'id-a' })
  const child = row({ path: 'C:/s/b.jsonl', sessionId: 'b', parentSession: 'C:/s/a.jsonl' })
  const childById = row({ path: 'C:/s/b.jsonl', sessionId: 'b', parentSession: 'id-a' })
  const stranger = row({ path: 'C:/s/b.jsonl', sessionId: 'b', parentSession: 'C:/s/other.jsonl' })
  assert.ok(continuesRow(child, parent))
  assert.ok(continuesRow(childById, parent))
  assert.ok(!continuesRow(stranger, parent))
})
