// The dashboard: 6 tabs (Home, Houses, Code, Ask, Agents, Brain), the 3D map (opened from Home), and a phone screen.
import { useEffect, useState } from 'react'
import { AgentsPage } from './monitor/AgentsPage'
import { AskPage } from './monitor/AskPage'
import { BrainPage } from './monitor/BrainPage'
import { CodePage } from './monitor/CodePage'
import { HomePage } from './monitor/HomePage'
import { HousesPage } from './monitor/HousesPage'
import { MonitorPage } from './monitor/MonitorPage'
import { PhonePage } from './monitor/PhonePage'
import { Sidebar } from './monitor/Sidebar'
import { openAgent, type Page } from './monitor/TopBar'

// Old page names (from links and the command bar) and which agent they now open.
const OLD_PAGES: Record<string, string> = { changes: 'code_change', queue: 'later', showcase: 'showcase', history: 'history' }

export default function App() {
  const [view, setView] = useState<Page>(['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) ? 'code' : 'home')
  // Phones get their own one-thumb screen (unless you asked for the full dashboard).
  const [phone, setPhone] = useState(() => window.matchMedia('(max-width: 700px)').matches)
  // A ping about houses opens /#houses: the House hunter here, or the Houses section on the phone.
  useEffect(() => { if (!phone && location.hash === '#houses') { history.replaceState(null, '', '/'); setView('houses') } }, [phone])

  function navigate(p: Page) {
    if (OLD_PAGES[p]) return openAgent(OLD_PAGES[p], setView)
    setView(p === 'monitor' ? 'home' : p)
  }

  if (phone) return <PhonePage onDesktop={() => setPhone(false)} />
  let page
  if (view === 'map') page = <MonitorPage onNavigate={navigate} />
  else if (view === 'houses') page = <HousesPage onNavigate={navigate} />
  else if (view === 'code') page = <CodePage onNavigate={navigate} />
  else if (view === 'ask') page = <AskPage onNavigate={navigate} />
  else if (view === 'agents') page = <AgentsPage onNavigate={navigate} />
  else if (view === 'brain') page = <BrainPage onNavigate={navigate} />
  else page = <HomePage onNavigate={navigate} />
  return <div className="flex h-full"><Sidebar view={view} onNavigate={navigate} /><div className="min-w-0 flex-1">{page}</div></div>
}
