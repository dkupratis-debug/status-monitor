import { useState } from 'react'
import './replay.css'

const samples = [
  {
    time: '09:00', code: 200, title: 'Service reachable',
    detail: 'The fictional Depot API responds normally. Step through four checks to see how the default incident rule works.',
  },
  {
    time: '09:05', code: 503, title: 'First failure',
    detail: 'The service returns an error. The monitor records the failure and waits for a second one before opening an incident.',
  },
  {
    time: '09:10', code: 503, title: 'Incident opened',
    detail: 'Two failures in a row open one incident. Its start time goes back to the first failure at 09:05.',
  },
  {
    time: '09:15', code: 200, title: 'Incident resolved',
    detail: 'The next successful check closes the incident. The recorded outage lasted 10 minutes, from 09:05 to 09:15.',
  },
]

export function IncidentReplay() {
  const [step, setStep] = useState(0)
  const current = samples[step]
  const finished = step === samples.length - 1

  return (
    <details className="replay">
      <summary>
        <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none">
          <path d="M4 5v5h5M4 10a8.5 8.5 0 1 1 1.5 7" stroke="currentColor" strokeWidth="2" />
          <path d="M10 8.5v7l6-3.5z" fill="currentColor" />
        </svg>
        Replay an incident
        <span>Simulation</span>
      </summary>
      <div className="replay-body">
        <div className="replay-track" role="group" aria-label="Simulated HTTP checks">
          {samples.map(({ time, code }, index) => (
            <button
              key={time}
              type="button"
              aria-label={`Check ${index + 1}, ${time}, HTTP ${code}`}
              aria-current={step === index ? 'step' : undefined}
              className={code === 200 ? 'replay-pass' : 'replay-fail'}
              onClick={() => setStep(index)}
            >
              {time}
              <strong>{code}</strong>
            </button>
          ))}
        </div>
        <div aria-live="polite" aria-atomic="true">
          <strong>{step + 1} / {samples.length} · {current.title}</strong>
          <p>{current.detail}</p>
        </div>
        <button type="button" className="replay-next" onClick={() => setStep(finished ? 0 : step + 1)}>
          {finished ? 'Restart' : 'Next check'}
        </button>
      </div>
    </details>
  )
}
