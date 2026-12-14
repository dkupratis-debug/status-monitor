import { useEffect, useRef, useState } from 'react'
import { RailScene, type Theme } from './RailScene.tsx'
import { clock, evaluateRule, replaySettings, scenarios, simulate, thresholds, type Scenario } from './replayModel.ts'
import './replay.css'

function ruleMark(code: number | null, index: number, opened: number) {
  if (code === null) return 'missed'
  if (code === 200) return 'pass'
  if (opened < 0 || index < opened) return 'pending'
  return index === opened ? 'triggered' : 'ongoing'
}

function CompareRules({ scenario, threshold, choose }: {
  scenario: Scenario
  threshold: number
  choose: (rule: number, step: number) => void
}) {
  const { codes } = scenarios[scenario]
  const last = codes.length - 1
  return (
    <section className="compare-rules" aria-labelledby="compare-title">
      <h3 id="compare-title">Compare rules over the full 15 minutes</h3>
      <p>Each diamond marks when an incident opens. Choose a rule to jump there or see the final result.</p>
      <div className="rule-options">
        {thresholds.map(rule => {
          const { opened, start, end, checked } = evaluateRule(scenario, last, rule)
          const active = rule === threshold
          return (
            <button key={rule} type="button" aria-pressed={active}
              onClick={() => choose(rule, opened < 0 ? last : opened)}>
              <span className="rule-name">
                {rule} {rule === 1 ? 'failure' : 'failures'}
                {active && <span aria-hidden="true">✓ Selected</span>}
              </span>{' '}
              <span className="rule-track" aria-hidden="true">
                {codes.map((code, i) => (
                  <span key={i} className={ruleMark(code, i, opened)} />
                ))}
              </span>
              <strong>{opened < 0 ? 'No incident' : 'Opened at ' + clock[opened]}</strong>{' '}
              {opened < 0 ? (
                <span>{checked < codes.length ? 'Missing checks do not count as failures.' : 'Service recovered before the rule fired.'}</span>
              ) : (
                <span>Start {clock[start]} · {5 * (opened - start)} min delay{' '}<br />
                  {end < 0 ? 'Still open at ' + clock[last] : 'Resolved at ' + clock[end]}
                </span>
              )}
            </button>
          )
        })}
      </div>
    </section>
  )
}

function CopyScenario({ link, pause }: { link: string; pause: () => void }) {
  const [feedback, setFeedback] = useState<'copied' | 'manual'>()
  const field = useRef<HTMLInputElement>(null)
  async function copy() {
    pause()
    try {
      await navigator.clipboard.writeText(link)
      setFeedback('copied')
    } catch {
      setFeedback('manual')
      field.current?.focus()
      field.current?.select()
    }
  }
  return (
    <div className="scenario-share">
      <button type="button" onClick={copy}>
        <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <rect x="8" y="8" width="13" height="13" rx="2" />
          <path d="M4 16a2 2 0 0 1-1-2V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 1" />
        </svg>
        Copy scenario link
      </button>
      <span role="status">
        {feedback === 'copied' ? 'Link copied.' : feedback === 'manual'
          ? 'Copy the selected link manually.' : 'The link opens at the selected time with this rule.'}
      </span>
      {feedback === 'manual' && (
        <input ref={field} aria-label="Scenario link" value={link} readOnly autoFocus onFocus={event => event.target.select()} />
      )}
    </div>
  )
}

function Playback({ theme }: { theme?: Theme }) {
  const [{ scenario, threshold, step }, setSettings] = useState(() => replaySettings(theme ? location.hash : ''))
  const [playing, setPlaying] = useState(false)
  const { codes } = scenarios[scenario]
  const current = simulate(scenario, step, threshold)
  const finished = step === codes.length - 1

  useEffect(() => {
    if (!playing || finished) return
    const timer = setTimeout(() => {
      setSettings(previous => ({ ...previous, step: step + 1 }))
      if (step + 2 === codes.length) setPlaying(false)
    }, 3200)
    return () => clearTimeout(timer)
  }, [step, playing, finished, codes.length])

  function seek(index: number, rule = threshold, fixture = scenario) {
    setPlaying(false)
    setSettings({ scenario: fixture, step: index, threshold: rule })
  }

  // Keep search parameters and unrelated fragments out of copied links.
  const link = theme && ['http:', 'https:'].includes(location.protocol)
    ? location.origin + location.pathname + '#simulate?scenario=' + scenario + '&step=' + step + '&threshold=' + threshold
    : null

  const explanation = (
    <div aria-live="polite" aria-atomic="true">
      {theme
        ? <h1>{current.title}</h1>
        : <strong>{step + 1} / {codes.length} · {current.title}</strong>}
      <p>{current.detail}</p>
    </div>
  )

  return (
    <>
      {theme && (
        <section className={'banner simulator ' + current.signal} aria-label="Fictional incident">
          <RailScene theme={theme} signal={current.signal} />
          <div className="intro">
            <p className="eyebrow">Simulation · Depot API · {clock[step]}</p>
            {explanation}
            <p className="as-of">Fictional data · No requests to monitored sites</p>
          </div>
        </section>
      )}
      <div className={theme ? 'console' : 'replay-body'}>
        {theme && (
          <div className="settings">
            <div>
              <h2>Incident simulator</h2>
              <p>Change the rule to see when an incident opens.</p>
            </div>
            <div className="settings-inputs">
              <label>Scenario
                <select value={scenario} onChange={event => seek(0, threshold, event.target.value as Scenario)}>
                  {Object.entries(scenarios).map(([key, item]) => (
                    <option key={key} value={key}>{item.label}</option>
                  ))}
                </select>
              </label>
              <label>Open after
                <select value={threshold} onChange={event => seek(step, Number(event.target.value))}>
                  {thresholds.map(rule => (
                    <option key={rule} value={rule}>{rule} {rule === 1 ? 'failure' : 'failures'}</option>
                  ))}
                </select>
              </label>
            </div>
          </div>
        )}
        <div className="replay-track" role="group" aria-label="Simulated HTTP checks">
          {codes.map((code, index) => {
            const result = code === null ? 'No check' : 'HTTP ' + code
            return (
              <button
                key={index}
                type="button"
                aria-label={(theme && code === null ? 'Slot ' : 'Check ') + (index + 1) + ', ' + clock[index] + ', ' + result}
                aria-current={step === index ? 'step' : undefined}
                className={code === null ? 'replay-gap' : code === 200 ? 'replay-pass' : 'replay-fail'}
                onClick={() => seek(index)}
              >
                {clock[index]}
                <strong>{theme ? result : code}</strong>
              </button>
            )
          })}
        </div>
        {theme ? (
          <dl className="reading">
            <div><dt>Selected time</dt><dd>{clock[step]}</dd></div>
            <div><dt>Checks passed</dt><dd>{current.passed} of {current.checked}</dd></div>
            <div><dt>Incident</dt><dd>{current.incident}</dd></div>
          </dl>
        ) : explanation}
        <div className="transport">
          {theme && (
            <>
              <button aria-label="Previous check" disabled={!step} onClick={() => seek(step - 1)}>←</button>
              <button onClick={() => {
                if (finished) seek(0)
                setPlaying(!playing)
              }}>
                {playing ? 'Pause' : finished ? 'Replay' : 'Play'}
              </button>
            </>
          )}
          <button type="button" className="replay-next" onClick={() => seek(finished ? 0 : step + 1)}>
            {finished ? 'Restart' : 'Next check'}
          </button>
        </div>
        {theme && (
          <>
            <CompareRules scenario={scenario} threshold={threshold} choose={(rule, index) => seek(index, rule)} />
            {link && <CopyScenario key={link} link={link} pause={() => setPlaying(false)} />}
          </>
        )}
      </div>
    </>
  )
}

export function Simulator({ theme }: { theme: Theme }) {
  return <Playback theme={theme} />
}

export function IncidentReplay({ waiting = false }: { waiting?: boolean }) {
  const [expanded, setExpanded] = useState<boolean | null>(null)
  const [slowStart, setSlowStart] = useState(false)
  // Make the demo available during a cold start without interrupting a visitor
  // who has started stepping through it or explicitly closed the panel.
  useEffect(() => {
    if (!waiting || expanded !== null) return
    const timer = setTimeout(() => setSlowStart(true), 1800)
    return () => clearTimeout(timer)
  }, [waiting, expanded])
  const open = expanded ?? (waiting && slowStart)

  return (
    <details className="replay" open={open}>
      <summary onClick={event => {
        event.preventDefault()
        setExpanded(!open)
      }}>
        <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none">
          <path d="M4 5v5h5M4 10a8.5 8.5 0 1 1 1.5 7" stroke="currentColor" strokeWidth="2" />
          <path d="M10 8.5v7l6-3.5z" fill="currentColor" />
        </svg>
        Replay an incident
        <span>Simulation</span>
      </summary>
      <div onFocusCapture={() => setExpanded(true)} onClick={() => setExpanded(true)}>
        <Playback />
      </div>
    </details>
  )
}
