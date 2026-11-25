// One line under an agent's button: "Every day at 08:00" with an on/off switch. Saves straight to the server.
import { AlarmClock } from 'lucide-react'
import { useEffect, useState } from 'react'

type Job = 'daily_review' | 'gardener' | 'house_hunter'
interface Setting { on: boolean; time: string; day?: string }
interface ScheduleState { settings: Record<Job, Setting>; next: Partial<Record<Job, string>> }

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']

export function ScheduleLine({ job }: { job: Job }) {
  const [state, setState] = useState<ScheduleState | null>(null)
  useEffect(() => { fetch('/api/schedule').then((r) => r.json()).then(setState).catch(() => {}) }, [])

  async function save(change: Partial<Setting>) {
    const res = await fetch(`/api/schedule/${job}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(change),
    })
    if (res.ok) setState(await res.json())
  }

  const s = state?.settings[job]
  if (!s) return null
  const field = 'rounded border border-line bg-black/40 px-1 py-px font-mono text-[10px] text-bright outline-none focus:border-cyan/60 disabled:opacity-40'
  return (
    <div className="mt-2 flex items-center gap-1.5 text-[10px] text-dim" title="Runs on its own while the dashboard is on. If the Mac was asleep, it runs when it wakes.">
      <AlarmClock className="size-3" />
      <span>{s.day ? 'Every' : 'Every day at'}</span>
      {s.day && (
        <select value={s.day} disabled={!s.on} onChange={(e) => save({ day: e.target.value })} className={field}>
          {DAYS.map((d) => <option key={d} value={d}>{d[0].toUpperCase() + d.slice(1)}</option>)}
        </select>
      )}
      {s.day && <span>at</span>}
      <input type="time" value={s.time} disabled={!s.on} onChange={(e) => e.target.value && save({ time: e.target.value })} className={field} />
      <button onClick={() => save({ on: !s.on })}
        className={`ml-auto rounded-full border px-2 py-px font-mono text-[9px] ${s.on ? 'border-cyan/50 text-cyan' : 'border-line text-dim'}`}>
        {s.on ? 'ON' : 'OFF'}
      </button>
    </div>
  )
}
