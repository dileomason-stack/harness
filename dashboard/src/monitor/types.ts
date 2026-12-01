// Data shapes for the Brain Monitor (mirrors harness/monitor.py).

export interface GraphNode {
  id: string
  kind: 'project' | 'file' | 'note'
  label: string
  project: string | null
  path?: string
  lines?: number
}
export interface Graph {
  nodes: GraphNode[]
  links: { source: string; target: string; kind?: string }[]
}

export type Action = 'READ' | 'SEARCH' | 'WRITE' | 'LOAD' | 'RUN' | 'WEB' | 'TOOL'

export interface LogEntry {
  id: string
  ts: string
  run_id: string
  actor: string
  actor_label: string
  actor_topic?: string // what the chat is about (its full title)
  actor_kind: 'chat' | 'agent' | 'session'
  project: string
  action: Action
  tool: string
  target: string
  node: string
}

export interface Actor {
  id: string
  label: string
  topic?: string // what it's about (its full title)
  kind: 'chat' | 'agent' | 'session'
  project: string
  can_open: boolean
  branch?: string
  new_tokens: number
  status: string
  model?: string
  reads: number
  searches: number
  writes: number
  tokens: number
  last_prompt: string
  last_action?: string
  last_at: string
}

export interface Alert {
  level: 'info' | 'warn' | 'error'
  title: string
  subject: string
  detail: string
  ts: string
  open?: string // a Claude Code session id that can be resumed
  change?: string // a change waiting for review
  queue?: boolean // the end-of-week offer
  showcase?: string // a project worth posting about
  handoff?: string
  house?: string // a house id, or 'list'
  phone?: string
}

export interface ProjectRow {
  name: string
  is_git: boolean
  branch?: string
  changes?: number
  last_commit?: string
  last_commit_at?: string
  last_activity?: string | null
  open_sessions: number
}

export interface Overview {
  actors: Actor[]
  needs_you: Alert[]
  budget: {
    today: number; today_new: number; by_project: [string, number][]
    week?: number; week_new?: number; lifetime?: number; lifetime_new?: number; since?: string | null; logs?: number
  }
  lanes: { actor: string; ts: string; action: Action }[]
  active: number
  notes: number
  plan?: { as_of: string; week?: { used: number; resets_at: string }; five_hour?: { used: number; resets_at: string } } | null
}
