import { expect, test } from 'claude-code/testing'
import { DEFAULT_TIER, TIER_NAME, TIERS, TIERS_STRONGEST_FIRST, tierOf, modelLabel, releaseOf } from '../hooks/tiers'
import { advise, adviseClassified, CLASSIFY_LABELS, RULES, delegatedEffort, delegationHint, needsClassifier, pushRoute, route, ROUTE_LOG_MAX, routeRecord, routeReport, settle, spawnModel, supportsAlias, tierOfLabel, withoutHints, withoutPin } from '../hooks/request-routing'
import { cacheState, isOptionOn } from '../hooks/logic'
import { NOW, warm, LIVE, startSession } from './harness'

test('advise reads the need, and leaves follow-ups and commands alone', async () => {
  expect(advise('ok')).toBe(null)
  expect(advise('/compact maintenant stp merci')).toBe(null)
  expect(advise("revois l'architecture du pipeline de génération")?.tier).toBe('fable')
  expect(advise('il y a un bug sur la page profil quand on clique')?.effort).toBe('high')
  expect(advise('où est défini le hook useModuleEnabled ?')?.tier).toBe('haiku')
  expect(advise('quelle branche est en retard sur origin ?')?.tier).toBe('haiku')
})

test('a warm big cache is never thrown away: the work goes to a subagent', async () => {
  const need = advise('où est défini le hook useModuleEnabled ?')!
  const d = route(need, 'opus', cacheState(warm(150_000), NOW, 0, 150_000))
  expect(d.action).toBe('delegate')
  expect(d.tier).toBe('haiku')
  expect(delegationHint(d, need.need)).toContain('model: "haiku"')
})

test('a switch happens only when it costs nothing', async () => {
  const need = advise('où est défini le hook useModuleEnabled ?')!
  // cold cache, expired TTL, compaction just done, small context
  expect(route(need, 'opus', cacheState({ ...warm(150_000), warm: false }, NOW, 0, 150_000)).action).toBe('switch')
  expect(route(need, 'opus', cacheState(warm(150_000, -10), NOW, 0, 150_000)).action).toBe('switch')
  expect(route(need, 'opus', cacheState({ ...warm(0), recacheTokensIfCold: null }, NOW, 0, 150_000)).action).toBe('switch')
  expect(route(need, 'opus', cacheState(warm(12_000), NOW, 0, 12_000)).action).toBe('switch')
  // no relay from the status line: warm for 1 h after the last turn, then free
  expect(route(need, 'opus', cacheState(null, NOW, NOW - 600_000, 150_000)).action).toBe('delegate')
  expect(route(need, 'opus', cacheState(null, NOW, NOW - 3_700_000, 150_000)).action).toBe('switch')
  // same tier: nothing to do
  expect(route({ ...need, tier: 'opus' }, 'opus', cacheState(warm(150_000), NOW, 0, 150_000)).action).toBe('keep')
})

test('the alias pin needs engine 2.1.309, and a doubt never breaks a turn', async () => {
  expect(supportsAlias('2.1.309')).toBe(true)
  expect(supportsAlias('2.1.318 (Claude Code)')).toBe(true)
  expect(supportsAlias({ version: '2.2.0', release: 'x', builtAt: '2026-11-01T10:00:00Z' })).toBe(true)
  expect(supportsAlias('3.0.0')).toBe(true)
  expect(supportsAlias('2.1.308')).toBe(false)
  expect(supportsAlias({ version: '2.0.999' })).toBe(false)
  expect(supportsAlias(undefined)).toBe(false)
  expect(supportsAlias({ build: 'unknown' })).toBe(false)
  // without alias support a switch becomes a delegation, the other actions are untouched
  const need = advise('où est défini le hook useModuleEnabled ?')!
  const free = route(need, 'opus', cacheState({ ...warm(150_000), warm: false }, NOW, 0, 150_000))
  expect(free.action).toBe('switch')
  expect(withoutPin(free, 'opus').action).toBe('delegate')
  expect(withoutPin({ ...free, action: 'keep' }, 'opus').action).toBe('keep')
})

test('a delegation fills the model of a general-purpose subagent, and nothing else', async () => {
  const delegate = { action: 'delegate', tier: 'sonnet', effort: 'medium', why: 'x' } as const
  expect(spawnModel(delegate, { subagentType: 'general-purpose' })).toBe('sonnet')
  // a model the call gave stays, a named agent keeps its own model
  expect(spawnModel(delegate, { subagentType: 'general-purpose', model: 'opus' })).toBe(undefined)
  expect(spawnModel(delegate, { subagentType: 'search' })).toBe(undefined)
  expect(spawnModel(delegate, { subagentType: 'Explore' })).toBe(undefined)
  // forks, teammates and resumed runs are left alone
  expect(spawnModel(delegate, { subagentType: 'general-purpose', fork: true })).toBe(undefined)
  expect(spawnModel(delegate, { subagentType: 'general-purpose', isTeammate: true })).toBe(undefined)
  expect(spawnModel(delegate, { subagentType: 'general-purpose', resume: { agentId: 'a1' } })).toBe(undefined)
  // no delegation, no imposition
  expect(spawnModel({ ...delegate, action: 'switch' }, { subagentType: 'general-purpose' })).toBe(undefined)
  expect(spawnModel({ ...delegate, action: 'keep' }, { subagentType: 'general-purpose' })).toBe(undefined)
  expect(spawnModel(null, { subagentType: 'general-purpose' })).toBe(undefined)
})

test('a boolean option is on unless it says off, whichever way it arrives', async () => {
  expect(isOptionOn(undefined)).toBe(true) // unset: the default
  expect(isOptionOn(true)).toBe(true)
  expect(isOptionOn('true')).toBe(true)
  expect(isOptionOn(false)).toBe(false)
  expect(isOptionOn('false')).toBe(false)
  expect(isOptionOn(' False ')).toBe(false)
})

test('the keyword rules say who decided, and a lookup stays a lookup whatever it names', async () => {
  expect(advise("revois l'architecture du pipeline")?.source).toBe('keywords')
  expect(advise('la page profil affiche des résultats bizarres depuis hier')?.source).toBe('default')
  expect(advise('la page profil affiche des résultats bizarres depuis hier')?.tier).toBe('opus')
  // a request that opens with a lookup word: a lookup, even when it names tests (it used to go to Sonnet)
  expect(advise('liste les fichiers de tests du dossier arsenal')?.tier).toBe('haiku')
  // « montre-moi » with its hyphen (it used to fall through to the default)
  expect(advise('montre-moi le contenu du fichier vercel.json')?.tier).toBe('haiku')
  // debugging and architecture keep priority over the lookup opening
  expect(advise('où est le bug sur la page profil ?')?.tier).toBe('opus')
  expect(advise('quelle est la cause racine des lenteurs sur mobile ?')?.tier).toBe('fable')
  // edits and features unchanged
  expect(advise('corrige la faute dans le titre de la page lab')?.tier).toBe('sonnet')
  expect(advise('implémente la sauvegarde automatique du brouillon')?.tier).toBe('opus')
})

test('a classifier answer maps back to its tier, and only an exact label counts', async () => {
  for (const tier of ['haiku', 'sonnet', 'opus', 'fable'] as const) expect(tierOfLabel(CLASSIFY_LABELS[tier])).toBe(tier)
  expect(tierOfLabel('sonnet')).toBe(undefined)
  expect(tierOfLabel('')).toBe(undefined)
  const advice = adviseClassified('fable')
  expect(advice.source).toBe('classifier')
  expect(advice.tier).toBe('fable')
  expect(advice.effort).toBe('high')
  expect(adviseClassified('haiku').effort).toBe('low')
})

test('every tier the rules, the labels and the names use exists in TIERS, and an unknown id falls back on the default', async () => {
  const ids = TIERS.map(t => t.id) as string[]
  expect(new Set(ids).size).toBe(ids.length)
  for (const rule of RULES) expect(ids).toContain(rule.tier)
  expect(Object.keys(CLASSIFY_LABELS)).toEqual(ids)
  expect(Object.keys(TIER_NAME)).toEqual(ids)
  expect(new Set(Object.values(CLASSIFY_LABELS)).size).toBe(ids.length) // two equal labels would make tierOfLabel ambiguous
  expect(ids).toContain(DEFAULT_TIER)
  // The table reproduces the former hand-written values: same order for the classifier, same ranks, names and efforts.
  expect(ids).toEqual(['haiku', 'sonnet', 'opus', 'fable'])
  expect(TIERS_STRONGEST_FIRST).toEqual(['fable', 'opus', 'sonnet', 'haiku'])
  expect(TIERS.map(t => `${t.name}:${t.effort}`)).toEqual(['Haiku:low', 'Sonnet:medium', 'Opus:medium', 'Fable:high'])
  for (const model of ['', 'gpt-5', 'mistral-large-2', 'claude-unknown-9-9']) {
    expect(tierOf(model)).toBe(DEFAULT_TIER)
    expect(releaseOf({}, model)).toEqual({ seen: {}, changed: null })
  }
  // An unknown id routes as the default tier but is shown as it is, never as « Opus 9.9 ».
  expect(modelLabel('claude-unknown-9-9')).toBe('claude-unknown-9-9')
  expect(modelLabel('gpt-5')).toBe('gpt-5')
  expect(modelLabel('')).toBe(TIER_NAME[DEFAULT_TIER])
  expect(tierOf('claude-haiku-5-5')).toBe('haiku')
  expect(advise('rédige une réponse pour ce message reçu ce matin')?.tier).toBe(DEFAULT_TIER)
})

test('the routing record keeps the first words only, the last two hundred, and reports by layer', async () => {
  const need = adviseClassified('sonnet')
  const record = routeRecord(NOW, `change la couleur\n${'x'.repeat(300)}`, need, 'switch')
  expect(record.head.length).toBe(80)
  expect(record.head.startsWith('change la couleur x')).toBe(true)
  let list: ReturnType<typeof routeRecord>[] = []
  for (let i = 0; i < ROUTE_LOG_MAX + 3; i++) list = pushRoute(list, routeRecord(NOW + i, `demande ${i}`, need, 'keep'))
  expect(list.length).toBe(ROUTE_LOG_MAX)
  expect(list[0]?.head).toBe('demande 3')
  expect(routeReport([])).toBe('No decision recorded yet.')
  const kw = routeRecord(NOW, 'corrige ceci', { ...need, source: 'keywords' }, 'switch')
  const report = routeReport([kw, record])
  expect(report.split('\n')[0]).toBe('2 decisions: keywords 1, classifier 1, default 0.')
  expect(report).toContain('corrige ceci')
})

test('a request that opens with a lookup verb is a lookup: mapping, finding, listing', async () => {
  for (const ask of [
    'cartographie ce dépôt : où le palier est décidé et qui appelle tierOf',
    'trouve tous les endroits qui lisent le fichier claude-ctx',
    'recense les hooks qui touchent au cache',
    'fais-moi la liste des agents et de leurs modèles',
    'qui appelle tierOf dans ce dépôt ?',
  ]) expect(advise(ask)?.tier).toBe('haiku')
  // debugging and architecture words still win over the lookup verb
  expect(advise('trouve le bug qui fait planter la page profil')?.tier).toBe('opus')
  expect(advise('cartographie la cause racine de la lenteur sur mobile')?.tier).toBe('fable')
})

test('the debugging rule does not fire on a typo or inside another word', async () => {
  // « erreur de frappe » used to cost an Opus turn at high effort, while « faute de frappe » went to Sonnet
  expect(advise("corrige l'erreur de frappe dans le titre de la page lab")?.tier).toBe('sonnet')
  expect(advise('corrige les erreurs de frappe du README')?.tier).toBe('sonnet')
  expect(advise('corrige la faute de frappe dans le README')?.tier).toBe('sonnet')
  // « implante » holds « plante »: it is no crash
  expect(advise('implante le composant de recherche dans la page')?.need).not.toBe('Debugging')
  // the real ones still are
  expect(advise('il y a une erreur dans les logs au démarrage du serveur')?.need).toBe('Debugging')
  expect(advise('le build plante depuis la mise à jour de vite')?.need).toBe('Debugging')
  expect(advise('plante au démarrage quand le cache est vide, regarde')?.need).toBe('Debugging')
})

test('the keyword rules read English as well as French, each language on a real request', async () => {
  // English requests: the same tiers as their French twins in the tests above
  expect(advise('review the architecture of the generation pipeline')?.tier).toBe('fable')
  expect(advise('what is the root cause of the slowness on mobile?')?.tier).toBe('fable')
  expect(advise('there is a bug on the profile page when I click')?.need).toBe('Debugging')
  expect(advise('the build crashes since the vite upgrade')?.need).toBe('Debugging')
  expect(advise('the tests are failing after the merge, have a look')?.need).toBe('Debugging')
  expect(advise('where is the useModuleEnabled hook defined?')?.tier).toBe('haiku')
  expect(advise('list the test files in the arsenal folder')?.tier).toBe('haiku')
  expect(advise('who calls tierOf in this repository?')?.tier).toBe('haiku')
  expect(advise('find the bug that crashes the profile page')?.tier).toBe('opus') // debugging wins over the lookup verb
  expect(advise('refactor the auth service into smaller modules')?.need).toBe('Feature or refactor')
  expect(advise('implement automatic saving of the draft')?.need).toBe('Feature or refactor')
  expect(advise('fix the typo in the title of the lab page')?.need).toBe('Routine edit')
  expect(advise('fix the spelling error in the README')?.need).toBe('Routine edit') // a spelling error is a typo, not a bug
  expect(advise('add a dark theme toggle to the settings page')?.need).toBe('Routine edit')
  expect(advise('commit and push the changes on this branch')?.need).toBe('Routine edit')
  // the French keywords are all still read
  expect(advise("revois l'architecture du pipeline de génération")?.tier).toBe('fable')
  expect(advise('il y a un bug sur la page profil quand on clique')?.need).toBe('Debugging')
  expect(advise('où est défini le hook useModuleEnabled ?')?.tier).toBe('haiku')
  expect(advise('implémente la sauvegarde automatique du brouillon')?.need).toBe('Feature or refactor')
  expect(advise('corrige la faute dans le titre de la page lab')?.need).toBe('Routine edit')
})

test('the classifier labels are English and carry the criteria of each tier', async () => {
  expect(CLASSIFY_LABELS.haiku).toBe('simple lookup or reading question (where, list, show, how many)')
  // Fable label narrowed to system-wide architecture: root cause now belongs to Opus (2026-12-01)
  expect(CLASSIFY_LABELS.fable).toContain('architecture')
  expect(CLASSIFY_LABELS.opus).toContain('root cause')
  for (const label of Object.values(CLASSIFY_LABELS)) expect(label).toMatch(/^[a-z][a-z ,()-]+\)?$/)
})

test('the classifier raises the weak edit rule, never lowers it, and answers what no rule recognised', async () => {
  const edit = advise('ajoute un nouveau type de fiche concept avec ses relations')!
  expect(edit.tier).toBe('sonnet')
  expect(needsClassifier(edit)).toBe(true)
  expect(settle(edit, 'opus').tier).toBe('opus') // a feature, not an edit
  expect(settle(edit, 'opus').source).toBe('classifier')
  // the classifier's "fable" answer is capped at Opus: only the keyword rule promotes to Fable (2026-12-01)
  expect(settle(edit, 'fable').tier).toBe('opus')
  expect(settle(edit, 'haiku')).toBe(edit) // never lowered
  expect(settle(edit, undefined)).toBe(edit) // a timeout or a failure keeps the keyword answer
  const unknown = advise('la page profil affiche des résultats bizarres depuis hier')!
  expect(needsClassifier(unknown)).toBe(true)
  expect(settle(unknown, 'haiku').tier).toBe('haiku') // nothing recognised it: the classifier decides, up or down
  expect(settle(unknown, 'fable').tier).toBe('opus') // same cap: a default request classified fable stays at Opus
  const debug = advise('il y a un bug sur la page profil quand on clique')!
  expect(needsClassifier(debug)).toBe(false) // a strong rule is not second-guessed
  const lookup = advise('où est défini le hook useModuleEnabled ?')!
  expect(needsClassifier(lookup)).toBe(false)
})

test('a hint of this mod pasted back into a request is not read as the person asking for it', async () => {
  const d = { action: 'delegate', tier: 'fable', effort: 'xhigh' } as never
  const pasted = `voici le rapport de la session :\nlorem ipsum\n\n${delegationHint(d, 'Architecture or root cause')}\nmerci de relire le texte`
  expect(advise(pasted)?.tier).toBe('fable') // the hint's own words would send it to Fable
  const clean = withoutHints(pasted)
  expect(clean).not.toContain('Detected need')
  expect(clean).toContain('voici le rapport de la session')
  expect(clean).toContain('merci de relire le texte') // the person's words after the hint stay, even on the same line
  expect(withoutHints(`avant ${delegationHint(d, 'Routine edit')} après`)).toBe('avant  après')
  expect(advise(clean)?.tier).not.toBe('fable')
  expect(withoutHints('rien à retirer ici, une demande normale')).toBe('rien à retirer ici, une demande normale')
})

test('a delegation hint reaches the model as a context block, and the message text stays as typed', async ($, on) => {
  const relay = JSON.stringify({ prompt_cache: { warm: true, caching_observed: true, ttl: '1h', expires_at: LIVE / 1000 + 1800, recache_tokens_if_cold: 150_000, hit_ratio: 0.9 } })
  on('model.classify', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  const sent: Array<{ text: string; context?: readonly string[] }> = []
  on('prompt.submit', (_, e) => {
    sent.push(e as never)
    return { text: (e as { text: string }).text } as never
  })
  await startSession($, on, new Map(), false, {}, { isPlaced: true }, { contextTokens: 150_000, relay })
  const text = 'où est défini le hook useModuleEnabled dans ce dépôt ?'
  await $.prompt.submit({ text, origin: { kind: 'composer' }, turnId: 't0', context: ['from another mod'] } as never)
  expect(sent.at(-1)?.text).toBe(text)
  expect(sent.at(-1)?.context?.[0]).toBe('from another mod') // a block already there is kept, the hint comes after it
  expect(sent.at(-1)?.context?.[1]?.startsWith('[compagnon] Detected need: simple question')).toBe(true)
  await $.prompt.submit({ text: 'ok', origin: { kind: 'composer' }, turnId: 't0' } as never)
  expect(sent.at(-1)?.context).toBe(undefined) // a follow-up gets no hint: nothing is added
})

test('« architecture » sends to Fable only as a decision: acted on, qualified system-wide or judged badly built; never a mention', async () => {
  const fable = (t: string) => advise(t)?.tier === 'fable'
  // From the prompt history (2026-12-25), each sorted by hand.
  expect(fable("fais des audits complets et regarde l'architecture pour voir ce qui est améliorable")).toBe(true)
  expect(fable('ce projet est extrêmement mal architecturé, il va falloir trouver comment organiser ce projet')).toBe(true)
  expect(fable('est-ce que toutes tes parties ont une architecture par couche ou hexa bien montée ?')).toBe(true)
  expect(fable('il faudra comprendre les tables associées, les hooks, les services, les architectures, les front')).toBe(false)
  expect(fable('le but est un système bien référencé avec une architecture impeccable, à mettre dans le backlog')).toBe(false)
  expect(fable('les tâches attribuables à d\'autres personnes, pour conserver la partie architecture')).toBe(false)
  expect(fable('elle gère les décisions, les besoins, les améliorations de design, d\'architecture, etc.')).toBe(false)
  expect(fable('affine la règle Fable pour les faux positifs sur « architecture »')).toBe(false)
  // English, and the traps.
  expect(fable('please review the overall architecture of the sync layer before we ship')).toBe(true)
  expect(fable('we need a system-wide architecture decision for the auth and billing services')).toBe(true)
  expect(fable('ajoute une entrée dans architecture.json pour ce nouveau service')).toBe(false)
  expect(fable('regarde architecture.json et dis-moi qui possède ce module')).toBe(false)
  expect(fable('trouve la cause racine de ce plantage au démarrage')).toBe(true) // the explicit phrases are unchanged
})

test('Fable thinks at xhigh only for the whole system, at high for one part or a root cause', async () => {
  const effort = (t: string) => { const a = advise(t); return a?.tier === 'fable' ? a.effort : a?.tier }
  expect(effort('il faut une refonte globale du produit, toutes les briques comprises')).toBe('xhigh')
  expect(effort('lance un audit 360 du dépôt et de ses services')).toBe('xhigh')
  expect(effort("propose l'architecture cible de la synchronisation entre les apps")).toBe('xhigh')
  expect(effort('we need a system-wide architecture decision for auth and billing')).toBe('xhigh')
  expect(effort("regarde l'architecture du module de paiement et ce qui est améliorable")).toBe('high')
  expect(effort('passe le service de notifications en architecture hexagonale proprement')).toBe('high')
  expect(effort('trouve la cause racine de ce plantage au démarrage')).toBe('high')
})

test('a delegated subagent on the tier the router named thinks at the decision effort; another subagent keeps its own', async () => {
  const d = { action: 'delegate', tier: 'fable', effort: 'high', why: '' } as const
  expect(delegatedEffort(d, 'claude-fable-5-2')).toBe('high')
  expect(delegatedEffort(d, 'fable')).toBe('high')
  expect(delegatedEffort(d, 'claude-sonnet-5-6')).toBe(undefined) // not the delegated work
  expect(delegatedEffort({ ...d, action: 'switch' }, 'claude-fable-5-2')).toBe(undefined)
  expect(delegatedEffort(null, 'claude-fable-5-2')).toBe(undefined)
})

test('the steps of the subagent a delegation started run at the decision effort, not the session xhigh', async ($, on) => {
  const relay = JSON.stringify({ prompt_cache: { warm: true, caching_observed: true, ttl: '1h', expires_at: LIVE / 1000 + 1800, recache_tokens_if_cold: 150_000, hit_ratio: 0.9 } })
  on('model.classify', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => ({ text: (e as { text: string }).text }) as never)
  let spawned = 0
  on('agent.spawn', (_, e) => ({ model: (e as { model?: string }).model ?? 'claude-opus-5-5', agentId: (e as { model?: string }).model ? `ag-fable-${++spawned}` : 'ag-other' }) as never)
  const efforts: Record<string, unknown> = {}
  on('turn.step', async function* (_, e) {
    yield* []
    efforts[(e as { agentId?: string }).agentId ?? 'main'] = (e as { effort?: unknown }).effort
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: { model: e.model } } as never
  })
  await startSession($, on, new Map(), false, {}, { isPlaced: true }, { contextTokens: 150_000, relay })
  await $.prompt.submit({ text: "regarde l'architecture du module de paiement et ce qui est améliorable", origin: { kind: 'composer' }, turnId: 't0' } as never)
  await $.agent.spawn({ subagentType: 'general-purpose', prompt: 'brief', model: 'fable' } as never)
  await $.agent.spawn({ subagentType: 'Explore', prompt: 'look' } as never)
  const step = async (agentId: string) => {
    for await (const _ of $.turn.step({ turnId: 't1', index: 0, model: 'claude-fable-5-2', effort: 'xhigh', agentId } as never) as AsyncIterable<unknown>) void _
  }
  await $.agent.spawn({ subagentType: 'general-purpose', prompt: 'another job', model: 'fable' } as never) // not the delegated work
  await step('ag-fable-1')
  await step('ag-fable-2')
  await step('ag-other')
  expect(efforts['ag-fable-1']).toBe('high')
  expect(efforts['ag-fable-2']).toBe('xhigh') // only the first subagent after the delegation is the delegated work
  expect(efforts['ag-other']).toBe('xhigh') // a subagent the delegation did not start keeps its own level
})

test('the review findings: a part named « du système », a listed qualifier, file names, quotes and colons stay off xhigh or off Fable', async () => {
  const effort = (t: string) => { const a = advise(t); return a?.tier === 'fable' ? a.effort : a?.tier }
  expect(effort("revois l'architecture du système de paiement, elle est fragile")).toBe('high')
  expect(effort('le backlog contient : architecture cible, tests, docs et relectures')).not.toBe('xhigh')
  for (const file of ['regarde architecture.md et dis-moi qui possède ce module', 'review the ARCHITECTURE.md file for this service', 'ouvre architecture.yaml et liste les services'])
    expect(effort(file)).not.toBe('high')
  expect(effort('regarde “architecture” dans le texte du README')).not.toBe('high')
  expect(effort('Regarde la liste : tests, architecture, docs du dépôt')).not.toBe('high')
  expect(effort("il nous faut une décision d'architecture pour le cache partagé")).toBe('high')
  expect(effort("prépare une revue d'architecture globale de tous les services")).toBe('xhigh')
  expect(effort('refactor the architecture of the sync engine before release')).toBe('high')
})
