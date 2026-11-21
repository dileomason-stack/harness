// Turns a run's timeline items into the numbers a card shows.
import type { Item, ResultItem, RunMeta, RunStatus } from './types'

export interface RunView {
  meta?: RunMeta
  status: RunStatus
  tokens: number
  budget: number
  toolCount: number
  lastText?: string
  result?: ResultItem
  toolState: Record<string, 'ok' | 'error'>
}

export function summarize(items: Item[]): RunView {
  const view: RunView = { status: 'running', tokens: 0, budget: 120_000, toolCount: 0, toolState: {} }
  for (const item of items) {
    switch (item.kind) {
      case 'meta':
        view.meta = item.meta
        view.budget = item.meta.token_budget ?? view.budget
        view.tokens = item.meta.tokens_used ?? 0
        break
      case 'tokens':
        view.tokens = item.used
        view.budget = item.budget
        break
      case 'tool':
        view.toolCount += 1
        break
      case 'tool_result':
        view.toolState[item.id] = item.error ? 'error' : 'ok'
        break
      case 'text':
        view.lastText = item.text
        break
      case 'result':
        view.result = item
        break
      case 'end':
        view.status = item.status
        view.meta = item.meta
        view.tokens = item.meta.tokens_used ?? view.tokens
        break
    }
  }
  return view
}
