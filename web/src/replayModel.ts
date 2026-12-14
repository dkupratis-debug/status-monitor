// Every fixture uses five-minute slots. Missing observations don't count as failures.
export const scenarios = {
  outage: { label: 'Outage & recovery', codes: [200, 503, 503, 200], preview: 'two failures and a recovery' },
  sustained: { label: 'Sustained failure', codes: [200, 503, 503, 503], preview: 'three failures in a row' },
  limit: { label: 'Rate limit', codes: [200, 429, 200, 200], preview: 'one rate-limited request' },
  gap: { label: 'Missed checks', codes: [200, null, null, null], preview: 'a gap in its records' },
}

export type Scenario = keyof typeof scenarios
export const clock = ['09:00', '09:05', '09:10', '09:15']
export const thresholds = [1, 2, 3]

export function replaySettings(hash: string) {
  const prefix = '#simulate?'
  const params = new URLSearchParams(hash.startsWith(prefix) ? hash.slice(prefix.length) : '')
  const key = params.get('scenario')
  const scenario = key && Object.hasOwn(scenarios, key) ? key as Scenario : 'outage'
  const step = scenarios[scenario].codes.findIndex((_, index) => String(index) === params.get('step'))
  const threshold = thresholds.find(value => String(value) === params.get('threshold')) ?? 2
  return { scenario, step: Math.max(0, step), threshold }
}

// The rule fires at "opened", but incident duration counts from "start".
export function evaluateRule(scenario: Scenario, step: number, threshold: number) {
  const codes = scenarios[scenario].codes.slice(0, step + 1)
  const code = codes[step]
  let streak = 0
  let firstFailure = -1
  let passed = 0
  let start = -1
  let opened = -1
  let end = -1
  let last = 0
  for (const [index, result] of codes.entries()) {
    if (result === null) continue
    last = index
    if (result === 200) {
      passed++
      streak = 0
      if (start >= 0 && end < 0) end = index
    } else {
      if (streak === 0) firstFailure = index
      streak++
      if (streak === threshold) {
        start = firstFailure
        opened = index
      }
    }
  }

  const checked = codes.filter(result => result !== null).length
  const age = (step - last) * 5
  return { code, passed, checked, age, start, opened, end, streak }
}

export function simulate(scenario: Scenario, step: number, threshold: number) {
  const { code, passed, checked, age, start, opened, end, streak } = evaluateRule(scenario, step, threshold)
  if (age >= 15) return {
    title: 'Status unknown', signal: 'caution', incident: 'None', passed, checked,
    detail: 'The last result is 15 minutes old. The dashboard flags the gap. No failed check was recorded.',
  } as const
  if (code === null) return {
    title: 'Check missing', signal: 'caution', incident: 'None', passed, checked,
    detail: 'No result arrived. The last success was ' + age + ' minutes ago. At 15 minutes it becomes overdue.',
  } as const
  if (end >= 0) return {
    title: 'Incident resolved', signal: 'clear', incident: 'Resolved', passed, checked,
    detail: 'A successful check closed the incident. It lasted ' + (end - start) * 5 +
      ' minutes, from ' + clock[start] + ' to ' + clock[end] + '.',
  } as const
  if (start >= 0) return {
    title: step === opened ? 'Incident opened' : 'Incident ongoing',
    signal: 'stop', incident: 'Open', passed, checked,
    detail: step === opened
      ? (threshold === 1 ? 'One failure is enough.' : 'The last ' + threshold + ' checks failed.') +
        ' The incident starts at the first failure at ' + clock[start] + '.'
      : 'The incident remains open. A new failure updates the same incident until a check passes.',
  } as const
  if (streak) return {
    title: streak === 1 ? 'First failure' : 'Another failure', signal: 'caution', incident: 'None', passed, checked,
    detail: (code === 429 ? 'The API rate-limited the request. ' : 'The API returned a server error. ') +
      'Opening an incident takes ' + threshold + ' consecutive failures.',
  } as const
  if (passed < checked) return {
    title: 'Back online', signal: 'clear', incident: 'None', passed, checked,
    detail: 'A successful check reset the failure streak before it reached the threshold. No incident opened.',
  } as const
  return {
    title: 'Service reachable', signal: 'clear', incident: 'None', passed, checked,
    detail: 'The Depot API responded. Step through the next 15 minutes to see how the monitor handles ' +
      scenarios[scenario].preview + '.',
  } as const
}
