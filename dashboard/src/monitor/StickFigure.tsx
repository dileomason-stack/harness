// A tiny stick figure for each chat in the sidebar:
//   run   = Claude is working (paces back and forth; sweats and slows down when the chat is getting long)
//   wave  = finished, waiting for you to look (jumps and waves)
//   ask   = Claude is waiting for your permission ("?" bubble, taps its foot)
//   fall  = something failed (tipped over, red "!")
//   slump = chat is too long: sitting down, exhausted (hand it off)
//   stand = idle, nothing new
export type FigureMode = 'run' | 'wave' | 'ask' | 'fall' | 'slump' | 'stand'

export function StickFigure({ mode, color, tired }: { mode: FigureMode; color: string; tired?: boolean }) {
  return (
    <span className={`sf sf-${mode}${tired ? ' sf-tired' : ''}`} style={{ color }} aria-hidden>
      <svg viewBox="0 0 12 16" className="sf-body" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
        {mode === 'run' ? (
          // Leaning forward; each leg is a thigh + shin (bends at the knee), arms bent at the elbow.
          // The "b" limbs are the far side: half a stride behind and a little faded.
          <g className="sf-lean">
            <g className="sf-rarm sf-b"><polyline points="6,6.5 5.5,9 7.5,10" /></g>
            <g className="sf-rleg sf-b"><line x1="6" y1="10" x2="6" y2="12.5" /><g className="sf-rshin"><line x1="6" y1="12.5" x2="6" y2="15" /></g></g>
            <circle cx="6" cy="3" r="2" fill="currentColor" stroke="none" />
            <line x1="6" y1="5" x2="6" y2="10" />
            <g className="sf-rleg"><line x1="6" y1="10" x2="6" y2="12.5" /><g className="sf-rshin"><line x1="6" y1="12.5" x2="6" y2="15" /></g></g>
            <g className="sf-rarm"><polyline points="6,6.5 5.5,9 7.5,10" /></g>
          </g>
        ) : mode === 'slump' ? (
          <>
            <circle cx="7.5" cy="7.5" r="2" fill="currentColor" stroke="none" />
            <line x1="6" y1="9" x2="3" y2="14" />
            <line x1="3" y1="14" x2="7" y2="14.5" />
            <line x1="7" y1="14.5" x2="8" y2="16" />
            <line x1="5.5" y1="10" x2="8" y2="12.5" />
          </>
        ) : (
          <>
            <circle cx="6" cy="3" r="2" fill="currentColor" stroke="none" />
            <line x1="6" y1="5" x2="6" y2="10" />
            {mode === 'wave' ? (
              <>
                <line className="sf-wave-arm" x1="6" y1="6.5" x2="10" y2="3" />
                <line x1="6" y1="6.5" x2="2.5" y2="4" />
              </>
            ) : mode === 'ask' ? (
              <>
                <polyline points="6,6.5 3.5,8 5,10" />
                <polyline points="6,6.5 8.5,8 7,10" />
              </>
            ) : (
              <>
                <line className="sf-arm-a" x1="6" y1="6.5" x2="6" y2="10" />
                <line className="sf-arm-b" x1="6" y1="6.5" x2="6" y2="10" />
              </>
            )}
            <line className="sf-leg-a" x1="6" y1="10" x2="6" y2="15" />
            <line className="sf-leg-b" x1="6" y1="10" x2="6" y2="15" />
          </>
        )}
        {(tired || mode === 'slump') && (
          <path className="sf-drop" d={mode === 'slump' ? 'M10.5 4.5 Q11.6 6.4 10.5 6.9 Q9.4 6.4 10.5 4.5Z' : 'M9.3 0.2 Q10.4 2.1 9.3 2.6 Q8.2 2.1 9.3 0.2Z'}
            fill="#5ab4ff" stroke="none" />
        )}
      </svg>
      {mode === 'ask' && <span className="sf-mark sf-q">?</span>}
      {mode === 'fall' && <span className="sf-mark sf-bang">!</span>}
    </span>
  )
}
