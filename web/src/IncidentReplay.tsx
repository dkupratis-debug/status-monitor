import { useEffect, useState } from 'react'
import { RailScene, type Theme } from './RailScene.tsx'
import { clock, scenarios, simulate, type Scenario } from './replayModel.ts'
import './replay.css'

function Playback({ theme }: { theme?: Theme }) {
  const [scenario, setScenario] = useState<Scenario>('outage')
  const [threshold, setThreshold] = useState(2)
  const [step, setStep] = useState(0)
  const [playing, setPlaying] = useState(false)
  const { codes } = scenarios[scenario]
  const current = simulate(scenario, step, threshold)
  const finished = step === codes.length - 1

  useEffect(() => {
    if (!playing || finished) return
    const timer = setTimeout(() => {
      setStep(step + 1)
      if (step + 2 === codes.length) setPlaying(false)
    }, 3200)
    return () => clearTimeout(timer)
  }, [step, playing, finished, codes.length])

  function seek(index: number) {
    setPlaying(false)
    setStep(index)
  }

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
                <select value={scenario} onChange={event => {
                  setScenario(event.target.value as Scenario)
                  seek(0)
                }}>
                  {Object.entries(scenarios).map(([key, item]) => (
                    <option key={key} value={key}>{item.label}</option>
                  ))}
                </select>
              </label>
              <label>Open after
                <select value={threshold} onChange={event => {
                  setThreshold(Number(event.target.value))
                  setPlaying(false)
                }}>
                  <option value="1">1 failure</option>
                  <option value="2">2 failures</option>
                  <option value="3">3 failures</option>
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
                if (finished) setStep(0)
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
