// Each chat or agent gets its own neon color, always the same one for the same chat.
const PALETTE = ['#ff4fd8', '#ffb020', '#a78bfa', '#f5e663', '#4ade80', '#ff6b6b', '#60a5fa', '#fb923c', '#2dd4bf']

export function actorColor(id: string): string {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0
  return PALETTE[h % PALETTE.length]
}

export const ACTION_COLOR: Record<string, string> = {
  READ: '#3ee8ff',
  SEARCH: '#a78bfa',
  WRITE: '#ffb020',
  LOAD: '#4ade80',
  RUN: '#f5e663',
  WEB: '#60a5fa',
  TOOL: '#94a3b8',
}

export const CYAN = '#3ee8ff'
