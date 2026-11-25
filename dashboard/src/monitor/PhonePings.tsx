// "Ping my phone" switch. On iPhone this only works in the Harness app added to the Home Screen
// (Share → Add to Home Screen), opened over the https Tailscale address.
import { Bell, BellOff, Loader2 } from 'lucide-react'
import { useEffect, useState } from 'react'

function keyBytes(b64: string) {
  const s = atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(s, (c) => c.charCodeAt(0))
}

type State = 'checking' | 'unsupported' | 'off' | 'on' | 'busy'

export function PhonePings() {
  const [state, setState] = useState<State>('checking')
  const [msg, setMsg] = useState('')

  useEffect(() => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) { setState('unsupported'); return }
    navigator.serviceWorker.register('/sw.js')
      .then((reg) => reg.pushManager.getSubscription())
      .then((sub) => setState(sub ? 'on' : 'off'))
      .catch(() => setState('unsupported'))
  }, [])

  async function turnOn() {
    setState('busy'); setMsg('')
    try {
      if ((await Notification.requestPermission()) !== 'granted') { setState('off'); setMsg('Notifications are blocked. Allow them in Settings → Notifications → Harness.'); return }
      const reg = await navigator.serviceWorker.ready
      const { key } = await fetch('/api/push').then((r) => r.json())
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) })
      const res = await fetch('/api/push/subscribe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sub.toJSON()) })
      if (!res.ok) throw new Error()
      setState('on'); setMsg('On. A test ping is on its way.')
    } catch { setState('off'); setMsg("Couldn't turn it on.") }
  }

  async function turnOff() {
    setState('busy')
    const reg = await navigator.serviceWorker.ready
    const sub = await reg.pushManager.getSubscription()
    if (sub) {
      await fetch('/api/push/unsubscribe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sub.toJSON()) }).catch(() => {})
      await sub.unsubscribe()
    }
    setState('off'); setMsg('')
  }

  if (state === 'checking') return null
  if (state === 'unsupported') {
    return <p className="mt-6 text-center text-[12px] text-dim">To get pings on this phone: Share → Add to Home Screen, then open Harness from there.</p>
  }
  return (
    <div className="mt-6 text-center">
      <button onClick={state === 'on' ? turnOff : turnOn} disabled={state === 'busy'}
        className={`inline-flex items-center gap-2 rounded-full border px-4 py-2 text-[13px] ${state === 'on' ? 'border-cyan/40 text-cyan' : 'border-line text-dim'}`}>
        {state === 'busy' ? <Loader2 className="size-4 animate-spin" /> : state === 'on' ? <Bell className="size-4" /> : <BellOff className="size-4" />}
        {state === 'on' ? 'Phone pings on' : 'Ping my phone when Claude needs me'}
      </button>
      {msg && <p className="mt-2 text-[12px] text-dim">{msg}</p>}
    </div>
  )
}
