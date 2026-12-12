/**
 * Source highlighting for the inspector's file viewer.
 *
 * highlight.js returns one HTML string whose <span>s can straddle newlines, while the viewer
 * draws one row per line so the gutter stays honest. Rather than ship a second rendering path,
 * this splits the highlighted HTML back into rows by re-opening the open spans at the start of
 * each row and closing them at the end — the DOM stays one element per line, so line numbers
 * stay aligned and horizontal scrolling still works.
 *
 * Detection is by extension only: `highlightAuto` guesses wrong on small fragments and costs
 * real milliseconds on a 120 KB file, and the viewer already knows the file name.
 */
import type { Hljs } from './hljs'

/** Above this, highlighting costs more than it is worth; the row DOM is capped at 1500 lines anyway. */
const MAX_HIGHLIGHT_CHARS = 160_000

const BY_EXT: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  rs: 'rust',
  py: 'python',
  pyi: 'python',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  ps1: 'powershell',
  psm1: 'powershell',
  json: 'json',
  jsonc: 'json',
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'xml',
  htm: 'xml',
  xml: 'xml',
  svg: 'xml',
  vue: 'xml',
  md: 'markdown',
  markdown: 'markdown',
  mdx: 'markdown',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'ini',
  ini: 'ini',
  conf: 'ini',
  sql: 'sql',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  swift: 'swift',
  c: 'c',
  h: 'c',
  cc: 'cpp',
  cpp: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  rb: 'ruby',
  php: 'php',
  lua: 'lua',
  dart: 'dart',
  r: 'r',
  pl: 'perl',
  ex: 'elixir',
  exs: 'elixir',
  diff: 'diff',
  patch: 'diff',
  graphql: 'graphql',
  gql: 'graphql',
  proto: 'protobuf',
  nix: 'nix',
}

/** The hljs language for a path, or null when the extension is not worth guessing at. */
export function languageOf(path: string, hljs: Hljs | null): string | null {
  const name = path.split(/[\\/]/).pop() ?? path
  if (/^dockerfile$/i.test(name)) return 'dockerfile'
  if (/^(makefile|gnumakefile)$/i.test(name)) return 'makefile'
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return null
  const ext = name.slice(dot + 1).toLowerCase()
  const known = BY_EXT[ext]
  if (known) return known
  return hljs?.getLanguage(ext) ? ext : null
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

const SPAN = /<span class="([^"]*)">|<\/span>/g

/** One highlighted HTML string → one HTML string per visual line. */
export function splitHighlighted(html: string): string[] {
  const rows: string[] = []
  const open: string[] = []
  for (const raw of html.split('\n')) {
    let row = ''
    for (const cls of open) row += `<span class="${cls}">`
    let cursor = 0
    let match: RegExpExecArray | null
    SPAN.lastIndex = 0
    while ((match = SPAN.exec(raw))) {
      row += raw.slice(cursor, match.index)
      if (match[1]) {
        open.push(match[1])
        row += `<span class="${match[1]}">`
      } else if (open.length > 0) {
        open.pop()
        row += '</span>'
      }
      cursor = SPAN.lastIndex
    }
    row += raw.slice(cursor)
    // spans stay open for the next row, so this row has to close them itself
    for (let i = 0; i < open.length; i += 1) row += '</span>'
    rows.push(row)
  }
  return rows
}

/**
 * Lines of ready-to-inject HTML. Unknown languages come back escaped but otherwise untouched,
 * so the caller never has to branch: the code column is always `innerHTML`.
 * `hljs` is passed in rather than imported: the grammars are loaded lazily (see `hljs.ts`), and
 * a call made before they land renders plain instead of blocking.
 */
export function highlightLines(
  code: string,
  language: string | null,
  hljs: Hljs | null,
): string[] {
  const plain = () => code.split('\n').map(escapeHtml)
  if (!language || code.length > MAX_HIGHLIGHT_CHARS || !hljs) return plain()
  if (!hljs.getLanguage(language)) return plain()
  try {
    const html = hljs.highlight(code, { language, ignoreIllegals: true }).value
    return splitHighlighted(html)
  } catch {
    return plain()
  }
}
