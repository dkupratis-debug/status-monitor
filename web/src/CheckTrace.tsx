import { useId, useState } from 'react'
import type { CheckRow } from './types.ts'
import './trace.css'

const time = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
})

function describe(check: CheckRow) {
  const response = check.status_code === null ? 'No HTTP response' : 'HTTP ' + check.status_code
  return response + (check.latency_ms === null ? '' : ' · ' + check.latency_ms + ' ms')
}

// One keyboard stop per service. Horizontal spacing is by check, not elapsed time.
export function CheckTrace({ checks, name }: { checks: CheckRow[]; name: string }) {
  const stripes = useId()
  const [selected, setSelected] = useState<number | null>(null)
  const rows = [...checks].reverse()
  const index = rows.findIndex(row => row.id === selected)
  const position = index < 0 ? rows.length - 1 : index
  const active = rows[position]
  if (!active) return null

  const peak = Math.max(...rows.map(row => row.latency_ms ?? 0))
  const failure = checks.find(row => !row.ok)
  const target = active.id === failure?.id ? checks[0] : failure
  const width = rows.length * 16
  const when = time.format(Date.parse(active.checked_at))
  const outcome = active.ok ? 'Passed' : 'Failed'
  const label = [when, outcome, describe(active)].join(', ')

  return (
    <div className="trace">
      <div className="trace-label">
        <strong>Response time</strong>
        {target && failure !== checks[0] ? (
          <button type="button" className="trace-jump"
            onClick={() => setSelected(target.id)}>
            {target === failure ? 'Last failure' : 'Latest check'}
          </button>
        ) : <span>{peak > 0 ? 'Peak ' + peak + ' ms' : 'By check'}</span>}
      </div>
      <div className="plot">
        <svg width="100%" height="58" viewBox={'0 0 ' + width + ' 58'} preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <pattern id={stripes} width="6" height="6" patternUnits="userSpaceOnUse">
              <path d="M-1 1L1-1M0 6L6 0M5 7L7 5" stroke="var(--well)" strokeWidth="2" />
            </pattern>
          </defs>
          {rows.map((row, i) => {
            const height = Math.max(3, 54 * (row.latency_ms ?? 0) / Math.max(1, peak))
            const x = i * 16 + 2
            return (
              <g key={row.id} className={(row.ok ? 'pass' : 'fail') + (i === position ? ' chosen' : '')}>
                {row.latency_ms === null ? (
                  <path d={'M' + x + ' 49l12 6m0-6-12 6'} stroke="currentColor" strokeWidth="2" />
                ) : (
                  <rect x={x} y={55 - height} width="12" height={height} rx="2" />
                )}
                {!row.ok && row.latency_ms !== null && (
                  <rect className="stripes" x={x} y={55 - height} width="12" height={height} rx="2"
                    fill={'url(#' + stripes + ')'} />
                )}
              </g>
            )
          })}
        </svg>
        {rows.length > 1 && (
          <input
            type="range" min={0} max={rows.length - 1} value={position}
            aria-label={'Inspect ' + name + ' checks, oldest to newest'}
            aria-valuetext={label}
            onChange={event => setSelected(rows[event.currentTarget.valueAsNumber].id)}
          />
        )}
      </div>
      <div className="trace-detail" aria-live="polite" aria-atomic="true">
        <time dateTime={active.checked_at}>{when}</time>
        <strong className={active.ok ? 'success' : 'failure'}>
          <span aria-hidden="true">{active.ok ? '✓' : '×'} </span>
          <span className="visually-hidden">{outcome} </span>
          {describe(active)}
        </strong>
      </div>
    </div>
  )
}
