/**
 * One-line notices for things the window has to say without taking it over.
 *
 * Deliberately tiny: a pub/sub pair and a host that renders the last two, because the only
 * caller so far is the Wallpaper Engine follower, and a toast library would be three orders
 * of magnitude more code than the message.
 */

export type NoticeTone = 'warn' | 'info'

export type Notice = {
  id: number
  text: string
  tone: NoticeTone
}

let nextId = 1
const listeners = new Set<(notice: Notice) => void>()

export function notify(text: string, tone: NoticeTone = 'warn') {
  const notice: Notice = { id: nextId++, text, tone }
  for (const listener of listeners) listener(notice)
}

export function subscribeNotices(listener: (notice: Notice) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
