/**
 * Checks for the inspector's highlighter. The row splitter is the part that can silently
 * corrupt markup — an unbalanced row renders fine until the browser closes the span itself
 * and the rest of the file inherits a comment colour.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { escapeHtml, highlightLines, languageOf, splitHighlighted } from './highlight.ts'
import { loadHljs } from './hljs.ts'

// The grammars live off the entry chunk and load lazily; a test that wants highlighting has to
// wait for them, exactly like the inspector does.
const hljs = await loadHljs()

test('open spans are re-opened per row and closed at its end', () => {
  // one comment span covering two lines, then a plain line
  const html = '<span class="hljs-comment">a\nb</span>\nc'
  const rows = splitHighlighted(html)
  assert.equal(rows.length, 3)
  assert.equal(rows[0], '<span class="hljs-comment">a</span>')
  assert.equal(rows[1], '<span class="hljs-comment">b</span>')
  assert.equal(rows[2], 'c')
})

test('every row is balanced, whatever nesting the highlighter produced', () => {
  const html = '<span class="hljs-string">a<span class="hljs-subst">b\nc</span>d</span>\ne'
  for (const row of splitHighlighted(html)) {
    const opens = (row.match(/<span class="/g) ?? []).length
    const closes = (row.match(/<\/span>/g) ?? []).length
    assert.equal(opens, closes, row)
  }
})

test('a closing tag with nothing open is dropped, not passed through unbalanced', () => {
  // can only happen if the highlighter itself is broken; emitting it would unbalance the row
  assert.equal(splitHighlighted('</span>x')[0], 'x')
})

test('language comes from the extension, the bare file name, or not at all', () => {
  assert.equal(languageOf('D:/mochi/src/app/Workspace.tsx', hljs), 'typescript')
  assert.equal(languageOf('C:\\repo\\settings.json', hljs), 'json')
  assert.equal(languageOf('/repo/Dockerfile', hljs), 'dockerfile')
  assert.equal(languageOf('/repo/Makefile', hljs), 'makefile')
  assert.equal(languageOf('/repo/notes.unknownext', hljs), null)
  assert.equal(languageOf('/repo/LICENSE', hljs), null)
})

test('an unknown language comes back escaped, never raw markup', () => {
  const rows = highlightLines('<script>alert(1)</script>\n& done', null, hljs)
  assert.deepEqual(rows, ['&lt;script&gt;alert(1)&lt;/script&gt;', '&amp; done'])
})

test('before the grammars land, a known language still paints plain and escaped', () => {
  const rows = highlightLines('const a = 1\n// two', 'typescript', null)
  assert.deepEqual(rows, ['const a = 1', '// two'])
})

test('highlighted output keeps one row per source line', () => {
  const code = 'const a = 1\n// two\nfunction three() { return a }'
  const rows = highlightLines(code, 'typescript', hljs)
  assert.equal(rows.length, 3)
  assert.ok(rows[0].includes('hljs-keyword'))
  assert.ok(rows[1].includes('hljs-comment'))
})

test('escapeHtml leaves ordinary text alone', () => {
  assert.equal(escapeHtml('const a = 1'), 'const a = 1')
})
