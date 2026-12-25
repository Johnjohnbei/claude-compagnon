import { expect, mock, test } from 'claude-code/testing'
import type { ErrorEntry, Ledger } from '../types'
import { FRAME_MS } from '../hooks/session-tracking'
import { activeAgents, activityOf, DONE_MS, FRESH_FAILURE_MS, hasFreshFailure, isBusy, isFinished, isInFlight, isLong, isMoving, isStuck, moodOf, STUCK_MS } from '../hooks/mood'
import { elapsedLabel, clockLabel } from '../hooks/logic'
import { shapeOf, PANE, LIVE, STATE, OPEN, mockState, startSession, animationHarness, notify, complete, notifyFrom, completeFrom } from './harness'

test('a failed refresh is recorded and shown on the status line, a good loop adds nothing, and the 15 s loop keeps going', async ($, on) => {
  const clock = mock.clock(on, { now: LIVE })
  const store = new Map<string, unknown>()
  on('store.get', (_, e) => ({ value: store.get((e as unknown as { key: string }).key) }))
  on('store.set', (_, e) => {
    const { key, value } = e as unknown as { key: string; value: unknown }
    store.set(key, value)
    return { value: undefined }
  })
  mock.env(on, { USERPROFILE: 'C:/home/someone', TEMP: 'C:/tmp' })
  let isAgentListDown = false
  on('session.id', () => ({ value: 'session-1' }))
  on('session.root', () => ({ value: 'C:/work/repo' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.usage', () => ({ value: { context: { percent: 10, tokens: 20_000, window: 200_000 }, rateLimits: [], cost: { usd: 0 }, startedAt: LIVE } }))
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('command.register', () => ({ value: { command: 'compagnon' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('fs.read', () => {
    throw new Error('no relay file') // refreshCache reads that as "no status line relay yet", not as a failure
  })
  on('agent.list', () => {
    // a hook of the test's that throws is skipped: the call then rejects, as an engine call without an answer does
    if (isAgentListDown) throw new Error('agent list down')
    return { value: [] }
  })
  on('session.start', () => ({ cwd: 'C:/work/repo' }))
  await $.session.start({ cwd: 'C:/work/repo', surface: 'terminal', isInteractive: true })
  await clock.settle()
  const errorLog = async () => (store.get('errorLog') ?? []) as ErrorEntry[]
  expect(await errorLog()).toEqual([])
  await clock.advance(15_000)
  expect(await errorLog()).toEqual([]) // a loop that succeeds adds nothing
  isAgentListDown = true
  await clock.advance(15_000)
  const log = await errorLog()
  expect(log.length).toBe(1)
  expect(log[0]?.message).toBe('no implementation for agent.list')
  expect(log[0]?.session).toBe('session-1')
  isAgentListDown = false
  await clock.advance(15_000)
  expect((await errorLog()).length).toBe(1)
  isAgentListDown = true
  await clock.advance(15_000)
  expect((await errorLog()).length).toBe(2) // the loop went on past the first error
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // compact: the Errors row says how many, in red with ✕; unfolded, the card says the last one
  const row = await ui.find({ type: 'Text', text: /^Errors {5}✕ 2/ })
  expect(row?.text).toMatch(/✕ 2/)
  await ui.press({ key: 'expand' })
  const line = /^✕ 2 errors, last: no implementation for agent\.list$/
  expect((await ui.find({ type: 'Text', text: line }))?.props.color).toBe('error')
  await ui.unmount()
  const band = await $.ui.mount({
    plugin: 'compagnon',
    component: 'AbovePrompt',
    surface: 'terminal',
    props: { hasSurvey: false, isWorking: false, maxRows: 3, bodyColumns: 90, scroll: { offset: 0, bodyRows: 3 }, view: {} },
  } as never)
  expect((await band.find({ type: 'Text', text: /· ✕ 2$/ }))?.text).toMatch(/✕ 2$/)
  await band.unmount()
  // `/compagnon errors` lists them with their date and time
  const listed = (await $.command.run({ command: 'compagnon', args: 'errors' } as never)) as { text?: string }
  expect(listed.text?.split('\n')[0]).toBe('2 errors (last 20 kept, newest last):')
  expect(listed.text?.split('\n')[2]).toMatch(/^\d{2}\/\d{2}\/\d{4}, \d{2}:\d{2} {2}no implementation for agent\.list$/)
})

test('the band and the status line count the same active agents: an ended one (completed, failed, killed) is not active', async ($, on) => {
  const statuses = ['running', 'waiting', 'idle', 'pending', 'completed', 'failed', 'killed']
  const everyStatus = statuses.map((status, i) => ({ id: `a${i}`, label: `agent ${status}`, type: 'general-purpose', status, firstSeen: LIVE - 60_000 }))
  expect(activeAgents(everyStatus).map(a => a.status)).toEqual(['running', 'waiting'])
  for (const status of ['completed', 'failed', 'killed']) expect(isFinished(status)).toBe(true)
  const state: Record<string, unknown> = { ...OPEN, agents: everyStatus }
  const arrays = ['running', 'background', 'agents', 'repos', 'usedRepos', 'collisions', 'tasks', 'journal', 'costs', 'ctxParts']
  on('state.get', (_, e) => {
    const key = (e as unknown as { key: string }).key
    const fallback = arrays.includes(key) ? [] : ['lastTurnEnd', 'tick', 'costMark'].includes(key) ? 0 : key === 'seen' ? {} : key === 'advisor' ? { calls: 0, lastAt: 0, pending: 0 } : ['isProjectsOpen', 'isWorking'].includes(key) ? false : null
    return { value: { value: { shape: shapeOf(key), value: key in state ? state[key] : fallback }, version: 1 } }
  })
  on('store.get', () => ({ value: undefined }))
  on('clock.now', () => ({ value: LIVE }))
  on('session.id', () => ({ value: 'session-1' }))
  const band = await $.ui.mount({
    plugin: 'compagnon',
    component: 'AbovePrompt',
    surface: 'terminal',
    props: { hasSurvey: false, isWorking: false, maxRows: 3, bodyColumns: 90, scroll: { offset: 0, bodyRows: 3 }, view: {} },
  } as never)
  const bandCount = (await band.find({ type: 'Text', text: /agents \d+$/ }))?.text.match(/agents (\d+)$/)?.[1]
  await band.unmount()
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const lineCount = (await pane.find({ type: 'Text', text: /agents \[\d+ active\]/ }))?.text.match(/agents \[(\d+) active\]/)?.[1]
  // the failed agent has its own FAILED line (red); idle and pending teammates are not in flight: 2 agents and the Bash call run
  expect((await pane.find({ type: 'Text', text: /^RUNNING {2}1 tool · 2 agents$/ }))?.text).toMatch(/2 agents/)
  expect((await pane.find({ type: 'Text', text: /^agent failed · agent failed · / }))?.props.color).toBe('error')
  await pane.unmount()
  expect(bandCount).toBe('2')
  expect(lineCount).toBe(bandCount)
})

test('the activity reads working while a turn or an agent runs, done for a few seconds after, then nothing', async ($, on) => {
  const agent = { status: 'running', firstSeen: LIVE - 134_000 }
  expect(activityOf(0, 0, [agent], LIVE)).toEqual({ state: 'working', since: LIVE - 134_000 })
  expect(activityOf(LIVE - 20_000, 0, [], LIVE)).toEqual({ state: 'working', since: LIVE - 20_000 })
  expect(activityOf(LIVE - 20_000, 0, [agent], LIVE)).toEqual({ state: 'working', since: LIVE - 134_000 }) // the earliest start
  const ended = { status: 'completed', firstSeen: LIVE - 134_000, endedAt: LIVE - 3_000 }
  expect(activityOf(0, 0, [ended], LIVE)).toEqual({ state: 'done', at: LIVE - 3_000 })
  expect(activityOf(0, LIVE - 2_000, [], LIVE)).toEqual({ state: 'done', at: LIVE - 2_000 }) // a main turn that just ended
  expect(activityOf(0, 0, [ended], LIVE - 3_000 + DONE_MS)).toBe(null)
  expect(activityOf(0, 0, [], LIVE)).toBe(null) // nothing ever ran
  expect(elapsedLabel(134_000)).toBe('2m14')
  expect(elapsedLabel(5_400_000)).toBe('90m00')
  // the pane: the status line and the Process card say it, then it goes
  let now = LIVE
  const base = { ...STATE, running: [], tasks: [], goal: null, collisions: [] }
  let state: Record<string, unknown> = { ...base, isExpanded: true, agents: [{ id: 'a1', label: 'Survey', type: 'general-purpose', ...agent }] }
  mockState(on, () => state, () => now)
  let ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.findAll({ type: 'Text', text: /^. Claude is working · 2m14$/ })).length).toBe(1) // the head
  await ui.unmount()
  state = { ...base, agents: [{ id: 'a1', label: 'Survey', type: 'general-purpose', ...ended }] }
  ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /^✓ Turn done · 3 s ago$/ }))?.text).toBe('✓ Turn done · 3 s ago')
  expect((await ui.find({ type: 'Text', text: /^DONE {2}✓ general-purpose 2m11$/ }))?.props.color).toBe('success')
  await ui.unmount()
  now = LIVE + DONE_MS
  ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /Turn done|working/ })).toBe(undefined)
  expect((await ui.find({ type: 'Text', text: /^done {2}✓ general-purpose/ }))?.props.dimColor).toBe(true) // then one grey line
  await ui.unmount()
})

test('the pane remembers e between sessions: unfolded last time, it reopens unfolded', async ($, on) => {
  const store = new Map<string, unknown>()
  await startSession($, on, store)
  const first = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await first.findAll({ type: 'Text', text: /^╭─/ })).toEqual([])
  await first.press({ key: 'expand' })
  expect(store.get('paneExpanded')).toBe(true)
  await first.unmount()
})

test('a new session opens unfolded when the store says paneExpanded, and compact otherwise', async ($, on) => {
  await startSession($, on, new Map([['paneExpanded', true]]))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /^╭─ Model ─/ }))?.text).toMatch(/^╭─ Model ─/)
  await ui.press({ key: 'expand' }) // folding is remembered too
  expect((await ui.find({ type: 'Button', key: 'expand' }))?.props.label).toBe('expand')
  await ui.unmount()
})

test('a broken store leaves the pane compact and raises nothing', async ($, on) => {
  const store = new Map<string, unknown>([['paneExpanded', true]])
  await startSession($, on, store, true)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.findAll({ type: 'Text', text: /^╭─/ })).toEqual([])
  await ui.press({ key: 'expand' }) // the toggle itself still works, only its memory fails
  expect(store.get('paneExpanded')).toBe(true) // untouched: nothing was written
  await ui.unmount()
})

test('the mood is derived by priority: error, then waiting for you, then work, then done, else idle', async () => {
  const working = { state: 'working', since: LIVE - 5_000 } as const
  const done = { state: 'done', at: LIVE - 2_000 } as const
  expect(moodOf({ isFailed: false, isWaiting: false, activity: working })).toBe('work')
  expect(moodOf({ isFailed: false, isWaiting: false, activity: done })).toBe('done')
  expect(moodOf({ isFailed: false, isWaiting: false, activity: null })).toBe('idle')
  // waiting beats work and done; a failure beats everything
  expect(moodOf({ isFailed: false, isWaiting: true, activity: working })).toBe('wait')
  expect(moodOf({ isFailed: false, isWaiting: true, activity: done })).toBe('wait')
  expect(moodOf({ isFailed: true, isWaiting: true, activity: working })).toBe('error')
  expect(moodOf({ isFailed: true, isWaiting: false, activity: null })).toBe('error')
  // a turn that ended badly is an error, an interrupted one is rest, only an answer is done
  const ended = (reason: 'aborted' | 'refusal' | 'error') => ({ state: 'ended', at: LIVE - 2_000, reason }) as const
  expect(moodOf({ isFailed: false, isWaiting: false, activity: ended('error') })).toBe('error')
  expect(moodOf({ isFailed: false, isWaiting: false, activity: ended('refusal') })).toBe('error')
  expect(moodOf({ isFailed: false, isWaiting: false, activity: ended('aborted') })).toBe('idle')
})

test('the pane moves while something is in flight or a permission waits, whatever the mood says', async () => {
  expect(isMoving({ isWaiting: false, isBusy: true })).toBe(true)
  expect(isMoving({ isWaiting: true, isBusy: false })).toBe(true)
  expect(isMoving({ isWaiting: false, isBusy: false })).toBe(false)
  expect(isBusy(LIVE - 5_000, [], LIVE)).toBe(true) // a main turn
  expect(isBusy(0, [], LIVE)).toBe(false)
  // an agent failed beside one that runs: the mood is error, yet something is in flight and the redraw goes on
  const mixed = [{ status: 'failed', firstSeen: LIVE - 90_000, endedAt: LIVE - 60_000 }, { status: 'running', firstSeen: LIVE - 30_000 }]
  expect(isBusy(0, mixed, LIVE)).toBe(true)
  // a turn that ended in an error, with an agent still running: the face says error, the pane keeps moving
  expect(activityOf(0, LIVE - 3_000, [{ status: 'running', firstSeen: LIVE - 30_000 }], LIVE, 'error')).toEqual({ state: 'ended', at: LIVE - 3_000, reason: 'error' })
  expect(isBusy(0, [{ status: 'running', firstSeen: LIVE - 30_000 }], LIVE)).toBe(true)
})

test('an agent run starts when it enters running, a stuck one keeps nothing alive, and an idle teammate is not stuck', async () => {
  const woken = { status: 'running', firstSeen: LIVE - 40 * 60_000, runStart: LIVE - 20_000 }
  expect(activityOf(0, 0, [woken], LIVE)).toEqual({ state: 'working', since: LIVE - 20_000 }) // 20 s, not 40 min
  expect(isStuck(woken, LIVE)).toBe(false)
  const dead = { status: 'running', firstSeen: LIVE - 40 * 60_000, runStart: LIVE - STUCK_MS - 1, isPaneTeammate: true } // a teammate pane that died stays running
  expect(isStuck(dead, LIVE)).toBe(true)
  // a subagent has a real loop: 12 minutes of work is work, the face stays on it and the pane keeps moving (amber is only a look)
  const long = { status: 'running', firstSeen: LIVE - 12 * 60_000 }
  expect(isLong(long, LIVE)).toBe(true)
  expect(isStuck(long, LIVE)).toBe(false)
  expect(isBusy(0, [long], LIVE)).toBe(true)
  expect(activityOf(0, 0, [long], LIVE)).toEqual({ state: 'working', since: LIVE - 12 * 60_000 })
  expect(isBusy(0, [dead], LIVE)).toBe(false)
  expect(activityOf(0, 0, [dead], LIVE)).toBe(null)
  expect(isStuck({ status: 'idle', firstSeen: LIVE - 40 * 60_000 }, LIVE)).toBe(false)
  // a main turn in flight still counts, with the stuck agent beside it
  expect(activityOf(LIVE - 5_000, 0, [dead], LIVE)).toEqual({ state: 'working', since: LIVE - 5_000 })
})

test('an in-process teammate has a real loop: 12 minutes running is work, only a pane teammate can stand stale', async () => {
  const inProcess = { status: 'running', firstSeen: LIVE - 12 * 60_000, isPaneTeammate: false }
  expect(isStuck(inProcess, LIVE)).toBe(false)
  expect(isBusy(0, [inProcess], LIVE)).toBe(true)
  expect(activityOf(0, 0, [inProcess], LIVE)).toEqual({ state: 'working', since: LIVE - 12 * 60_000 })
})

test('a teammate that is idle or pending is not in flight: it neither works nor moves the pane', async () => {
  for (const status of ['idle', 'pending']) {
    expect(isInFlight(status)).toBe(false)
    expect(isFinished(status)).toBe(false)
    expect(activityOf(0, 0, [{ status, firstSeen: LIVE - 60_000 }], LIVE)).toBe(null)
  }
  expect(['running', 'waiting'].every(isInFlight)).toBe(true)
  expect(activeAgents(['pending', 'running', 'waiting', 'idle', 'completed'].map(status => ({ status })))).toEqual([{ status: 'running' }, { status: 'waiting' }])
})

test('a failure is fresh for the turn in flight, or for two minutes when none runs', async () => {
  expect(hasFreshFailure([], 0, LIVE)).toBe(false)
  expect(hasFreshFailure([LIVE - 10_000], LIVE - 30_000, LIVE)).toBe(true) // during this turn
  expect(hasFreshFailure([LIVE - 40_000], LIVE - 30_000, LIVE)).toBe(false) // an earlier turn's
  expect(hasFreshFailure([LIVE - 100_000], 0, LIVE)).toBe(true) // no turn: the last two minutes
  expect(hasFreshFailure([LIVE - FRESH_FAILURE_MS - 1], 0, LIVE)).toBe(false)
  expect(clockLabel(41 * 60_000 + 8_000)).toBe('41:08')
})

test('how the main turn ended decides what is shown: only an answer is done', async () => {
  expect(activityOf(0, LIVE - 3_000, [], LIVE, 'answer')).toEqual({ state: 'done', at: LIVE - 3_000 })
  expect(activityOf(0, LIVE - 3_000, [], LIVE, 'aborted')).toEqual({ state: 'ended', at: LIVE - 3_000, reason: 'aborted' })
  expect(activityOf(0, LIVE - 3_000, [], LIVE + DONE_MS, 'aborted')).toBe(null) // an interruption fades with the done
  expect(activityOf(0, LIVE - 3_000, [], LIVE + DONE_MS, 'error')).toEqual({ state: 'ended', at: LIVE - 3_000, reason: 'error' }) // a failure stays two minutes
  expect(activityOf(0, LIVE - 3_000, [], LIVE + FRESH_FAILURE_MS, 'refusal')).toBe(null)
  // an agent that ended after the turn does not mask how the turn ended
  const later = [{ status: 'completed', firstSeen: LIVE - 9_000, endedAt: LIVE - 1_000 }]
  expect(activityOf(0, LIVE - 3_000, later, LIVE, 'error')).toEqual({ state: 'ended', at: LIVE - 3_000, reason: 'error' })
  expect(activityOf(0, LIVE - 3_000, later, LIVE, 'refusal')).toEqual({ state: 'ended', at: LIVE - 3_000, reason: 'refusal' })
  expect(activityOf(0, LIVE - 3_000, later, LIVE, 'aborted')).toEqual({ state: 'ended', at: LIVE - 3_000, reason: 'aborted' })
  expect(activityOf(0, LIVE - 3_000, later, LIVE + DONE_MS, 'aborted')).toBe(null) // an interruption fades at 20 s, an error does not
})

test('the pane redraws about twice a second while a turn runs, stops when it ends, and writes neither atom nor store', async ($, on) => {
  const { clock, atoms, count } = animationHarness(on)
  await clock.settle()
  expect(count.redraws).toBe(0) // at rest nothing is redrawn
  await $.turn.start({ text: 'go', turnId: 't1' } as never)
  const writesAtStart = { atom: count.atomWrites, store: count.storeWrites }
  await clock.advance(2_000)
  expect(count.redraws).toBe(Math.floor(2_000 / FRAME_MS)) // a redraw per frame while the turn runs
  expect(FRAME_MS).toBeGreaterThanOrEqual(100) // the engine allows ten a second
  await clock.advance(1_000)
  expect(count.redraws).toBe(Math.floor(3_000 / FRAME_MS))
  // a frame is a redraw: three seconds of animation wrote nothing, to an atom or to the store
  expect({ atom: count.atomWrites, store: count.storeWrites }).toEqual(writesAtStart)
  // the turn ends (an answer): the loop stops at its next look, and no later redraw comes
  await $.turn.complete(complete('answer'))
  await clock.advance(FRAME_MS)
  const stopped = count.redraws
  await clock.advance(10_000)
  expect(count.redraws).toBe(stopped)
  expect(atoms.get('turnStartedAt')).toBe(0)
  expect(atoms.get('lastTurnReason')).toBe('answer')
})

test('a permission waiting is a wait that animates, an approved one no longer waits once the turn ends, and the loop stops', async ($, on) => {
  const { clock, atoms, count } = animationHarness(on)
  await clock.settle()
  await $.classic.Notification(notify('permission_prompt'))
  expect(atoms.get('waiting')).toMatchObject({ kind: 'permission_prompt' })
  const before = count.atomWrites
  await clock.advance(2_000)
  expect(count.redraws).toBe(Math.floor(2_000 / FRAME_MS)) // a wait moves with no turn at all
  expect(count.atomWrites).toBe(before)
  // the prompt was answered and the turn ended: the wait is cleared, the loop ends, nothing redraws after
  await $.turn.start({ text: 'go', turnId: 't1' } as never)
  await $.turn.complete(complete('answer'))
  expect(atoms.get('waiting')).toBe(null)
  await clock.advance(FRAME_MS)
  const stopped = count.redraws
  await clock.advance(10_000)
  expect(count.redraws).toBe(stopped)
})

test('a permission left waiting when the turn is interrupted is cleared too, and the reason is kept', async ($, on) => {
  const { clock, atoms } = animationHarness(on)
  await clock.settle()
  await $.classic.Notification(notify('permission_prompt'))
  await $.turn.complete(complete('aborted'))
  expect(atoms.get('waiting')).toBe(null)
  expect(atoms.get('lastTurnReason')).toBe('aborted')
})

test('an idle notice is rest: it records no wait, starts no loop and draws no waiting band', async ($, on) => {
  const { clock, atoms, count } = animationHarness(on)
  await clock.settle()
  await $.classic.Notification(notify('idle_prompt'))
  expect(atoms.get('waiting') ?? null).toBe(null)
  await clock.advance(5_000)
  expect(count.redraws).toBe(0)
  const band = await $.ui.mount({
    plugin: 'compagnon', component: 'AbovePrompt', surface: 'terminal',
    props: { hasSurvey: false, isWorking: false, maxRows: 3, bodyColumns: 90, scroll: { offset: 0, bodyRows: 3 }, view: {} },
  } as never)
  expect(await band.find({ type: 'Text', text: /waiting for you/ })).toBe(undefined)
  await band.unmount()
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await pane.find({ type: 'Text', text: /^FOR YOU$|Waiting for you/ })).toBe(undefined)
  await pane.unmount()
})

test('a collision question waits for you only while it is open, counted from the question itself', async ($, on) => {
  const other: Ledger = { id: 'other-session', title: 'refonte hub', updatedAt: LIVE, ended: false, files: { 'c:/r/a.ts': { path: 'C:/r/a.ts', at: LIVE - 5 * 60_000 } } }
  const { clock, atoms } = animationHarness(on, { 'other.json': JSON.stringify(other) })
  let askedWith: unknown = 'never asked'
  on('fs.list', () => ({ value: [{ name: 'other.json', kind: 'file', size: 10, modifiedAt: LIVE }] }) as never)
  on('fs.write', () => ({ value: undefined }) as never)
  on('session.root', () => ({ value: 'C:/r' }))
  on('session.surfaces', () => ({ value: ['terminal'] }) as never)
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('command.register', () => ({ value: { command: 'compagnon' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', () => ({ cwd: 'C:/r' }))
  on('tool.call', (_, e) => {
    if ((e as unknown as { tool: string }).tool !== 'AskUserQuestion') return { result: 'ok' } as never
    askedWith = atoms.get('collisionAsk') // what the pane reads while the question is open
    throw new Error('dismissed') // a dismissed question reads as Cancel
  })
  await $.session.start({ cwd: 'C:/r', surface: 'terminal', isInteractive: true })
  await clock.settle()
  await $.tool.call({ tool: 'Edit', file_path: 'C:/r/a.ts' } as never).catch(() => undefined)
  expect(askedWith).toEqual({ 'c:/r/a.ts': LIVE }) // the wait counts from the question, not from the other session's edit five minutes before
  expect(atoms.get('collisionAsk')).toEqual({}) // answered (here dismissed): nothing waits any more
})

test('a subagent that asked is settled by its own end, and its prompt is recorded with who asked', async ($, on) => {
  const { clock, atoms, count } = animationHarness(on)
  await clock.settle()
  await $.classic.Notification(notifyFrom('A'))
  expect(atoms.get('waiting')).toMatchObject({ kind: 'permission_prompt', agentId: 'A' })
  await clock.advance(1_000)
  expect(count.redraws).toBeGreaterThan(0)
  await $.turn.complete(completeFrom('A')) // A asked, the person denied, A ended: no main turn is involved
  expect(atoms.get('waiting')).toBe(null)
  await clock.advance(FRAME_MS)
  const stopped = count.redraws
  await clock.advance(10_000)
  expect(count.redraws).toBe(stopped) // the loop stopped with the wait
})

test('another agent ending does not answer a prompt: A asks, B ends, A\'s prompt stays', async ($, on) => {
  const { clock, atoms } = animationHarness(on)
  await clock.settle()
  await $.classic.Notification(notifyFrom('A'))
  await $.turn.complete(completeFrom('B'))
  expect(atoms.get('waiting')).toMatchObject({ agentId: 'A' })
})

test('the main loop\'s prompt survives a background agent ending, and only the main turn settles it', async ($, on) => {
  const { clock, atoms } = animationHarness(on)
  await clock.settle()
  await $.classic.Notification(notifyFrom()) // raised by the main loop: no agent id
  expect(atoms.get('waiting')).not.toHaveProperty('agentId')
  await $.turn.complete(completeFrom('bg-1'))
  expect(atoms.get('waiting')).toMatchObject({ kind: 'permission_prompt' })
  await $.turn.complete(complete('answer'))
  expect(atoms.get('waiting')).toBe(null)
})

test('after a /clear an agent the engine still lists as failed is not a fresh failure', async ($, on) => {
  const { clock, atoms, lists } = animationHarness(on)
  on('classic.SessionStart', () => ({}) as never)
  lists.agents = [{ id: 'old', description: 'lint pass', type: 'lint', status: 'failed' }]
  await clock.settle()
  await $.classic.SessionStart({ source: 'clear' } as never)
  await $.turn.start({ text: 'go', turnId: 't1' } as never)
  await $.turn.complete(complete('answer')) // refreshes the agents from the list, as the poll does
  expect(atoms.get('agents')).toEqual([]) // the old failure is not read back, nor made fresh by this poll
  lists.agents = [...lists.agents, { id: 'new', description: 'tests', type: 'verify', status: 'failed' }]
  await $.turn.start({ text: 'again', turnId: 't2' } as never)
  await $.turn.complete(complete('answer'))
  expect((atoms.get('agents') as Array<{ id: string }>).map(x => x.id)).toEqual(['new']) // one that fails after the clear still counts
})

test('a /clear starts clean: no failed agent from before, no collision question left open', async ($, on) => {
  const { clock, atoms } = animationHarness(on)
  on('classic.SessionStart', () => ({}) as never)
  atoms.set('agents', [{ id: 'f1', label: 'lint', type: 'lint', status: 'failed', firstSeen: LIVE - 9_000, endedAt: LIVE - 1_000 }])
  atoms.set('collisionAsk', { 'c:/r/a.ts': LIVE - 1_000 })
  await clock.settle()
  await $.classic.SessionStart({ source: 'clear' } as never)
  expect(atoms.get('agents')).toEqual([])
  expect(atoms.get('collisionAsk')).toEqual({})
})

test('two collision questions open on two files: answering the first leaves the second waiting', async ($, on) => {
  const others: Ledger = { id: 'other-session', title: 'refonte hub', updatedAt: LIVE, ended: false, files: { 'c:/r/a.ts': { path: 'C:/r/a.ts', at: LIVE - 300_000 }, 'c:/r/b.ts': { path: 'C:/r/b.ts', at: LIVE - 300_000 } } }
  const { clock, atoms } = animationHarness(on, { 'other.json': JSON.stringify(others) })
  on('fs.list', () => ({ value: [{ name: 'other.json', kind: 'file', size: 10, modifiedAt: LIVE }] }) as never)
  on('fs.write', () => ({ value: undefined }) as never)
  on('session.root', () => ({ value: 'C:/r' }))
  on('session.surfaces', () => ({ value: ['terminal'] }) as never)
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('command.register', () => ({ value: { command: 'compagnon' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', () => ({ cwd: 'C:/r' }))
  on('tool.call', async (_, e) => {
    const call = e as unknown as { tool: string; questions?: Array<{ question: string }> }
    if (call.tool !== 'AskUserQuestion') return { result: 'ok' } as never
    await clock.sleep(JSON.stringify(call).includes('a.ts') ? 1_000 : 3_000) // the first file is answered first
    throw new Error('dismissed')
  })
  await $.session.start({ cwd: 'C:/r', surface: 'terminal', isInteractive: true })
  await clock.settle()
  const edits = [$.tool.call({ tool: 'Edit', file_path: 'C:/r/a.ts' } as never).catch(() => undefined), $.tool.call({ tool: 'Edit', file_path: 'C:/r/b.ts' } as never).catch(() => undefined)]
  await clock.advance(100)
  expect(Object.keys(atoms.get('collisionAsk') as object).sort()).toEqual(['c:/r/a.ts', 'c:/r/b.ts'])
  await clock.advance(1_500) // a.ts answered
  expect(Object.keys(atoms.get('collisionAsk') as object)).toEqual(['c:/r/b.ts']) // b.ts still waits
  await clock.advance(3_000)
  await Promise.all(edits)
  expect(atoms.get('collisionAsk')).toEqual({})
})

test('a pane the engine holds back on a narrow terminal is announced, never left invisible', async ($, on) => {
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push((e as unknown as { text: string }).text)
    return { value: undefined }
  })
  await startSession($, on, new Map(), false, {}, { isPlaced: false, reason: 'opened unasked: placed from 144 columns, 120 now' })
  for (let i = 0; i < 5; i++) await Promise.resolve()
  expect(toasts.some(t => t.includes('/compagnon'))).toBe(true)
})

test('no toast when the pane is drawn, nor when no surface is attached (claude -p)', async ($, on) => {
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push((e as unknown as { text: string }).text)
    return { value: undefined }
  })
  await startSession($, on, new Map(), false, {}, { isPlaced: false, reason: 'no-surface: no surface is attached' })
  for (let i = 0; i < 5; i++) await Promise.resolve()
  expect(toasts.filter(t => t.includes('/compagnon'))).toEqual([])
})

test('a compaction saves its summary as a handoff ready for c; too short, a subagent, a precompute or a skip saves nothing', async ($, on) => {
  const { clock, atoms } = animationHarness(on)
  const writes: Array<{ path: string; text: string }> = []
  const toasts: string[] = []
  let isDiskFull = false
  let compacted: { skip: string } | { messages: unknown[] } = { skip: 'off' }
  on('fs.write', (_, e) => {
    if (isDiskFull) throw new Error('ENOSPC')
    writes.push(e as unknown as { path: string; text: string })
    return { value: undefined } as never
  })
  on('ui.toast', (_, e) => {
    toasts.push((e as unknown as { text: string }).text)
    return { value: undefined }
  })
  on('classic.PostCompact', () => ({}) as never)
  on('session.compact', () => compacted as never)
  on('session.root', () => ({ value: 'C:/r' }))
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('command.register', () => ({ value: { command: 'compagnon' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', () => ({ cwd: 'C:/r' }))
  await $.session.start({ cwd: 'C:/r', surface: 'terminal', isInteractive: true })
  await clock.settle()
  const summary = `This session refactors the handoff flow of the compagnon plugin. ${'Decisions, files and next steps are listed here. '.repeat(5)}`
  await $.classic.PostCompact({ trigger: 'auto', compact_summary: 'Short summary.' } as never)
  await $.classic.PostCompact({ trigger: 'auto', compact_summary: summary, agent_id: 'a1' } as never) // a subagent's own transcript
  await $.session.compact({ trigger: 'precompute', messages: [] } as never)
  compacted = { messages: [{ role: 'user', text: summary, toolUses: [] }] }
  await $.session.compact({ trigger: 'precompute', messages: [] } as never) // computed ahead, installs nothing
  expect(writes).toEqual([])
  expect(atoms.get('handoff') ?? null).toBe(null)
  // a handoff asked by hand is still being written: the compaction's replaces it, the held message is kept
  atoms.set('handoff', { path: 'C:/old.md', state: 'writing', askedAt: LIVE, pending: 'my message', turnStarted: true })
  await $.classic.PostCompact({ trigger: 'auto', compact_summary: summary } as never)
  expect(writes.length).toBe(1)
  expect(writes[0]?.path.replace(/\\/g, '/')).toMatch(/\/\.claude\/mods-data\/compagnon\/handoffs\/2026-11-05-15-20-session-\.md$/)
  expect(writes[0]?.text.startsWith('# Handoff')).toBe(true)
  expect(writes[0]?.text).toContain(summary.trim())
  const ready = atoms.get('handoff') as { path: string }
  expect(ready.path.endsWith('handoffs/2026-11-05-15-20-session-.md')).toBe(true) // the file just written (the kit resolves the relative home of this test)
  expect({ ...ready, path: '' }).toEqual({ path: '', state: 'ready', askedAt: LIVE, pending: 'my message', turnStarted: false })
  expect(toasts.some(t => /Press c/.test(t))).toBe(true)
  // a write that fails says so and leaves the ready handoff alone; the compaction is never blocked
  isDiskFull = true
  await $.classic.PostCompact({ trigger: 'manual', compact_summary: summary } as never)
  expect(toasts.some(t => /^Handoff not written/.test(t))).toBe(true)
  expect(atoms.get('handoff')).toEqual(ready)
})
