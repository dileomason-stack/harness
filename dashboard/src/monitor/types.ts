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
  actor_kind: 'chat' | 'agent'
  project: string
  action: Action
  tool: string
  target: string
  node: string
}

export interface Actor {
  id: string
  label: string
  kind: 'chat' | 'agent'
  project: string
  status: string
  model?: string
  reads: number
  searches: number
  writes: number
  tokens: number
  runs: number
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
}

export interface Overview {
  system: { cpu: number; cpu_history: number[]; ram_used_gb: number; ram_total_gb: number; ram_percent: number }
  actors: Actor[]
  alerts: Alert[]
  budget: { today: number; daily: number; by_project: [string, number][] }
  vitals: { notes: number; links: number; unlinked: number; projects: number; chats: number; events_24h: number }
  lanes: { actor: string; ts: string; action: Action }[]
  active: number
}
