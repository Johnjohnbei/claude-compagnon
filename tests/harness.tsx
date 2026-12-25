// Fixtures and engine stand-ins shared by the test files: no test here.
import { mock, type TestBody } from 'claude-code/testing'
import type { CacheInfo } from '../types'

/** The shape tag each atom is declared with (v2: the three whose value changed shape in 0.13.0). */
export const shapeOf = (key: string): string => (['waiting', 'agents', 'collisionAsk'].includes(key) ? 'v2' : 'v1')

export const NOW = Date.parse('2026-11-05T12:00:00Z')

export const warm = (recache: number, expiresIn = 1_800): CacheInfo => ({
  warm: true, caching: true, ttl: '1h', expiresAt: NOW / 1000 + expiresIn, recacheTokensIfCold: recache, hitRatio: 0.9,
})

export const PINNER = {
  name: 'pinner',
  tier: 'append' as const,
  register(on: Parameters<TestBody>[1]) {
    on('turn.step', async function* (_, e, next) {
      return yield* next({ ...e, model: 'claude-opus-5-5' })
    })
  },
}

export const PANE = {
  plugin: 'compagnon',
  component: 'Pane',
  requestId: 'compagnon',
  props: { title: 'Compagnon', isFocused: false, bodyColumns: 50, placement: 'dock', scroll: { offset: 0, bodyRows: 60 }, view: {} },
} as const

export const LIVE = Date.parse('2026-11-05T15:20:00Z')

export const ROUTES = [
  { at: LIVE - 90_000, source: 'keywords', tier: 'opus', effort: 'high', action: 'keep', head: 'il y a un bug sur la page profil' },
  { at: LIVE - 30_000, source: 'classifier', tier: 'sonnet', effort: 'medium', action: 'switch', head: 'change la couleur du lien' },
]

export const STATE: Record<string, unknown> = {
  usage: { model: 'claude-opus-5-5', contextPct: 74, contextTokens: 148_000, contextWindow: 200_000, limits: [{ kind: 'seven_day', percentUsed: 41, resetsAt: '2026-11-08T09:00:00Z' }], costUsd: 0 },
  cache: { warm: true, caching: true, ttl: '1h', expiresAt: LIVE / 1000 + 2_520, recacheTokensIfCold: 148_000, hitRatio: 0.93 },
  decision: { action: 'delegate', tier: 'sonnet', effort: 'medium', why: 'warm cache of 148k: Opus keeps the lead, work handed to a Sonnet subagent' },
  keepWarm: { until: LIVE + 7_200_000, pings: 2, lastPingAt: LIVE - 600_000, stopped: null },
  running: [{ id: 't1', tool: 'Bash', label: 'npx vitest run', start: LIVE - 150_000 }],
  agents: [
    { id: 'a1', label: 'Survey cache keeper', type: 'general-purpose', status: 'running', firstSeen: LIVE - 200_000 },
    { id: 's1', label: 'cartographie', type: 'search', status: 'running', firstSeen: LIVE - 42_000 },
    { id: 'g1', label: 'sites d’appel', type: 'grep', status: 'completed', firstSeen: LIVE - 60_000, endedAt: LIVE - 42_000 },
  ],
  repos: [
    { dir: 'C:/Users/me/GitHub/projet-c', name: 'projet-c', branch: 'main', ahead: 2, behind: 0, dirty: 17, hasUpstream: true },
    { dir: 'C:/Users/me/GitHub/projet-d', name: 'projet-d', branch: 'main', ahead: 0, behind: 0, dirty: 0, hasUpstream: true },
  ],
  usedRepos: ['C:/Users/me/GitHub/projet-c'],
  collisions: [{ file: 'Bouton.tsx', who: 'refonte hub mobile', at: LIVE - 420_000 }],
  goal: { condition: 'les 18 warnings exhaustive-deps corrigés, gates verts', startedAt: LIVE - 1_800_000 },
  seen: { opus: 'claude-opus-5-5', sonnet: 'claude-sonnet-5-5', haiku: 'claude-haiku-5-5' },
  advisor: { calls: 2, lastAt: LIVE - 120_000, pending: 0 },
  costs: [
    { at: LIVE - 600_000, usd: 0.08, tier: 'sonnet', advisorCalls: 0 },
    { at: LIVE - 300_000, usd: 0.21, tier: 'sonnet', advisorCalls: 1 },
  ],
  ctxParts: [
    { name: 'System tools', tokens: 27908 },
    { name: 'Skills', tokens: 9451 },
    { name: 'System prompt', tokens: 1987 },
    { name: 'Messages', tokens: 3717 },
  ],
  journal: [
    { at: LIVE - 60_000, kind: 'advisor', text: 'consulted' },
    { at: LIVE - 30_000, kind: 'route', text: 'Debugging: Opus, effort high' },
  ],
  tasks: [
    { id: '1', subject: 'Lot A', status: 'completed' },
    { id: '2', subject: 'Lot B', status: 'completed' },
    { id: '3', subject: 'Revue à l’aveugle', status: 'in_progress' },
    { id: '4', subject: 'Commit et push', status: 'pending' },
  ],
}

/** The busy state with the pane unfolded (`e`): the full detail of every card. */
export const OPEN: Record<string, unknown> = { ...STATE, isExpanded: true }

/** The state hook a pane test uses, registered once: the state `of` gives at each read, each key's own default otherwise. */
export function mockState(on: Parameters<TestBody>[1], of: Record<string, unknown> | (() => Record<string, unknown>), now = () => LIVE) {
  const current = typeof of === 'function' ? of : () => of
  const arrays = ['running', 'background', 'agents', 'repos', 'usedRepos', 'collisions', 'tasks', 'journal', 'costs', 'ctxParts']
  on('state.get', (_, e) => {
    const key = (e as unknown as { key: string }).key
    const fallback = arrays.includes(key) ? [] : ['lastTurnEnd', 'tick', 'costMark', 'turnStartedAt'].includes(key) ? 0 : key === 'seen' ? {} : key === 'advisor' ? { calls: 0, lastAt: 0, pending: 0 } : ['isProjectsOpen', 'isWorking', 'isExpanded'].includes(key) ? false : null
    const state = current()
    return { value: { value: { shape: shapeOf(key), value: key in state ? state[key] : fallback }, version: 1 } }
  })
  on('store.get', (_, e) => ({ value: (e as unknown as { key: string }).key === 'routeLog' ? ROUTES : undefined }))
  on('clock.now', () => ({ value: now() }))
  on('session.id', () => ({ value: 'session-1' }))
}

/** A healthy session: nothing needs a look, a keep-warm and a scout running (the accent's two uses). */
export const HEALTHY: Record<string, unknown> = {
  ...STATE,
  usage: { model: 'claude-opus-5-5', contextPct: 32, contextTokens: 64_000, contextWindow: 200_000, limits: [{ kind: 'seven_day', percentUsed: 20, resetsAt: '2026-11-08T09:00:00Z' }], costUsd: 0 },
  running: [], collisions: [], costs: [{ at: LIVE - 600_000, usd: 0.08, tier: 'sonnet', advisorCalls: 0 }],
  agents: [{ id: 's1', label: 'cartographie', type: 'search', status: 'running', firstSeen: LIVE - 42_000 }],
  repos: [{ dir: 'C:/Users/me/GitHub/projet-c', name: 'projet-c', branch: 'main', ahead: 0, behind: 0, dirty: 3, hasUpstream: true }],
  journal: [{ at: LIVE - 30_000, kind: 'route', text: 'Debugging: Opus, effort high' }],
}

/** Mocks a session start over a store that may be pre-seeded, or broken for the `paneExpanded` key only (the rest of the pane needs the store); `e` presses are written to the same store. */
export async function startSession($: Parameters<TestBody>[0], on: Parameters<TestBody>[1], store: Map<string, unknown>, isStoreBroken = false, env: Record<string, string> = {}, opened: { isPlaced: true } | { isPlaced: false; reason: string } = { isPlaced: true }, live: { contextTokens?: number; relay?: string } = {}) {
  on('store.get', (_, e) => {
    const { key } = e as unknown as { key: string }
    if (isStoreBroken && key === 'paneExpanded') throw new Error('store down')
    return { value: store.get(key) }
  })
  on('store.set', (_, e) => {
    const { key, value } = e as unknown as { key: string; value: unknown }
    if (isStoreBroken && key === 'paneExpanded') throw new Error('store down')
    store.set(key, value)
    return { value: undefined }
  })
  mock.clock(on, { now: LIVE })
  mock.env(on, { USERPROFILE: 'C:/home/someone', TEMP: 'C:/tmp', ...env })
  on('session.id', () => ({ value: 'session-1' }))
  on('session.root', () => ({ value: 'C:/work/repo' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  const tokens = live.contextTokens ?? 20_000
  on('session.usage', () => ({ value: { context: { percent: Math.round((tokens / 200_000) * 100), tokens, window: 200_000 }, rateLimits: [], cost: { usd: 0 }, startedAt: LIVE } }))
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('command.register', () => ({ value: { command: 'compagnon' } }))
  on('ui.open', () => ({ value: opened }))
  on('fs.read', () => {
    if (live.relay) return { value: live.relay }
    throw new Error('no relay file')
  })
  on('agent.list', () => ({ value: [] }))
  on('session.start', () => ({ cwd: 'C:/work/repo' }))
  await $.session.start({ cwd: 'C:/work/repo', surface: 'terminal', isInteractive: true })
}

/** A session that asks for you, runs, failed and just finished: every section at once. */
export const BUSY_ALL: Record<string, unknown> = {
  ...STATE,
  waiting: { kind: 'permission_prompt', message: 'Claude needs your permission to use Bash', at: LIVE - 38_000 },
  handoff: { path: 'C:/home/handoffs/session-1.md', state: 'ready', askedAt: LIVE - 90_000, pending: '', turnStarted: false },
  background: [{ id: 'b1', type: 'shell', label: 'npm run dev', firstSeen: LIVE - 720_000 }],
  agents: [
    { id: 'a1', label: 'Survey cache keeper', type: 'general-purpose', status: 'running', firstSeen: LIVE - 200_000 },
    { id: 'a2', label: 'tsc and tests', type: 'verify', status: 'running', firstSeen: LIVE - 20_000, parentId: 'a1' },
    { id: 'a3', label: 'review the diff', type: 'reviewer', status: 'running', firstSeen: LIVE - 700_000 },
    { id: 'f1', label: 'lint pass', type: 'lint', status: 'failed', firstSeen: LIVE - 90_000, endedAt: LIVE - 60_000 },
    { id: 'c1', label: 'map', type: 'Explore', status: 'completed', firstSeen: LIVE - 90_000, endedAt: LIVE - 49_000 },
  ],
  turnStartedAt: LIVE - 134_000,
}

/** The engine under the plugin for the animation tests: a clock, atoms kept in a map, and counters of redraws, atom writes and store writes. */
export function animationHarness(on: Parameters<TestBody>[1], files: Record<string, string> = {}) {
  const clock = mock.clock(on, { now: LIVE })
  const atoms = new Map<string, unknown>()
  const versions = new Map<string, number>()
  const count = { redraws: 0, atomWrites: 0, storeWrites: 0 }
  on('ui.invalidate', () => {
    count.redraws += 1
    return { value: undefined } as never
  })
  on('store.set', () => {
    count.storeWrites += 1
    return { value: undefined }
  })
  const arrays = ['running', 'background', 'agents', 'repos', 'usedRepos', 'collisions', 'tasks', 'journal', 'costs', 'ctxParts']
  on('state.get', (_, e) => {
    const key = (e as unknown as { key: string }).key
    const fallback = arrays.includes(key) ? [] : ['lastTurnEnd', 'turnStartedAt', 'tick', 'costMark'].includes(key) ? 0 : key === 'seen' ? {} : key === 'advisor' ? { calls: 0, lastAt: 0, pending: 0 } : null
    return { value: { value: { shape: shapeOf(key), value: atoms.has(key) ? atoms.get(key) : fallback }, version: versions.get(key) ?? 1 } }
  })
  on('state.set', (_, e) => {
    const { key, value, ifVersion } = e as unknown as { key: string; value: { value: unknown }; ifVersion?: number }
    if (ifVersion !== undefined && ifVersion !== (versions.get(key) ?? 1)) return { value: { isSet: false, version: versions.get(key) ?? 1 } } as never // a write made on a stale read is refused, as the engine does
    count.atomWrites += 1
    atoms.set(key, value.value)
    versions.set(key, (versions.get(key) ?? 1) + 1)
    return { value: { isSet: true, version: versions.get(key) } } as never
  })
  on('store.get', () => ({ value: undefined }))
  on('session.id', () => ({ value: 'session-1' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.usage', () => ({ value: { context: { percent: 10, tokens: 20_000, window: 200_000 }, rateLimits: [], cost: { usd: 0 }, startedAt: LIVE } }))
  const lists = { agents: [] as unknown[] }
  on('agent.list', () => ({ value: lists.agents }) as never)
  on('fs.read', (_, e) => {
    const path = (e as unknown as { path: string }).path
    const hit = Object.entries(files).find(([name]) => path.endsWith(name))
    if (hit) return { value: hit[1] }
    throw new Error('no relay file')
  })
  on('env.get', () => ({ value: undefined }))
  on('turn.start', (_, e) => ({ turnId: (e as unknown as { turnId?: string }).turnId ?? 't1' }) as never)
  on('turn.complete', () => ({ text: '' }) as never)
  on('classic.Notification', () => ({}) as never)
  return { clock, atoms, count, lists }
}

export const notify = (type: string) => ({ notification_type: type, message: 'Claude needs your permission to use Bash' }) as never

export const complete = (reason: string) => ({ answer: '', durationMs: 1, isAborted: reason === 'aborted', turnId: 't1', reason }) as never

export const notifyFrom = (agentId?: string) => ({ notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash', ...(agentId ? { agent_id: agentId } : {}) }) as never

export const completeFrom = (agentId: string) => ({ ...(complete('answer') as object), agentId }) as never
