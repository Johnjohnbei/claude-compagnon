import { expect, test } from 'claude-code/testing'
import type { ErrorEntry, Ledger, LogEntry } from '../types'
import { chargeReport, contextParts } from '../hooks/load-report'
import { asLedger, cacheFromRelay, cacheState, collisionFor, collisionsWith, costDelta, costSummary, ERROR_LOG_MAX, errorReport, errorSummary, errorText, goalProgress, keepWarmDue, lastSevenDays, LOG_MAX, needsColdGuard, parseStatus, pingMissed, pushError, pushLog, recordSample, sessionErrors, tokensOption, touchedRepos, ttlMs } from '../hooks/logic'
import { NOW, warm } from './harness'

test('the journal keeps the last dozen lines, each cut short', async () => {
  let list: LogEntry[] = []
  for (let i = 0; i < LOG_MAX + 5; i++) list = pushLog(list, { at: i, kind: 'route', text: `ligne ${i}` })
  expect(list.length).toBe(LOG_MAX)
  expect(list[0]?.text).toBe('ligne 5')
  expect(pushLog([], { at: 1, kind: 'route', text: `a\n${'x'.repeat(300)}` })[0]?.text.length).toBe(100)
})

test('a turn costs what the session figure moved by, and the advisor share is read off the turns it joined', async () => {
  expect(Math.round(costDelta(1.2, 1.5) * 100)).toBe(30)
  expect(costDelta(1.5, 0.2)).toBe(0) // a reload reads lower: never a negative cost
  const turns = [
    { at: 1, usd: 0.08, tier: 'sonnet' as const, advisorCalls: 0 },
    { at: 2, usd: 0.21, tier: 'sonnet' as const, advisorCalls: 1 },
  ]
  const s = costSummary(turns)
  expect(s.turns).toBe(2)
  expect(Math.round(s.totalUsd * 100)).toBe(29)
  expect(s.advisorTurns).toBe(1)
  expect(Math.round(s.advisorShare * 100)).toBe(72)
  expect(costSummary([])).toEqual({ turns: 0, totalUsd: 0, avgUsd: 0, advisorTurns: 0, advisorUsd: 0, advisorShare: 0 })
})

test('the context parts keep what is loaded, largest first', async () => {
  const parts = contextParts([
    { name: 'Skills', tokens: 9451, kind: 'used' },
    { name: 'System tools', tokens: 27908, kind: 'used' },
    { name: 'System tools (deferred)', tokens: 34807, kind: 'deferred' },
    { name: 'Autocompact buffer', tokens: 33000, kind: 'buffer' },
    { name: 'Free space', tokens: 921206, kind: 'free' },
    { name: 'Empty', tokens: 0, kind: 'used' },
  ])
  expect(parts.map(p => p.name)).toEqual(['System tools', 'Skills'])
})

test('git status v2 gives branch, ahead, behind and changes', async () => {
  const out = '# branch.oid abc\n# branch.head main\n# branch.upstream origin/main\n# branch.ab +2 -1\n1 .M N... 100644 100644 100644 a b src/x.ts\n? undefined/\n'
  const r = parseStatus('mon-projet', out)
  expect(r.branch).toBe('main')
  expect(r.ahead).toBe(2)
  expect(r.behind).toBe(1)
  expect(r.dirty).toBe(2)
  expect(r.hasUpstream).toBe(true)
})

test('daily samples keep each window peak and seven days only', async () => {
  let s = {}
  for (let d = 1; d <= 9; d++) s = recordSample(s, `2026-11-0${d}`, d * 5)
  s = recordSample(s, '2026-11-09', 1)
  expect(Object.keys(s).length).toBe(7)
  expect(s['2026-11-09' as keyof typeof s]).toBe(45)
  expect(lastSevenDays({}, NOW)).toEqual([0, 0, 0, 0, 0, 0, 0])
})

test('a tool call marks the repositories it touches, whatever the path spelling', async () => {
  const dirs = ['C:/Users/me/GitHub/projet-a', 'C:/Users/me/GitHub/projet-b']
  expect(touchedRepos({ file_path: 'C:\\Users\\me\\GitHub\\projet-a\\src\\x.ts' }, dirs)).toEqual([dirs[0]])
  expect(touchedRepos({ command: 'git -C /c/Users/me/GitHub/projet-b status' }, dirs)).toEqual([dirs[1]])
  expect(touchedRepos({ command: 'ls' }, dirs)).toEqual([])
  // a sibling whose name starts the same is not a hit
  expect(touchedRepos({ path: 'C:/Users/me/GitHub/projet-a-old/x' }, dirs)).toEqual([])
})

test('the cold guard asks only for a big context on a cold cache', async () => {
  const cold = cacheState({ ...warm(200_000), warm: false }, NOW, 0, 200_000)
  expect(cold.isCold).toBe(true)
  expect(needsColdGuard(cold, 150_000)).toBe(true)
  expect(needsColdGuard(cold, 0)).toBe(false) // 0 = guard off
  expect(needsColdGuard(cacheState({ ...warm(50_000), warm: false }, NOW, 0, 50_000), 150_000)).toBe(false)
  expect(needsColdGuard(cacheState(warm(200_000), NOW, 0, 200_000), 150_000)).toBe(false)
  // a keep-warm ping after the status line spoke: still warm, no switch, no guard
  const pinged = cacheState({ ...warm(200_000), warm: false }, NOW, 0, 200_000, NOW + 600_000)
  expect(pinged.isCold).toBe(false)
  expect(pinged.isFree).toBe(false)
})

test('keep-warm pings a margin before the TTL ends, never during a turn, and stops at its limit', async () => {
  const hour = 3_600_000
  expect(ttlMs({ ...warm(1), ttl: '5m' })).toBe(300_000)
  expect(ttlMs(null)).toBe(hour)
  expect(keepWarmDue(NOW, NOW - 55 * 60_000, hour, NOW + hour, false)).toBe('ping')
  expect(keepWarmDue(NOW, NOW - 20 * 60_000, hour, NOW + hour, false)).toBe('wait')
  expect(keepWarmDue(NOW, NOW - 55 * 60_000, hour, NOW + hour, true)).toBe('wait')
  expect(keepWarmDue(NOW, NOW - 55 * 60_000, hour, NOW - 1, false)).toBe('stop')
  expect(pingMissed({ cache_creation_input_tokens: 150_000, cache_read_input_tokens: 2_000 })).toBe(true)
  expect(pingMissed({ cache_creation_input_tokens: 40, cache_read_input_tokens: 150_000 })).toBe(false)
  // a small context: the ping's own tokens are written, the cache was still read
  expect(pingMissed({ cache_creation_input_tokens: 60, cache_read_input_tokens: 500 })).toBe(false)
})

test('a collision is another live session editing the same file in the window, until allowed', async () => {
  const other: Ledger = { id: 'abcdef12-x', title: 'refonte hub', updatedAt: NOW, ended: false, files: { 'c:/r/a.ts': { path: 'C:/r/a.ts', at: NOW - 5 * 60_000 } } }
  const allowed = new Map<string, number>()
  expect(collisionFor('c:/r/a.ts', [other], NOW, 30 * 60_000, allowed)?.other.title).toBe('refonte hub')
  expect(collisionFor('c:/r/b.ts', [other], NOW, 30 * 60_000, allowed)).toBe(null)
  expect(collisionFor('c:/r/a.ts', [other], NOW + 40 * 60_000, 30 * 60_000, allowed)).toBe(null)
  allowed.set('c:/r/a.ts|abcdef12-x', NOW - 5 * 60_000)
  expect(collisionFor('c:/r/a.ts', [other], NOW, 30 * 60_000, allowed)).toBe(null)
  const mine = { 'c:/r/a.ts': { path: 'C:/r/a.ts', at: NOW } }
  expect(collisionsWith(mine, [other], NOW, 30 * 60_000)).toEqual([{ file: 'a.ts', who: 'refonte hub', at: NOW - 5 * 60_000 }])
  // once the person said Proceed to that edit it is no collision, until the other session edits again
  expect(collisionsWith(mine, [other], NOW, 30 * 60_000, allowed)).toEqual([])
  const again = { ...other, files: { 'c:/r/a.ts': { path: 'C:/r/a.ts', at: NOW - 60_000 } } }
  expect(collisionsWith(mine, [again], NOW, 30 * 60_000, allowed)).toHaveLength(1)
})

test('another session ledger that is valid JSON but not a ledger is dropped or trimmed, never thrown on', async () => {
  for (const raw of [null, 3, 'x', [], {}, { id: 'a', updatedAt: NOW }, { id: 'a', updatedAt: 'hier', files: {} }, { id: 1, updatedAt: NOW, files: {} }])
    expect(asLedger(raw)).toBe(null)
  const odd = asLedger({ id: 'abcdef12-x', updatedAt: NOW, files: { 'c:/r/a.ts': { path: 'C:/r/a.ts', at: NOW - 60_000 }, 'c:/r/b.ts': { at: NOW }, 'c:/r/c.ts': null } })
  expect(odd).toEqual({ id: 'abcdef12-x', title: '', updatedAt: NOW, ended: false, files: { 'c:/r/a.ts': { path: 'C:/r/a.ts', at: NOW - 60_000 } } })
  // what used to throw in every collision check of the session now reads
  const mine = { 'c:/r/a.ts': { path: 'C:/r/a.ts', at: NOW }, 'c:/r/b.ts': { path: 'C:/r/b.ts', at: NOW } }
  expect(collisionsWith(mine, [odd!], NOW, 30 * 60_000).map(c => c.file)).toEqual(['a.ts'])
  expect(collisionFor('c:/r/b.ts', [odd!], NOW, 30 * 60_000, new Map())).toBe(null)
})

test('a token count option reads decimals, a k and a thousands space; anything else keeps the default', async () => {
  expect(tokensOption('150000')).toBe(150_000)
  expect(tokensOption('150k')).toBe(150_000)
  expect(tokensOption('1.5k')).toBe(1_500) // it used to read as 1.5 tokens: a guard before every cold send
  expect(tokensOption('1,5 k')).toBe(1_500)
  expect(tokensOption('150 000')).toBe(150_000)
  expect(tokensOption('150,000')).toBe(150_000) // a thousands separator read as a decimal gave 150 tokens: a question before every cold send
  expect(tokensOption('1,5k')).toBe(1_500)
  expect(tokensOption('0')).toBe(0) // 0 = guard off, a real value
  expect(tokensOption(200000)).toBe(200_000)
  for (const v of ['', undefined, null, 'abc', '-5', '1e5', '150kk']) expect(tokensOption(v)).toBe(null)
})

test('goal progress counts live tasks and gives an ETA after two are done', async () => {
  const t = (id: string, status: 'pending' | 'in_progress' | 'completed' | 'deleted') => ({ id, subject: id, status })
  expect(goalProgress([t('1', 'completed'), t('2', 'pending'), t('3', 'deleted')], NOW - 600_000, NOW)).toEqual({ done: 1, total: 2, pct: 50, etaMs: null })
  expect(goalProgress([t('1', 'completed'), t('2', 'completed'), t('3', 'pending'), t('4', 'pending')], NOW - 600_000, NOW).etaMs).toBe(600_000)
})

test('the load report names the heavy sources: memory files by path, skills by plugin, agents, commands, MCP by server', async () => {
  const breakdown = {
    categories: [
      { name: 'System tools', tokens: 15818, kind: 'used' },
      { name: 'Memory files', tokens: 15757, kind: 'used' },
      { name: 'Skills', tokens: 9451, kind: 'used' },
      { name: 'Messages', tokens: 13092, kind: 'used' },
      { name: 'Free space', tokens: 907516, kind: 'free' },
    ],
    memoryFiles: [{ path: '/p/RTK.md', type: 'Project', tokens: 151 }, { path: '/p/CLAUDE.md', type: 'Project', tokens: 15606 }],
    skills: { totalSkills: 3, tokens: 161, skillFrontmatter: [
      { name: 'a', source: 'userSettings', tokens: 101 },
      { name: 'brand-voice:x', source: 'plugin', pluginName: 'brand-voice', tokens: 36 },
      { name: 'brand-voice:y', source: 'plugin', pluginName: 'brand-voice', tokens: 24 },
    ] },
    agents: [{ agentType: 'brand-voice:z', source: 'plugin', tokens: 404 }, { agentType: 'search', source: 'userSettings', tokens: 300 }],
    slashCommands: { totalCommands: 65, tokens: 919 },
    mcpTools: [{ server: 'supabase', tokens: 800 }, { name: 'github', tokens: 500 }, { server: 'supabase', tokens: 200 }],
  }
  const report = chargeReport(breakdown)
  expect(report.split('\n')[0]).toBe('Startup load: 41.0k tokens, plus the conversation 13.1k tokens.')
  expect(report).toContain('Memory files 15.8k')
  // the heaviest memory file comes first, with its path
  expect(report.indexOf('15.6k')).toBeLessThan(report.indexOf('151'))
  expect(report).toContain('/p/CLAUDE.md')
  expect(report).toContain('Skills (3, 161), by source: userSettings 101 · brand-voice 60.')
  expect(report).toContain('Agents (2, 704), by source: plugin 404 · userSettings 300.')
  expect(report).toContain('MCP tools (3, 1.5k), by server: supabase 1.0k · github 500.')
  expect(report).toContain('Commands: 65 (919).')
  // a shape it does not know never throws
  expect(chargeReport(undefined)).toBe('No measure: the engine returned no context detail.')
  expect(chargeReport({ categories: [{ name: 'Skills', tokens: 10, kind: 'used' }], memoryFiles: 'oops', skills: null, mcpTools: [null, 3] })).toContain('Startup load: 10 tokens.')
})

test('the load report points at the heavy sources only', async () => {
  const heavy = chargeReport({
    categories: [{ name: 'Memory files', tokens: 20000, kind: 'used' }],
    memoryFiles: [{ path: '/work/projet-e/CLAUDE.md', type: 'Project', tokens: 17000 }, { path: '/work/projet-e/RTK.md', type: 'Project', tokens: 151 }],
    skills: { totalSkills: 2, tokens: 2000, skillFrontmatter: [{ name: 'a:x', source: 'plugin', pluginName: 'marketing', tokens: 1800 }, { name: 'b', source: 'userSettings', tokens: 200 }] },
    agents: [{ agentType: 'brand-voice:z', source: 'plugin', tokens: 1900 }],
    mcpTools: [{ server: 'supabase', tokens: 2500 }],
  })
  expect(heavy).toContain('Pointers:')
  expect(heavy).toContain('projet-e/CLAUDE.md weighs 17.0k')
  expect(heavy).toContain('Plugin marketing: 1.8k of skills')
  expect(heavy).toContain('Plugin agents: 1.9k')
  expect(heavy).toContain('MCP server supabase: 2.5k')
  // a small memory file and a user skill earn no pointer
  expect(heavy).not.toContain('RTK.md weighs')
  expect(heavy).not.toContain('Plugin userSettings')
  const light = chargeReport({ categories: [{ name: 'Memory files', tokens: 3000, kind: 'used' }], memoryFiles: [{ path: '/p/CLAUDE.md', type: 'Project', tokens: 3000 }] })
  expect(light).not.toContain('Pointers')
})

test('contract with claude-config: the prompt_cache the status line relays reads into a cache state', async () => {
  // exactly what hooks/statusline.js writes under `prompt_cache` (raw input.prompt_cache), keys as the engine names them
  const relayed = { warm: true, caching_observed: true, ttl: '1h', expires_at: 1793990000, recache_tokens_if_cold: 148000, hit_ratio: 0.93 }
  expect(cacheFromRelay(relayed)).toEqual({ warm: true, caching: true, ttl: '1h', expiresAt: 1793990000, recacheTokensIfCold: 148000, hitRatio: 0.93 })
  expect(cacheFromRelay(null)).toBe(null) // statusline.js writes null before the engine reports a cache
  expect(cacheFromRelay(undefined)).toBe(null)
  expect(cacheFromRelay('x')).toBe(null)
  // a key of the wrong type reads as absent, never as a wrong number
  const odd = cacheFromRelay({ warm: 'yes', ttl: 3600, expires_at: '1793990000', hit_ratio: NaN })
  expect(odd).toEqual({ warm: false, caching: false, ttl: undefined, expiresAt: null, recacheTokensIfCold: null, hitRatio: null })
})

test('the error log keeps the last twenty, each message on one line and cut short, and counts this session only', async () => {
  let list: ErrorEntry[] = []
  for (let i = 0; i < ERROR_LOG_MAX + 4; i++) list = pushError(list, { at: NOW + i, session: i % 2 ? 's1' : 's0', message: `failure ${i}` })
  expect(list.length).toBe(ERROR_LOG_MAX)
  expect(list[0]?.message).toBe('failure 4')
  expect(pushError([], { at: NOW, session: 's1', message: `a\n${'x'.repeat(300)}` })[0]?.message.length).toBe(120)
  expect(sessionErrors(list, 's1').every(e => e.session === 's1')).toBe(true)
  // only the message is kept: an Error, a hook failure, a string, anything else
  expect(errorText(new Error('agent list down'))).toBe('agent list down')
  expect(errorText({ kind: 'throw', message: 'boom', budget: 5000 }, 'tool.call')).toBe('tool.call: boom')
  expect(errorText({ kind: 'timeout', budget: 5000 }, 'band')).toBe('band: timed out')
  expect(errorText('plain')).toBe('plain')
  expect(errorText(undefined)).toBe('unknown error')
  expect(errorSummary([])).toBe(null)
  expect(errorSummary([{ at: NOW, session: 's1', message: 'agent list down' }])).toBe('✕ 1 error, last: agent list down')
  expect(errorSummary(list.slice(-2))).toBe('✕ 2 errors, last: failure 23')
  expect(errorSummary([{ at: NOW, session: 's1', message: 'y'.repeat(100) }])?.endsWith('…')).toBe(true)
  expect(errorReport([])).toBe('No error recorded.')
  const report = errorReport(list.slice(-2))
  expect(report.split('\n').length).toBe(3)
  expect(report).toContain('failure 23')
  expect(report.split('\n')[1]).toMatch(/^\d{2}\/\d{2}\/\d{4}, \d{2}:\d{2} {2}failure 22$/)
})
