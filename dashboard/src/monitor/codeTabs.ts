// Shared by the sidebar (the list of chats) and the Code page (the terminals).
import { useEffect, useState } from 'react'

export interface Tab { id: string; project: string; title: string; session_id: string; alive: boolean; status: string; label: string; context: number; asking?: boolean; failed?: boolean }

export const LOCAL = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)

// One color per chat: green = Claude is working, yellow = your turn, red = too long (hand it off).
export const LONG = 150_000
export const TIRED = 100_000  // stick figure starts sweating
export function state(t: Tab): { color: string; text: string; pulse?: boolean } {
  if (t.status === 'working') return { color: '#4ade80', text: 'Working', pulse: true }
  if (t.context >= LONG) return { color: '#ff5d5d', text: 'Getting long: hand it off' }
  return { color: '#ffb020', text: 'Your turn' }
}

/** Only live chats; a second chat in the same project gets a number. */
export function liveTabs(tabs: Tab[] | null): { list: Tab[]; names: Record<string, string> } {
  const list = (tabs ?? []).filter((t) => t.alive)
  const seen: Record<string, number> = {}
  const names = Object.fromEntries(list.map((t) => {
    seen[t.project] = (seen[t.project] ?? 0) + 1
    return [t.id, seen[t.project] > 1 ? `${t.project} ${seen[t.project]}` : t.project]
  }))
  return { list, names }
}

const KEY = 'codeTab'
const EVENT = 'harness:code-tab'
const read = () => { try { return localStorage.getItem(KEY) } catch { return null } }

export function selectTab(id: string) {
  try { localStorage.setItem(KEY, id) } catch { /* ignore */ }
  window.dispatchEvent(new Event(EVENT))
}

/** The chat that's open in the Code page (same everywhere). */
export function useSelectedTab(): string | null {
  const [id, setId] = useState(read)
  useEffect(() => {
    const on = () => setId(read())
    window.addEventListener(EVENT, on)
    return () => window.removeEventListener(EVENT, on)
  }, [])
  return id
}
