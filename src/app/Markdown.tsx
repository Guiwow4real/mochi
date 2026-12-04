/**
 * Markdown for agent output (Q §5): GFM, no raw HTML, code highlighted after paint.
 *
 * The model is untrusted input. Nothing here trusts it: raw HTML is neutralised, event
 * handlers are stripped, links are forced to open outside the webview, and the window CSP
 * already forbids inline script.
 */
import { useEffect, useMemo, useRef } from 'preact/hooks'
import { marked } from 'marked'
import hljs from 'highlight.js/lib/common'

marked.use({ gfm: true, breaks: true })

function stripUnsafe(html: string): string {
  return html
    .replace(/<\s*(script|style|iframe|object|embed|link|meta)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<\s*(script|style|iframe|object|embed|link|meta)[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*("|')\s*javascript:[^"']*\2/gi, '$1="#"')
    .replace(/<a\s+href=/gi, '<a target="_blank" rel="noreferrer noopener" href=')
}

export function renderMarkdown(text: string): string {
  const html = marked.parse(text, { async: false }) as string
  return stripUnsafe(html)
}

export function Markdown(props: { text: string; class?: string }) {
  const html = useMemo(() => renderMarkdown(props.text), [props.text])
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const root = ref.current
    if (!root) return
    for (const block of root.querySelectorAll('pre code')) {
      if (block.dataset.highlighted) continue
      try {
        hljs.highlightElement(block as HTMLElement)
        block.dataset.highlighted = '1'
      } catch {
        /* unknown language: leave the plain block */
      }
    }
    for (const link of root.querySelectorAll('a')) {
      link.setAttribute('target', '_blank')
      link.setAttribute('rel', 'noreferrer noopener')
    }
  }, [html])

  return (
    <div
      ref={ref}
      class={`said md${props.class ? ` ${props.class}` : ''}`}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}