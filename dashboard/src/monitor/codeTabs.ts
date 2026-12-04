// Shared by the sidebar (the list of chats) and the Code page (the terminals).
import { useEffect, useState } from 'react'

export interface Tab { id: string; project: string; title: string; named?: boolean; session_id: string; alive: boolean; status: string; label: string; context: number; asking?: boolean; failed?: boolean }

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
  // A chat's name: yours, or a short one picked for you from what you asked (until then, its project).
  const names = Object.fromEntries(list.map((t) => {
    const base = t.title && t.title !== t.project ? t.title : t.project
    seen[base] = (seen[base] ?? 0) + 1
    return [t.id, seen[base] > 1 ? `${base} ${seen[base]}` : base]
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

// The grid in the Code page: whether it's on, and which chats you picked for it. Shared with the sidebar.
const GRID_ON = 'codeLayout', GRID_CHATS = 'codeGridChats', GRID_EVENT = 'harness:code-grid'
export const MAX_PANES = 6
function readGrid(): { on: boolean; ids: string[] } {
  try { return { on: localStorage.getItem(GRID_ON) === 'grid', ids: JSON.parse(localStorage.getItem(GRID_CHATS) ?? '[]') } } catch { return { on: false, ids: [] } }
}
export function setGrid(change: { on?: boolean; ids?: string[] }) {
  try {
    if (change.on !== undefined) localStorage.setItem(GRID_ON, change.on ? 'grid' : 'single')
    if (change.ids) localStorage.setItem(GRID_CHATS, JSON.stringify(change.ids.slice(0, MAX_PANES)))
  } catch { /* ignore */ }
  window.dispatchEvent(new Event(GRID_EVENT))
}
export function useGrid(): { on: boolean; ids: string[] } {
  const [g, setG] = useState(readGrid)
  useEffect(() => {
    const on = () => setG(readGrid())
    window.addEventListener(GRID_EVENT, on)
    return () => window.removeEventListener(GRID_EVENT, on)
  }, [])
  return g
}
