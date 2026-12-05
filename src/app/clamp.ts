/**
 * Timeline clamps: the one place that decides how much text a block may render before
 * it asks the reader to expand. Pure functions so tests can pin the contract.
 */

/** A pasted prompt this long is a document, not a message; clamp until asked. */
export const USER_CLAMP = 1_200
/** Finished reasoning is context, not the payload; live thinking stays open. */
export const THOUGHT_CLAMP = 700

export function clampUser(text: string, expanded: boolean): string {
  if (expanded || text.length <= USER_CLAMP) return text
  return `${text.slice(0, USER_CLAMP)}…`
}

export function clampThought(text: string, expanded: boolean, live: boolean): string {
  if (live || expanded || text.length <= THOUGHT_CLAMP) return text
  return `${text.slice(0, THOUGHT_CLAMP).trimEnd()}…`
}

/** "Show all N chars" only when the clamp actually cut something. */
export function needsUserClamp(text: string): boolean {
  return text.length > USER_CLAMP
}

export function needsThoughtClamp(text: string): boolean {
  return text.length > THOUGHT_CLAMP
}
