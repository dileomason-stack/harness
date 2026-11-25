// Houses tab: everything the House hunter found, easy to scan. Same cards as on the phone.
import { Search } from 'lucide-react'
import { HouseSummary, HousesView } from './HousesView'
import { openAgent, TopBar, type Page } from './TopBar'

export function HousesPage({ onNavigate }: { onNavigate: (p: Page) => void }) {
  return (
    <div className="monitor flex h-full flex-col font-sans">
      <TopBar active="houses" onNavigate={onNavigate} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1100px] px-6 py-6">
          <div className="mb-5 flex flex-wrap items-end gap-3">
            <div>
              <h1 className="text-[22px] font-semibold text-bright">Houses for next year</h1>
              <HouseSummary />
            </div>
            <button onClick={() => openAgent('house_hunter', onNavigate)}
              className="ml-auto flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-[12px] text-dim hover:text-bright">
              <Search className="size-3.5" />Wishlist, search now, full reports
            </button>
          </div>
          <HousesView />
        </div>
      </div>
    </div>
  )
}
