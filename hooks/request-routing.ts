// Which model a request gets: keyword rules, the classifier layer, the route against the cache, and the decisions log. No `$`.
import type { Advice, CacheVerdict, Decision, Effort, RouteRecord, Source, Tier } from '../types'
import { DEFAULT_TIER, TIER_NAME, TIERS, byTier, rankOf, tierOf } from './tiers'
import { shortStamp } from './logic'

/** Engine version from which `turn.step` accepts an alias; before it the alias reaches the API as is and the request fails. */
const ALIAS_MIN_VERSION = [2, 1, 309]

/**
 * Whether the engine accepts an alias in `turn.step`. `version` is what `$.session.version()` returns (a string or an
 * object, `{ version, base, builtAt }` on 2.1.318): the first x.y.z found in it is read. When no version can be read the
 * answer is false, so a doubt switches the automatic pin off and never breaks a turn.
 */
export function supportsAlias(version: unknown): boolean {
  const found = (typeof version === 'string' ? version : JSON.stringify(version) ?? '').match(/(\d+)\.(\d+)\.(\d+)/)
  if (!found) return false
  const have = found.slice(1).map(Number)
  const diff = ALIAS_MIN_VERSION.findIndex((min, i) => have[i] !== min)
  return diff === -1 || (have[diff] ?? 0) > (ALIAS_MIN_VERSION[diff] ?? 0)
}

// First match wins, strongest need first. Sources: Anthropic model-config (Fable for ambiguous problems and
// architecture, Opus for complex reasoning, Sonnet for daily coding, Haiku for simple tasks) and the former
// rules of an earlier router kept here: upgrade freely, downgrade only on a small context, never route subagents.
// ponytail: keyword rules, zero token (user choice 2026-11-05); what they miss, or only the weak edit rule catches, goes to the Haiku classifier (CLASSIFY_LABELS).
// The debugging rule is strong (never second-guessed), so a substring hit there costs an Opus turn: « erreur de frappe » is a typo
// (its twin « faute de frappe » already went to the edit rule), and « plante » must start a word (« implante » is no crash).
// The English twin: a spelling or typing error is a typo too.
// Each rule reads French AND English, since requests come in either: a French keyword is never dropped for its English one.
// « Architecture » alone is not an architecture decision (2026-12-25, measured on the prompt history: 5 of 8 hits were a word in a
// list, an aside, a quote, « conserver la partie architecture »). It counts as the object of an action verb (no sentence end or quote
// between them), with a system qualifier (globale, cible, en couches, hexagonale, system-wide), or judged badly built (« mal
// architecturé »). A quoted mention and a file name (architecture.json) never count. Root cause and the explicit phrases stay as they were.
const ARCH = String.raw`architectur(?![\w-]*\.[a-z0-9]{2,5}\b)`
// What may stand between a verb and the word: never a sentence end, a quote or a list colon.
const GAP = String.raw`[^.?!\n«»"“”:;\`]{0,40}?`
const ARCH_VERB = String.raw`(?:revoi\w*|revoy\w*|repens\w*|refai\w*|refond\w*|r[ée]organis\w*|restructur\w*|audit\w*|con[çc]oi\w*|concevoir|dessin\w*|choisi\w*|d[ée]cid\w*|regarde\w*|am[ée]liore[rz]?|analyse[rz]?|migr\w*|propos\w*|d[ée]fini[rs]?|define|review\w*|rethink\w*|redesign\w*|reorgani[sz]\w*|refactor\w*|revisit\w*|improve|look at|analy[sz]e|choose|decide)`
// A decision named as such stands for the verb: « décision d'architecture », « revue d'architecture », « architecture decision ».
const ARCH_DECIDED = String.raw`(?:\b${ARCH_VERB}\b${GAP}\b${ARCH}|\b(?:d[ée]cision|revue)s?\s+d'${ARCH}|\b${ARCH}\w*\s+(?:decision|review)s?\b)`
// Effort follows the scope (user, 2026-12-25: Fable at xhigh on every hit cost too many credits). xhigh needs a decision on the
// whole system: a global redesign or audit, or an architecture acted on AND qualified global, target or system-wide (a qualifier
// alone, in a list, is a mention). A part's architecture (acted on, layered, hexagonal, badly built) or a root cause: Fable at high.
const SYSTEM = String.raw`(?:globale?|cible|d'ensemble|overall|system[- ]wide|target|global)`
export const FABLE_SYSTEM_RE = new RegExp(
  [
    String.raw`\b${ARCH_VERB}\b${GAP}\b${ARCH}\w*\s+${SYSTEM}\b`,
    String.raw`\b${ARCH_VERB}\b${GAP}\b${SYSTEM}\s+${ARCH}`,
    String.raw`\b(?:system[- ]wide|overall|global|target)\s+${ARCH}\w*\s+(?:decision|review)s?\b`,
    String.raw`\b(?:d[ée]cision|revue)s?\s+d'${ARCH}\w*\s+${SYSTEM}\b`,
    'audit 360|refonte globale',
  ].join('|'),
  'i',
)
export const FABLE_RE = new RegExp(
  [
    ARCH_DECIDED,
    String.raw`\b${ARCH}\w*\s+(?:par couches?|en couches|hexa\w*)`,
    String.raw`\b(?:layered|hexagonal)\s+${ARCH}`,
    String.raw`\bmal\s+${ARCH}`,
    'cause racine|root cause',
  ].join('|'),
  'i',
)

export const RULES: Array<{ tier: Tier; effort: Effort; need: string; re: RegExp }> = [
  // ponytail: Fable is the costly tier, kept rare. Only strong, unambiguous architecture signals fire it (user feedback 2026-12-01).
  // Dropped: ambigu/strateg/arbitrage/trade-offs, which caught too much conversational prose. A "strategy" or "trade-off" alone is not a system-wide call.
  { tier: 'fable', effort: 'xhigh', need: 'System-wide architecture', re: FABLE_SYSTEM_RE },
  { tier: 'fable', effort: 'high', need: 'Architecture or root cause', re: FABLE_RE },
  {
    tier: 'opus',
    effort: 'high',
    need: 'Debugging',
    re: /\bbugs?\b|débog|debug|crash|régression|regression|cassé|broken|ne marche|doesn'?t work|not working|\bplante|erreur(?!s? de frappe)|(?<!spelling |typing )\berrors?\b|\bfail(?:s|ed|ing|ure)?\b|stack ?trace/i,
  },
  // A request that opens with a lookup word or verb is a lookup, whatever it names (« liste les fichiers de tests », « cartographie ce dépôt »): above the edit and feature rules,
  // below the debugging and architecture ones (« où est le bug » stays a bug). JS \b is ASCII-only: it never matches after « où ».
  {
    tier: 'haiku',
    effort: 'low',
    need: 'Simple question',
    re: /^(où|ou est|liste|montre|combien|quel|quelle|git status|cherche|c'est quoi|cartograph\w*|trouve|recense|repère|dresse la liste|(?:fais|donne)(?:-moi)? la liste|qui appelle|where(?:'s)?|list|show|how many|which|what(?:'s| is)|find|search|look up|map|who calls)(?=[\s,?:-]|$)/i,
  },
  { tier: 'opus', effort: 'medium', need: 'Feature or refactor', re: /refactor|refonte|fonctionnalit|feature|implément|implement|\bmod\b|composant|component|migration|migrate|\bplan\b|maquette|mock-?up|redesign/i },
  {
    tier: 'sonnet',
    effort: 'medium',
    need: 'Routine edit',
    re: /corrige|ajoute|modifie|texte|copie|tradui|\bdoc|tests?\b|lint|renomme|commit|push|\bfix(?:es)?\b|\badd\b|\bchange\b|\bupdate\b|\brename\b|\btext\b|\bcopy\b|translat|\btypos?\b/i,
  },
]

/** The model a request needs; null for a follow-up ("ok", "continue") or a slash command, which keep the model. */
export function advise(text: string): Advice | null {
  const ask = text.trim()
  if (ask.length < 20 || ask.startsWith('/')) return null
  const rule = RULES.find(r => r.re.test(ask))
  const found = rule ?? { tier: DEFAULT_TIER, effort: CLASSIFIED_EFFORT[DEFAULT_TIER], need: 'General request' }
  return { tier: found.tier, effort: found.effort, need: found.need, reason: `${found.need}: ${TIER_NAME[found.tier]}, effort ${found.effort}`, source: rule ? 'keywords' : 'default' }
}

/**
 * The automatic route of a request: switch the main loop when it is free, otherwise keep the warm cache and hand
 * the work to a subagent on the right model (a subagent starts from a fresh context, so the main cache is untouched).
 */
export function route(advice: Advice, current: Tier, verdict: CacheVerdict): Decision {
  if (advice.tier === current) return { action: 'keep', tier: current, effort: advice.effort, why: advice.reason }
  if (verdict.isFree) return { action: 'switch', tier: advice.tier, effort: advice.effort, why: `${verdict.why}: switching to ${TIER_NAME[advice.tier]}` }
  return { action: 'delegate', tier: advice.tier, effort: advice.effort, why: `${verdict.why}: ${TIER_NAME[current]} keeps the lead, work handed to a ${TIER_NAME[advice.tier]} subagent` }
}

/** A switch the engine cannot take (no alias support) becomes a delegation: the work still reaches the right model. */
export const withoutPin = (d: Decision, current: Tier): Decision =>
  d.action === 'switch' ? { ...d, action: 'delegate', why: `${TIER_NAME[current]} keeps the lead (switching unavailable on this engine), work handed to a ${TIER_NAME[d.tier]} subagent` } : d

/**
 * The tier a delegation imposes on a subagent. Only a general-purpose subagent whose call named no model gets it: a model
 * the call gave stays (Claude may have a reason), a named agent keeps the model its definition gives (the Haiku scouts),
 * and a fork, a teammate or a resumed run is left alone.
 */
export function spawnModel(d: Decision | null, e: { subagentType: string; model?: string; fork?: boolean; isTeammate?: boolean; resume?: unknown }): Tier | undefined {
  if (!d || d.action !== 'delegate' || e.model || e.fork || e.isTeammate || e.resume) return undefined
  return e.subagentType === 'general-purpose' ? d.tier : undefined
}

/**
 * Read by the model beside the user's message, as a `context` block the person never sees (never in the system prompt, which
 * would break the cache it protects). It was appended to the message text until 0.15.1: it then showed in the transcript, got
 * copied into later pastes and fired the rules again on its own words (« architecture or root cause » sent pastes to Fable).
 */
export const delegationHint = (d: Decision, need: string): string =>
  `[compagnon] Detected need: ${need.toLowerCase()}. To keep this context's cache, keep the current model to steer and hand the execution to a subagent with model: "${d.tier}", giving it a complete brief (files, goal, criteria). If the task is too short to be worth a subagent, do it directly.`

/**
 * The classifier layer: what the keyword rules did not recognise goes to `$.model.classify` with one label per tier.
 * The label carries the criteria (in English: a French request reads against them as well), so the model reads what each tier
 * is for. Measured with the former French labels on 30 synthetic French requests:
 * 29/30 against 22/30 for the keywords alone, 10/10 against 3/10 on the ones without a keyword.
 */
export const CLASSIFY_LABELS: Record<Tier, string> = byTier(t => t.label)
export const CLASSIFY_TIMEOUT_MS = 3000
const CLASSIFIED_EFFORT: Record<Tier, Effort> = byTier(t => t.effort)

export const tierOfLabel = (label: string): Tier | undefined => TIERS.find(t => t.label === label)?.id

/** The advice a classifier answer makes. */
export const adviseClassified = (tier: Tier): Advice => ({
  tier,
  effort: CLASSIFIED_EFFORT[tier],
  need: 'Classified by the model',
  reason: `Classified by the model: ${TIER_NAME[tier]}, effort ${CLASSIFIED_EFFORT[tier]}`,
  source: 'classifier',
})

/** The keyword rule whose hit is the weakest signal (« ajoute », « texte », « commit » appear in features and decisions too). */
const EDIT_NEED = 'Routine edit'

/** Whether the classifier is worth a call: nothing recognised the request, or only the weak edit rule did. */
export const needsClassifier = (advice: Advice): boolean => advice.source === 'default' || advice.need === EDIT_NEED

/**
 * The advice once the classifier has answered (or not). An unrecognised request takes the classifier's tier; a weak edit-rule hit
 * only goes UP (a classifier saying "feature" or "architecture" overrides « ajoute »), never down. Measured on 37 synthetic French
 * requests: 33/37 with the keywords then the classifier for what they miss, 35/37 when it may also raise the edit rule.
 */
export function settle(keyword: Advice, classified: Tier | undefined): Advice {
  if (!classified) return keyword
  // ponytail: Fable is reserved for the keyword rule (an explicit architecture word). A Haiku classifier's "fable" answer
  // caps at Opus, since the classifier otherwise promotes too freely (user feedback 2026-12-01).
  const capped: Tier = classified === 'fable' ? 'opus' : classified
  if (keyword.source === 'default') return adviseClassified(capped)
  return rankOf(capped) > rankOf(keyword.tier) ? adviseClassified(capped) : keyword
}

export const SOURCE_NAME: Record<Source, string> = { keywords: 'keywords', classifier: 'classifier', default: 'default' }

/** The routing decisions kept for review: the last two hundred. */
export const ROUTE_LOG_MAX = 200
export const routeRecord = (at: number, text: string, need: Advice, action: RouteRecord['action']): RouteRecord => ({
  at,
  source: need.source,
  tier: need.tier,
  effort: need.effort,
  action,
  head: text.replace(/\s+/g, ' ').trim().slice(0, 80),
})
export const pushRoute = (list: RouteRecord[], record: RouteRecord): RouteRecord[] => [...list, record].slice(-ROUTE_LOG_MAX)

/** The review the `/compagnon decisions` command prints: the layer counts, then the last lines. */
export function routeReport(list: RouteRecord[], last = 20): string {
  if (list.length === 0) return 'No decision recorded yet.'
  const count = (s: Source) => list.filter(r => r.source === s).length
  const lines = list.slice(-last).map(r => `${shortStamp(r.at)}  ${SOURCE_NAME[r.source].padEnd(10)} ${TIER_NAME[r.tier].padEnd(6)} ${r.action.padEnd(8)} ${r.head}`)
  return [`${list.length} decision${list.length > 1 ? 's' : ''}: keywords ${count('keywords')}, classifier ${count('classifier')}, default ${count('default')}.`, ...lines].join('\n')
}

/**
 * The link beneath the mod that changed the model of a request on its way down, read from `next.trace` (nearest first, the
 * engine last; each entry holds what that link received). `sent` is the model the mod passed down. The first link whose
 * `received.model` differs from the one above it was rewritten by that link above: a pinned id there freezes every session
 * on one release (routeur-conso, 2026-12-25). Null when the model reached the engine as sent.
 */
export function modelRewrite(sent: string, trace: ReadonlyArray<{ plugin: string; received?: unknown }>): { plugin: string; from: string; to: string } | null {
  let above: string | null = null
  let model = sent
  for (const link of trace) {
    const got = (link.received as { model?: unknown } | undefined)?.model
    if (typeof got !== 'string') continue // a skipped link (a `next.to` above went past it) received nothing: compare past it
    if (got !== model) return above ? { plugin: above, from: model, to: got } : null
    above = link.plugin
    model = got
  }
  return null
}

/** The request without a hint of this mod pasted back into it (older versions wrote it into the message), so the rules read the person's words only. */
export const withoutHints = (text: string): string => text.replace(/\[compagnon\] Detected need:[\s\S]*?do it directly\./g, '')

/**
 * The effort a delegated subagent's steps get: the decision's, when the router asked for a delegation and the subagent runs on the
 * tier it named (set by Claude from the hint or by `spawnModel`). `agent.spawn` takes no effort, so without this a Fable subagent
 * thinks at the session's level, xhigh included, whatever the scope of the request (user, 2026-12-25).
 */
export const delegatedEffort = (d: Decision | null, spawnedModel: string): Effort | undefined =>
  d?.action === 'delegate' && tierOf(spawnedModel) === d.tier ? d.effort : undefined
