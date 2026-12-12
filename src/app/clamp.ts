/**
 * Timeline clamps: the one place that decides how much text a block may render before
 * it asks the reader to expand. Pure functions so tests can pin the contract.
 */

/** A pasted prompt this long is a document, not a message; clamp until asked. */
export const USER_CLAMP = 1_200

/**
 * Reasoning renders as markdown once opened, and markdown output for a runaway stream is a
 * real frame cost. Above this the block is cut with a visible ellipsis rather than silently
 * dropping the tail.
 */
export const THOUGHT_RENDER_MAX = 24_000

/** The collapsed block shows one dim line of what it reasoned about. */
export const THOUGHT_HINT_MAX = 96

export function clampUser(text: string, expanded: boolean): string {
  if (expanded || text.length <= USER_CLAMP) return text
  return `${text.slice(0, USER_CLAMP)}…`
}

/** "Show all N chars" only when the clamp actually cut something. */
export function needsUserClamp(text: string): boolean {
  return text.length > USER_CLAMP
}

export function capThought(text: string): string {
  if (text.length <= THOUGHT_RENDER_MAX) return text
  return `${text.slice(0, THOUGHT_RENDER_MAX).trimEnd()}\n\n…`
}

/** First non-empty line, short enough to sit after the chevron. */
export function thoughtHint(text: string): string {
  const line = text.split('\n').map((row) => row.trim()).find((row) => row.length > 0) ?? ''
  return line.length > THOUGHT_HINT_MAX ? `${line.slice(0, THOUGHT_HINT_MAX).trimEnd()}…` : line
}
