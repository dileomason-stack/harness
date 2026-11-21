// Talking to the Python server. All calls go to /api on the same address.
import { useEffect, useState } from 'react'
import type { Item, LaunchRequest, Project, RunMeta, Stats } from './types'

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { 'content-type': 'application/json', ...init?.headers },
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(typeof body.detail === 'string' ? body.detail : `Request failed (${res.status})`)
  }
  return res.json()
}

export const api = {
  projects: () => call<Project[]>('/api/projects'),
  runs: (limit = 50) => call<RunMeta[]>(`/api/runs?limit=${limit}`),
  stats: () => call<Stats>('/api/stats'),
  launch: (req: LaunchRequest) => call<{ run_id: string }>('/api/runs', { method: 'POST', body: JSON.stringify(req) }),
  stop: (runId: string) => call<{ ok: boolean }>(`/api/runs/${runId}/stop`, { method: 'POST' }),
}

/** Live timeline of one run. Opens a stream; finished runs replay their log then close. */
export function useRunStream(runId: string | null): Item[] {
  const [items, setItems] = useState<Item[]>([])
  useEffect(() => {
    if (!runId) return
    setItems([])
    const source = new EventSource(`/api/runs/${runId}/stream`)
    source.onmessage = (e) => {
      const item = JSON.parse(e.data) as Item
      setItems((prev) => [...prev, item])
      if (item.kind === 'end') source.close()
    }
    source.onerror = () => source.close()
    return () => source.close()
  }, [runId])
  return items
}

/** Re-runs a loader every few seconds (for stats and the run list). */
export function usePolling<T>(load: () => Promise<T>, ms: number, deps: unknown[] = []): [T | null, () => void] {
  const [data, setData] = useState<T | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let alive = true
    const run = () => load().then((d) => alive && setData(d)).catch(() => {})
    run()
    const id = setInterval(run, ms)
    return () => { alive = false; clearInterval(id) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ms, tick, ...deps])
  return [data, () => setTick((t) => t + 1)]
}
