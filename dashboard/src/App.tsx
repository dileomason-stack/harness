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
import { openAgent, type Page } from './monitor/TopBar'

// Old page names (from links and the command bar) and which agent they now open.
const OLD_PAGES: Record<string, string> = { changes: 'code_change', queue: 'later', showcase: 'showcase', history: 'history' }

export default function App() {
  const [view, setView] = useState<Page>('home')
  // Phones get their own one-thumb screen (unless you asked for the full dashboard).
  const [phone, setPhone] = useState(() => window.matchMedia('(max-width: 700px)').matches)
  // A ping about houses opens /#houses: the House hunter here, or the Houses section on the phone.
  useEffect(() => { if (!phone && location.hash === '#houses') { history.replaceState(null, '', '/'); setView('houses') } }, [phone])

  function navigate(p: Page) {
    if (OLD_PAGES[p]) return openAgent(OLD_PAGES[p], setView)
    setView(p === 'monitor' ? 'home' : p)
  }

  if (phone) return <PhonePage onDesktop={() => setPhone(false)} />
  if (view === 'map') return <MonitorPage onNavigate={navigate} />
  if (view === 'houses') return <HousesPage onNavigate={navigate} />
  if (view === 'code') return <CodePage onNavigate={navigate} />
  if (view === 'ask') return <AskPage onNavigate={navigate} />
  if (view === 'agents') return <AgentsPage onNavigate={navigate} />
  if (view === 'brain') return <BrainPage onNavigate={navigate} />
  return <HomePage onNavigate={navigate} />
}
