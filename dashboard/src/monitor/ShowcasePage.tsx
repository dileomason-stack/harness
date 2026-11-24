// Showcase: drafts for LinkedIn, your résumé and your website, from the work you've actually done.
// Nothing is posted for you: copy what you like, then mark it posted.
import { Check, Copy, ExternalLink, GitBranch, Globe, Loader2, Megaphone, Sparkles, X } from 'lucide-react'
import { useState } from 'react'
import { usePolling } from '../api'
import { timeAgo } from '../format'
import { TopBar, type Page } from './TopBar'

interface Item {
  id: string; project: string; headline: string; why_now: string; status: 'new' | 'posted' | 'dismissed'
  linkedin_post: string; entry_title: string; entry_dates: string; entry_description: string; skills: string[]
  resume_bullet: string; website_blurb: string; created_at: string; posted_at?: string; change_id: string | null
}
interface Nudge { project: string; commits: number; sessions: number }
interface Data { items: Item[]; nudges: Nudge[]; running: string | null }

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false)
  return (
    <button onClick={() => { navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500) }) }}
      className="flex items-center gap-1 rounded border border-line px-2 py-0.5 font-mono text-[10px] text-dim hover:border-cyan/50 hover:text-cyan">
      {done ? <><Check className="size-3" />Copied</> : <><Copy className="size-3" />Copy</>}
    </button>
  )
}

function Block({ label, text, children }: { label: string; text: string; children?: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-line bg-black/30 p-3">
      <div className="mb-1.5 flex items-center gap-2">
        <span className="font-mono text-[9px] uppercase tracking-[0.18em] text-cyan">{label}</span>
        <span className="ml-auto flex items-center gap-1.5">{children}<CopyButton text={text} /></span>
      </div>
      <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-bright">{text}</p>
    </div>
  )
}

export function ShowcasePage({ onNavigate, bare = false }: { onNavigate: (p: Page) => void; bare?: boolean }) {
  const [data, refresh] = usePolling(() => fetch('/api/showcase').then((r) => r.json() as Promise<Data>), 4000)
  const [focus, setFocus] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [confirmSite, setConfirmSite] = useState<string | null>(null)

  async function call(url: string, body?: unknown) {
    setError(null)
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) })
    const out = await res.json().catch(() => ({}))
    if (!res.ok) setError(out.detail ?? 'Something went wrong.')
    refresh()
    return res.ok ? out : null
  }

  async function toWebsite(item: Item) {
    const out = await call(`/api/showcase/${item.id}/website`)
    setConfirmSite(null)
    if (out?.change_id) { try { localStorage.setItem('changeOpen', out.change_id) } catch { /* ignore */ } onNavigate('changes') }
  }

  const items = data?.items ?? []
  const fresh = items.filter((i) => i.status === 'new')
  const posted = items.filter((i) => i.status === 'posted')

  return (
    <div className="monitor flex h-full flex-col font-sans">
      {!bare && (<TopBar active="showcase" subtitle="SHOWCASE" onNavigate={onNavigate} />)}
      <div className="flex min-h-0 flex-1 gap-3 p-3">
        {/* Left: what to post about */}
        <aside className="w-[300px] shrink-0 space-y-3 overflow-y-auto">
          <section className="rounded-xl border border-line bg-panel/80 p-3">
            <div className="mb-2 flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-cyan">
              <Sparkles className="size-3" /> Draft something
            </div>
            <textarea value={focus} onChange={(e) => setFocus(e.target.value)} rows={2}
              placeholder="Optional: what to focus on (e.g. the hackathon, we placed 2nd)"
              className="w-full resize-none rounded-md border border-line bg-black/40 px-2 py-1.5 text-[12px] text-bright outline-none placeholder:text-dim/70 focus:border-cyan/50" />
            <button onClick={() => call('/api/showcase/run', { focus }).then((ok) => ok && setFocus(''))} disabled={!!data?.running}
              className="mt-2 flex w-full items-center justify-center gap-2 rounded-lg border border-cyan/40 py-1.5 text-[11px] font-semibold text-cyan hover:bg-cyan/10 disabled:opacity-60">
              {data?.running ? <><Loader2 className="size-3.5 animate-spin" />Reading your recent work…</> : <><Megaphone className="size-3.5" />Find things worth posting</>}
            </button>
            <p className="mt-2 text-[10px] leading-relaxed text-dim">Sonnet reads your brain notes and git history from the last 3 weeks. It only uses real facts and leaves [placeholders] for anything it doesn't know.</p>
          </section>

          <section className="rounded-xl border border-line bg-panel/80 p-3">
            <div className="mb-2 font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-[#ffb020]">Not posted yet</div>
            {(data?.nudges ?? []).length === 0 && <p className="text-xs text-dim">You're caught up.</p>}
            <div className="space-y-1.5">
              {(data?.nudges ?? []).map((n) => (
                <div key={n.project} className="flex items-center gap-2 rounded-lg bg-white/[0.03] px-2.5 py-2">
                  <div className="min-w-0">
                    <div className="truncate text-[12px] font-medium text-bright">{n.project}</div>
                    <div className="font-mono text-[10px] text-dim">{n.commits} commits in 3 weeks</div>
                  </div>
                  <button onClick={() => call('/api/showcase/run', { project: n.project })} disabled={!!data?.running}
                    className="ml-auto shrink-0 rounded border border-cyan/40 px-2 py-0.5 text-[10px] font-semibold text-cyan hover:bg-cyan/10 disabled:opacity-50">Draft</button>
                </div>
              ))}
            </div>
          </section>

          {posted.length > 0 && (
            <section className="rounded-xl border border-line bg-panel/80 p-3">
              <div className="mb-2 font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-[#4ade80]">Posted</div>
              {posted.map((i) => (
                <div key={i.id} className="py-1 text-[11px] text-dim"><span className="text-bright">{i.project}</span> · {i.headline}</div>
              ))}
            </section>
          )}
          {error && <p className="text-xs text-[#ff6b6b]">{error}</p>}
        </aside>

        {/* Right: drafts */}
        <main className="min-w-0 flex-1 space-y-4 overflow-y-auto pr-1">
          {fresh.length === 0 && (
            <div className="pt-24 text-center">
              <div className="font-mono text-[11px] tracking-[0.25em] text-cyan">NO DRAFTS YET</div>
              <p className="mt-2 text-sm text-dim">Click <b>Draft</b> next to a project, or <b>Find things worth posting</b>.</p>
            </div>
          )}
          {fresh.map((i) => (
            <article key={i.id} className="rounded-xl border border-line bg-panel/60 p-4">
              <header className="mb-3 flex items-start gap-3">
                <div className="min-w-0">
                  <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-dim">{i.project} · drafted {timeAgo(i.created_at)}</div>
                  <h2 className="mt-0.5 text-[15px] font-semibold text-bright">{i.headline}</h2>
                  <p className="mt-0.5 text-[12px] text-dim">{i.why_now}</p>
                </div>
                <div className="ml-auto flex shrink-0 gap-1.5">
                  <button onClick={() => call(`/api/showcase/${i.id}/status`, { status: 'posted' })}
                    className="flex items-center gap-1 rounded border border-[#4ade80]/50 px-2 py-1 text-[11px] font-semibold text-[#4ade80] hover:bg-[#4ade80]/10"><Check className="size-3" />Mark posted</button>
                  <button onClick={() => call(`/api/showcase/${i.id}/status`, { status: 'dismissed' })} title="Not worth posting"
                    className="rounded border border-line px-1.5 py-1 text-dim hover:text-[#ff6b6b]"><X className="size-3.5" /></button>
                </div>
              </header>
              <div className="grid gap-3 xl:grid-cols-2">
                <Block label="LinkedIn post" text={i.linkedin_post}>
                  <a href="https://www.linkedin.com/feed/?shareActive=true" target="_blank" rel="noreferrer"
                    className="flex items-center gap-1 rounded border border-line px-2 py-0.5 font-mono text-[10px] text-dim hover:border-cyan/50 hover:text-cyan">LinkedIn<ExternalLink className="size-2.5" /></a>
                </Block>
                <div className="space-y-3">
                  <Block label={`LinkedIn entry · ${i.entry_dates}`} text={`${i.entry_title}\n${i.entry_dates}\n\n${i.entry_description}\n\nSkills: ${i.skills.join(', ')}`} />
                  <Block label="Résumé bullet" text={i.resume_bullet} />
                  <Block label="Website" text={i.website_blurb}>
                    {i.change_id ? (
                      <button onClick={() => { try { localStorage.setItem('changeOpen', i.change_id!) } catch { /* ignore */ } onNavigate('changes') }}
                        className="flex items-center gap-1 rounded border border-line px-2 py-0.5 font-mono text-[10px] text-dim hover:text-cyan"><GitBranch className="size-3" />See change</button>
                    ) : confirmSite === i.id ? (
                      <>
                        <span className="text-[10px] text-dim">Sonnet edits it on a branch?</span>
                        <button onClick={() => toWebsite(i)} className="rounded border border-cyan/50 px-2 py-0.5 font-mono text-[10px] text-cyan hover:bg-cyan/10">Go</button>
                        <button onClick={() => setConfirmSite(null)} className="rounded border border-line px-2 py-0.5 font-mono text-[10px] text-dim">Cancel</button>
                      </>
                    ) : (
                      <button onClick={() => setConfirmSite(i.id)} title="An agent adds this to your website's Projects section on its own branch. You review it on Changes."
                        className="flex items-center gap-1 rounded border border-line px-2 py-0.5 font-mono text-[10px] text-dim hover:border-cyan/50 hover:text-cyan"><Globe className="size-3" />Add to website</button>
                    )}
                  </Block>
                </div>
              </div>
            </article>
          ))}
        </main>
      </div>
    </div>
  )
}
