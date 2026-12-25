import { expect, test } from 'claude-code/testing'
import { modelLabel, releaseOf, staleRelease, versionOf } from '../hooks/tiers'
import { modelRewrite } from '../hooks/request-routing'
import { PINNER, startSession } from './harness'

test('a version is read from the model id, never written in the mod', async () => {
  expect(versionOf('claude-opus-5-5')).toBe('5.5')
  expect(versionOf('claude-fable-5-1')).toBe('5.1')
  expect(versionOf('claude-sonnet-4-5-20250929')).toBe('4.5')
  expect(versionOf('claude-sonnet-4-20250514')).toBe('4')
  expect(versionOf('claude-opus-5-5[1m]')).toBe('5.5')
  expect(versionOf('claude-3-5-sonnet-20241022')).toBe(null)
  expect(versionOf('opus')).toBe(null)
  expect(modelLabel('claude-haiku-5-5')).toBe('Haiku 5.5')
  expect(modelLabel('sonnet')).toBe('Sonnet')
  // A release the mod has never seen is read the same way: nothing to edit when Opus 5.6 or Sonnet 6 ships.
  expect(modelLabel('claude-opus-5-6')).toBe('Opus 5.6')
  expect(modelLabel('claude-sonnet-6-0')).toBe('Sonnet 6.0')
})

test('an alias that now resolves to another id is a release, said once; a first sight is learned silently', async () => {
  const first = releaseOf({}, 'claude-opus-5-5')
  expect(first.changed).toBe(null)
  expect(first.seen).toEqual({ opus: 'claude-opus-5-5' })
  expect(releaseOf(first.seen, 'claude-opus-5-5').seen).toBe(first.seen) // same id: nothing to learn
  const moved = releaseOf(first.seen, 'claude-opus-5-6')
  expect(moved.changed).toEqual({ tier: 'opus', from: 'claude-opus-5-5', to: 'claude-opus-5-6' })
  expect(moved.seen).toEqual({ opus: 'claude-opus-5-6' })
  expect(releaseOf(first.seen, 'some-other-model').changed).toBe(null) // names no tier: teaches nothing
  expect(releaseOf(first.seen, 'claude-opus-6').changed?.to).toBe('claude-opus-6') // a major counts too
})

test('an older id (a fallback step, another window still on the previous release) or another spelling is not a release', async () => {
  const seen = { opus: 'claude-opus-5-5' }
  expect(releaseOf(seen, 'claude-opus-5')).toEqual({ seen, changed: null }) // the 2026-11-07 ping-pong: Opus 5 ↔ 5.5
  expect(releaseOf(seen, 'claude-opus-5-5[1m]')).toEqual({ seen, changed: null })
  expect(releaseOf(seen, 'claude-opus-5-5-20261001')).toEqual({ seen, changed: null })
  expect(releaseOf(seen, 'opus')).toEqual({ seen, changed: null }) // an alias carries no version
  expect(releaseOf({ opus: 'opus' }, 'claude-opus-5-5')).toEqual({ seen: { opus: 'claude-opus-5-5' }, changed: null }) // a versionless memory is replaced silently
})

test('a session on an older release than one already seen is stale; an alias, another tier or the newest is not', async () => {
  const seen = { opus: 'claude-opus-5-6', sonnet: 'claude-sonnet-5-5' }
  expect(staleRelease(seen, 'claude-opus-5-5')).toEqual({ tier: 'opus', newest: 'claude-opus-5-6' })
  expect(staleRelease(seen, 'claude-opus-5-5[1m]')).toEqual({ tier: 'opus', newest: 'claude-opus-5-6' })
  expect(staleRelease(seen, 'claude-opus-5-6')).toBe(null)
  expect(staleRelease(seen, 'claude-opus-5-6-20261220')).toBe(null) // same release, dated spelling
  expect(staleRelease(seen, 'opus')).toBe(null) // an alias carries no version
  expect(staleRelease(seen, 'claude-haiku-5-5')).toBe(null) // nothing seen for that tier
  expect(staleRelease(seen, 'some-other-model')).toBe(null)
  expect(staleRelease({ opus: 'opus' }, 'claude-opus-5-5')).toBe(null) // a versionless memory compares nothing
})

test('the link above the first one that received another model is the mod that rewrote it', async () => {
  const link = (plugin: string, model: string) => ({ plugin, received: { model } })
  expect(modelRewrite('opus', [link('a', 'opus'), link('engine', 'opus')])).toBe(null)
  expect(modelRewrite('opus', [link('routeur-conso', 'opus'), link('engine', 'claude-opus-5-5')])).toEqual({ plugin: 'routeur-conso', from: 'opus', to: 'claude-opus-5-5' })
  expect(modelRewrite('claude-opus-5-6', [link('a', 'claude-opus-5-6'), link('b', 'claude-opus-5-6'), link('engine', 'claude-sonnet-5-5')])?.plugin).toBe('b')
  expect(modelRewrite('opus', [])).toBe(null) // nothing beneath settled
  // A skipped link (a `next.to` above went past it) received nothing: the comparison carries on past it.
  expect(modelRewrite('opus', [link('a', 'opus'), { plugin: 'skipped' }, link('engine', 'haiku')])).toEqual({ plugin: 'a', from: 'opus', to: 'haiku' })
})

test('a mod beneath that pins an old id is named once, and the stale release once, a subagent step never', { plugins: [PINNER] }, async ($, on) => {
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push((e as unknown as { text: string }).text)
    return { value: undefined }
  })
  on('turn.step', async function* (_, e) {
    yield* []
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: { model: e.model } } as never
  })
  await startSession($, on, new Map<string, unknown>([['seenModels', { opus: 'claude-opus-5-6' }]]))
  const step = async (agentId?: string) => {
    const stream = $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-6', ...(agentId ? { agentId } : {}) } as never)
    for await (const _ of stream as AsyncIterable<unknown>) void _
  }
  await step('ag-1') // a subagent's own model is its definition's: never stale for the session
  expect(toasts).toEqual([])
  await step()
  expect(toasts).toEqual(['compagnon: pinner changes the model (claude-opus-5-6 → claude-opus-5-5)']) // one old step may be a fallback
  await step()
  await step()
  expect(toasts).toEqual([
    'compagnon: pinner changes the model (claude-opus-5-6 → claude-opus-5-5)',
    'compagnon: Opus 5.5 answers while Opus 5.6 is out: a mod or a setting holds the old release, or this window predates it; restart this session',
  ])
})

test('one old step between current ones is a fallback and says nothing; two in a row are a held release', async ($, on) => {
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push((e as unknown as { text: string }).text)
    return { value: undefined }
  })
  on('turn.step', async function* (_, e) {
    yield* []
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: { model: e.model } } as never
  })
  await startSession($, on, new Map<string, unknown>([['seenModels', { opus: 'claude-opus-5-6' }]]))
  const step = async (model: string) => {
    for await (const _ of $.turn.step({ turnId: 't1', index: 0, model } as never) as AsyncIterable<unknown>) void _
  }
  for (const model of ['claude-opus-5-5', 'claude-opus-5-6', 'claude-opus-5-5', 'claude-opus-5-6']) await step(model)
  expect(toasts).toEqual([])
  await step('claude-opus-5-5')
  await step('claude-opus-5-5')
  expect(toasts.length).toBe(1)
})
