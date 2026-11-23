// Shapes of the data the Python server sends. Mirrors harness/events.py.

export type RunStatus = 'running' | 'done' | 'error' | 'stopped' | 'over_budget' | 'interrupted'

export interface RunMeta {
  run_id: string
  project: string
  project_path?: string
  prompt: string
  model: string
  max_turns?: number
  token_budget?: number
  brain_chars?: number
  session_id?: string
  started_at: string
  ended_at?: string
  status: RunStatus
  tokens_used?: number
  num_turns?: number
  duration_ms?: number
  api_equivalent_usd?: number
  result?: string
  route?: { label: string; reason: string; choice: string; provider: string; model: string } | null
  provider?: string
}

export type ResultItem = {
  kind: 'result'
  ok: boolean
  subtype?: string
  text: string
  turns?: number
  duration_ms?: number
  tokens_in: number
  tokens_out: number
  usd?: number
}

export type Item =
  | { kind: 'meta'; meta: RunMeta }
  | { kind: 'init'; model?: string; tools: string[] }
  | { kind: 'text'; text: string }
  | { kind: 'tool'; id: string; name: string; detail: string }
  | { kind: 'tool_result'; id: string; error: boolean }
  | { kind: 'tokens'; used: number; budget: number }
  | { kind: 'over_budget'; used: number; budget: number }
  | ResultItem
  | { kind: 'end'; status: RunStatus; meta: RunMeta }

export interface Project {
  name: string
  is_git: boolean
  has_note: boolean
  last_run: string | null
}

export interface Stats {
  runs_today: number
  tokens_today: number
  active: number
  max_concurrent: number
}

export type Model = 'haiku' | 'sonnet' | 'opus'

export interface LaunchRequest {
  project: string
  prompt: string
  model: Model
  max_turns: number
  token_budget: number
  use_brain: boolean
}
