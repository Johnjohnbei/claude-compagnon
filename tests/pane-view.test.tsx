import { expect, test } from 'claude-code/testing'
import { SPRITE_COLUMNS, SPRITE_ROWS, spriteCells, spriteRuns } from '../hooks/companion-sprite'
import { DONE_MS } from '../hooks/mood'
import { shapeOf, NOW, PANE, LIVE, ROUTES, STATE, OPEN, mockState, HEALTHY, startSession, BUSY_ALL, animationHarness, complete } from './harness'

test('the pane opens compact before any measure: one row per subject, and e unfolds it into cards and back', async ($, on) => {
  on('store.get', () => ({ value: undefined }))
  on('clock.now', () => ({ value: NOW }))
  on('session.id', () => ({ value: 'session-1' }))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const rows = [/^Model {6}\S/, /^Context {4}…$/, /^7-day plan …$/, /^z Resting$/, /^Errors {5}none$/, /^Projects {3}0$/]
  for (const row of rows) expect((await ui.find({ type: 'Text', text: row }))?.text).toMatch(row)
  expect(await ui.findAll({ type: 'Text', text: /^╭─/ })).toEqual([])
  expect((await ui.find({ type: 'Button', key: 'expand' }))?.props.label).toBe('expand')
  await ui.press({ key: 'expand' })
  for (const title of ['Model', 'Context', '7-day plan', 'Errors', 'Projects', 'Advisor', 'Decisions', 'Scouts', 'Log']) {
    // unfolded, the title sits in the card's top border: ╭─ Title ─…
    const top = new RegExp(`^╭─ ${title} ─`)
    expect((await ui.find({ type: 'Text', text: top }))?.text).toMatch(top)
  }
  expect((await ui.find({ type: 'Button', key: 'expand' }))?.props.label).toBe('collapse')
  await ui.press({ key: 'expand' })
  expect(await ui.findAll({ type: 'Text', text: /^╭─/ })).toEqual([])
  await ui.unmount()
})

test('a busy session reads in plain words: cache countdown, keep-warm, goal, collision', async ($, on) => {
  const arrays = ['running', 'background', 'agents', 'repos', 'usedRepos', 'collisions', 'tasks', 'journal', 'costs', 'ctxParts']
  on('state.get', (_, e) => {
    const key = (e as unknown as { key: string }).key
    const fallback = arrays.includes(key) ? [] : ['lastTurnEnd', 'tick', 'costMark'].includes(key) ? 0 : key === 'seen' ? {} : key === 'advisor' ? { calls: 0, lastAt: 0, pending: 0 } : ['isProjectsOpen', 'isWorking'].includes(key) ? false : null
    return { value: { value: { shape: shapeOf(key), value: key in OPEN ? OPEN[key] : fallback }, version: 1 } }
  })
  on('store.get', (_, e) => ({ value: (e as unknown as { key: string }).key === 'routeLog' ? ROUTES : undefined }))
  on('clock.now', () => ({ value: LIVE }))
  on('session.id', () => ({ value: 'session-1' }))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // the ping 10 min ago holds the cache 50 min more, past the status line's stale 42 min
  for (const words of [/^ {2}50 min$/, /● kept warm/, /handed to Sonnet$/, /^goal 2\/4 ▰/, /Bouton\.tsx also edited in "refonte hub mobile"/, /^RUNNING {2}1 tool · 2 agents$/, /148k \/ 200k/]) {
    expect((await ui.find({ type: 'Text', text: words }))?.text).toMatch(words)
  }
  // a collision turns the Projects card's key value into ▲ 1
  expect((await ui.find({ type: 'Text', text: /^╭─ Projects ─+ ▲ 1 ─╮$/ }))?.text).toMatch(/▲ 1/)
  // the chain: advisor, the main session with what it loads, the decision layer, the scouts (one card), the journal, the status line
  for (const words of [
    /^╭─ Advisor ─+ ▲ 2 calls ─╮$/, /^2 min ago$/, /~72% of the cost \(advisor\)/,
    /seen: Opus 5\.5 · Sonnet 5\.5 · Haiku 5\.5/, /^tools 28k · skills 9k · prompt 2k$/,
    /^╭─ Decisions ─+ 2 ─╮$/, /keywords 1 · classifier 1 · default 0/, /switches to this tier/,
    /^╭─ Scouts ─+ ● 1 running ─╮$/, /^● search 0:42 · map$/, /^✓ grep {3}0:18 · calls$/, /^· audit {2}idle · review$/,
    /^consulted$/, /^Debugging: Opus, effort high$/,
    /agents \[2 active\] · advisor \[2 calls\] · decisions \[2\] · cost \$0\.29/,
  ]) {
    expect((await ui.find({ type: 'Text', text: words }))?.text).toMatch(words)
  }
  await ui.unmount()
})

test('the band above the prompt is one line of figures', async ($, on) => {
  const arrays = ['agents', 'costs']
  on('state.get', (_, e) => {
    const key = (e as unknown as { key: string }).key
    const fallback = arrays.includes(key) ? [] : key === 'advisor' ? { calls: 0, lastAt: 0, pending: 0 } : ['tick'].includes(key) ? 0 : null
    return { value: { value: { shape: shapeOf(key), value: key in STATE ? STATE[key] : fallback }, version: 1 } }
  })
  on('store.get', () => ({ value: undefined }))
  on('clock.now', () => ({ value: LIVE }))
  on('session.id', () => ({ value: 'session-1' }))
  const ui = await $.ui.mount({
    plugin: 'compagnon',
    component: 'AbovePrompt',
    surface: 'terminal',
    props: { hasSurvey: false, isWorking: false, maxRows: 3, bodyColumns: 90, scroll: { offset: 0, bodyRows: 3 }, view: {} },
  } as never)
  // 74 % is past the warning threshold: ▲ says it without the colour
  const line = /^Opus 5\.5 · advisor 2 · \$0\.29 · ▲ ctx 74% · agents 2$/
  expect((await ui.find({ type: 'Text', text: line }))?.text).toMatch(line)
  await ui.unmount()
})

test('wide pane: the advisor sits beside the main session, the scouts under them with what each is for', async ($, on) => {
  const arrays = ['running', 'background', 'agents', 'repos', 'usedRepos', 'collisions', 'tasks', 'journal', 'costs', 'ctxParts']
  on('state.get', (_, e) => {
    const key = (e as unknown as { key: string }).key
    const fallback = arrays.includes(key) ? [] : ['lastTurnEnd', 'tick', 'costMark'].includes(key) ? 0 : key === 'seen' ? {} : key === 'advisor' ? { calls: 0, lastAt: 0, pending: 0 } : ['isProjectsOpen', 'isWorking'].includes(key) ? false : null
    return { value: { value: { shape: shapeOf(key), value: key in OPEN ? OPEN[key] : fallback }, version: 1 } }
  })
  on('store.get', (_, e) => ({ value: (e as unknown as { key: string }).key === 'routeLog' ? ROUTES : undefined }))
  on('clock.now', () => ({ value: LIVE }))
  on('session.id', () => ({ value: 'session-1' }))
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 100 }, surface: 'terminal' } as never)
  for (const title of ['Advisor', 'Model', 'Decisions', 'Scouts']) {
    const top = new RegExp(`^╭─ ${title} ─`)
    expect((await ui.find({ type: 'Text', text: top }))?.text).toMatch(top)
  }
  expect((await ui.find({ type: 'Text', text: /↓ subagents/ }))?.text).toMatch(/↓ subagents/)
  expect((await ui.find({ type: 'Text', text: /^● search 0:42 · maps the repository$/ }))?.text).toMatch(/maps the repository/)
  await ui.unmount()
})

test('a narrow pane: no card spills past its width, compact or unfolded, and a state reads without its colour', async ($, on) => {
  const arrays = ['running', 'background', 'agents', 'repos', 'usedRepos', 'collisions', 'tasks', 'journal', 'costs', 'ctxParts']
  on('state.get', (_, e) => {
    const key = (e as unknown as { key: string }).key
    const fallback = arrays.includes(key) ? [] : ['lastTurnEnd', 'tick', 'costMark'].includes(key) ? 0 : key === 'seen' ? {} : key === 'advisor' ? { calls: 0, lastAt: 0, pending: 0 } : ['isProjectsOpen', 'isWorking'].includes(key) ? false : null
    return { value: { value: { shape: shapeOf(key), value: key in OPEN ? OPEN[key] : fallback }, version: 1 } }
  })
  on('store.get', (_, e) => ({ value: (e as unknown as { key: string }).key === 'routeLog' ? ROUTES : undefined }))
  on('clock.now', () => ({ value: LIVE }))
  on('session.id', () => ({ value: 'session-1' }))
  for (const columns of [36, 24]) {
    const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: columns }, surface: 'terminal' } as never)
    // every border line of every card fits the pane (cards had a 24-column floor, the scouts 12 each side by side)
    const borders = await ui.findAll({ type: 'Text', text: /^[╭╰]─.*[╮╯]$/ })
    expect(borders.length).toBeGreaterThan(8)
    expect(borders.map(b => b.text).filter(t => t.length > columns)).toEqual([])
    // the scouts' one card takes the pane's width; its title gives way first, never its value
    expect((await ui.find({ type: 'Text', text: /● 1 running ─╮$/ }))?.text.length).toBe(columns)
    // the context card past 70 % shows ▲ before its value, not only an orange border
    expect((await ui.find({ type: 'Text', text: /^╭─ Context ─+ ▲ 74% ─╮$/ }))?.text).toMatch(/▲ 74%/)
    await ui.unmount()
  }
})

test('a narrow compact pane keeps every row inside its width and its key value readable', async ($, on) => {
  mockState(on, STATE)
  for (const columns of [40, 24]) {
    const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: columns }, surface: 'terminal' } as never)
    for (const row of [/^Context {4}▲ 74%/, /^Errors {5}none$/, /^Projects {3}▲ 1/]) {
      const found = await ui.find({ type: 'Text', text: row })
      expect(found?.text).toMatch(row)
    }
    // the Box around each row holds it to the pane: no row is given more than the pane's width
    const boxes = (await ui.findAll({ type: 'Box' })).map(b => b.props.width).filter((w): w is number => typeof w === 'number')
    expect(boxes.filter(w => w > columns)).toEqual([])
    await ui.unmount()
  }
})

test('compact, each subject is one row with its key value, and the detail waits behind e', async ($, on) => {
  mockState(on, STATE)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  for (const row of [
    // the chain folded to one row: the figures of the old status line sit in its note
    /^Model {6}Opus 5\.5 · auto · 2 decisions · advisor 2 calls · \$0\.29$/, /^Context {4}▲ 74% · 148k \/ 200k$/, /^7-day plan 41% · \S+ · resets in /,
    // what runs has its section, the goal its line in the head
    /^RUNNING {2}1 tool · 2 agents$/, /^goal 2\/4 ▰/,
    /^Errors {5}none$/, /^Projects {3}▲ 1 · collision$/,
  ]) expect((await ui.find({ type: 'Text', text: row }))?.text).toMatch(row)
  // no bordered card, no detail line: they are folded, not lost
  expect(await ui.findAll({ type: 'Text', text: /^╭─/ })).toEqual([])
  for (const detail of [/keywords 1 · classifier 1/, /^consulted$/, /^agents \[/]) expect(await ui.find({ type: 'Text', text: detail })).toBe(undefined)
  // `p` folds a list only the unfolded Projects card shows
  expect(await ui.find({ type: 'Button', key: 'fold' })).toBe(undefined)
  await ui.unmount()
})

test('cards follow importance, and the chain keeps its blocks and arrows narrow and wide', async ($, on) => {
  let isExpanded = false
  mockState(on, () => ({ ...STATE, isExpanded }))
  const texts = async (columns: number) => {
    const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: columns }, surface: 'terminal' } as never)
    const all = (await ui.findAll({ type: 'Text' })).map(t => t.text)
    await ui.unmount()
    return all
  }
  // compact: the sections (what asks for you, what runs), then the model, what can call for an action, what informs
  const rows = await texts(50)
  const at = (re: RegExp) => rows.findIndex(t => re.test(t))
  const compact = [/^FOR YOU$/, /^RUNNING /, /^Model /, /^Context /, /^7-day plan /, /^Projects /, /^Errors /].map(at)
  expect(compact.every(i => i >= 0)).toBe(true)
  expect([...compact].sort((a, b) => a - b)).toEqual(compact)
  isExpanded = true
  const titles = (list: string[]) => list.map(t => /^╭─ (.+?) ─+ /.exec(t)?.[1]).filter(Boolean)
  const arrows = (list: string[]) => list.filter(t => /^ +[▽▼▲] (advice|decides|delegates|results)$/.test(t)).map(t => t.trim())
  // under 84 columns the chain is one column, its five blocks linked by four arrows, in the slot the Model row held
  const narrow = await texts(50)
  expect(titles(narrow)).toEqual(['Advisor', 'Model', 'Decisions', 'Scouts', 'Log', 'Context', '7-day plan', 'Projects', 'Errors'])
  expect(arrows(narrow)).toEqual(['▽ advice', '▼ decides', '▼ delegates', '▲ results'])
  const between = (a: RegExp, b: RegExp, c: RegExp) => { const i = narrow.findIndex(t => a.test(t)); const j = narrow.findIndex(t => b.test(t)); const l = narrow.findIndex(t => c.test(t)); return i < j && j < l }
  expect(between(/^╭─ Advisor /, /▽ advice$/, /^╭─ Model /)).toBe(true)
  expect(between(/^╭─ Model /, /▼ decides$/, /^╭─ Decisions /)).toBe(true)
  expect(between(/^╭─ Decisions /, /▼ delegates$/, /^╭─ Scouts /)).toBe(true)
  expect(between(/^╭─ Scouts /, /▲ results$/, /^╭─ Log /)).toBe(true)
  // from 84 columns: advisor beside the main session, no arrow lines, the subagents pointer instead
  const wide = await texts(100)
  expect(titles(wide)).toEqual(['Advisor', 'Model', 'Decisions', 'Scouts', 'Log', 'Context', '7-day plan', 'Projects', 'Errors'])
  expect(arrows(wide)).toEqual([])
  expect(wide.filter(t => /^ {2}↓ subagents$/.test(t)).length).toBe(1)
})

test('a healthy pane uses the neutral text and the one accent only, compact and unfolded', async ($, on) => {
  let isExpanded = false
  mockState(on, () => ({ ...HEALTHY, isExpanded }))
  for (const unfolded of [false, true]) {
    isExpanded = unfolded
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    const colors = new Set((await ui.findAll({ type: 'Text' })).map(t => t.props.color))
    // the companion's own hex colours aside (it draws in its mood's tints, not in the theme's)
    expect([...colors].filter(c => c !== undefined && c !== 'suggestion' && !String(c).startsWith('#'))).toEqual([])
    // the accent marks what is active, with its symbol: the spinner of the work in flight
    expect((await ui.find({ type: 'Text', text: /Claude is working$/ }))?.props.color).toBe('suggestion')
    await ui.unmount()
  }
})

test('the companion is 16 columns by 9 rows for every mood and frame, half blocks only', async () => {
  for (const mood of ['work', 'wait', 'done', 'error', 'idle'] as const) {
    for (let tick = 0; tick < 4; tick++) {
      const rows = spriteCells(mood, tick)
      expect(rows.length).toBe(SPRITE_ROWS)
      expect(rows.every(r => r.length === SPRITE_COLUMNS)).toBe(true)
      // the merged runs cover the same 16 cells
      expect(spriteRuns(mood, tick).map(r => r.reduce((n, run) => n + run.text.length, 0))).toEqual(Array(SPRITE_ROWS).fill(SPRITE_COLUMNS))
    }
  }
  // work has four frames, wait two, the others one: the tick wraps
  expect(spriteCells('work', 4)).toEqual(spriteCells('work', 0))
  expect(spriteCells('work', 1)).not.toEqual(spriteCells('work', 0))
  expect(spriteCells('wait', 2)).toEqual(spriteCells('wait', 0))
  expect(spriteCells('done', 3)).toEqual(spriteCells('done', 0))
})

test('a half block takes the top pixel as colour and the bottom one as background, a lone bottom pixel is a lower half', async () => {
  const cells = spriteCells('work', 0).flat()
  const both = cells.find(c => c.char === '▀' && c.backgroundColor)
  const topOnly = cells.find(c => c.char === '▀' && !c.backgroundColor)
  const bottomOnly = cells.find(c => c.char === '▄')
  const empty = cells.find(c => c.char === ' ')
  expect(both?.color).toMatch(/^#[0-9a-f]{6}$/)
  expect(both?.backgroundColor).toMatch(/^#[0-9a-f]{6}$/)
  expect(topOnly?.color).toMatch(/^#[0-9a-f]{6}$/)
  expect(bottomOnly?.color).toMatch(/^#[0-9a-f]{6}$/)
  expect(bottomOnly?.backgroundColor).toBe(undefined)
  expect(empty).toEqual({ char: ' ' })
  // the first row is a stem: the top pixels are lit, the bottom ones too (D then G of the first frame), the corners are empty
  expect(spriteCells('work', 0)[0]?.[0]).toEqual({ char: ' ' })
  // each mood has its own tint: the body is not the same colour in work and in error
  expect(spriteCells('work', 0)[4]?.[8]?.color).not.toBe(spriteCells('error', 0)[4]?.[8]?.color)
})

test('the sections come by priority, FOR YOU first, then FAILED, RUNNING, then the cards, each only when it has something', async ($, on) => {
  mockState(on, BUSY_ALL)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const rows = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  const at = (re: RegExp) => rows.findIndex(t => re.test(t))
  const order = [/Something failed/, /^FOR YOU$/, /^FAILED$/, /^RUNNING /, /^─+$/, /^Model /, /^Errors /].map(at)
  expect(order.every(i => i >= 0)).toBe(true)
  expect([...order].sort((a, b) => a - b)).toEqual(order)
  await ui.unmount()
})

test('a calm session shows none of the sections', async ($, on) => {
  mockState(on, { ...HEALTHY, agents: [], running: [] })
  const calm = await $.ui.mount({ ...PANE, surface: 'terminal' })
  for (const title of [/^FOR YOU$/, /^FAILED$/, /^RUNNING/, /^DONE|^done /]) expect(await calm.find({ type: 'Text', text: title })).toBe(undefined)
  await calm.unmount()
})

test('DONE comes after RUNNING, and FOR YOU before both', async ($, on) => {
  // a fresh turn end, agents still listed as running elsewhere: all three titles in one pane
  mockState(on, { ...BUSY_ALL, waiting: null, collisions: [], turnStartedAt: 0, lastTurnEnd: LIVE - 3_000, agents: [(BUSY_ALL.agents as unknown[])[4]] })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const rows = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  const at = (re: RegExp) => rows.findIndex(t => re.test(t))
  const order = [/^FOR YOU$/, /^RUNNING /, /^DONE {2}✓ Explore 0m41$/].map(at)
  expect(order.every(i => i >= 0)).toBe(true)
  expect([...order].sort((a, b) => a - b)).toEqual(order)
  await ui.unmount()
})

test('nothing of the old pane is lost: permission, collision, handoff, cold cache, stop, view, goal, keys', async ($, on) => {
  const cold = { ...(STATE.cache as object), warm: false }
  mockState(on, { ...BUSY_ALL, cache: cold, keepWarm: null })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const text = async (re: RegExp) => (await ui.find({ type: 'Text', text: re }))?.text
  // FOR YOU: the permission with where to answer, the collision, the handoff with c, the cold cache with k
  expect(await text(/Claude needs your permission to use Bash · asked 0m38/)).toBeDefined()
  expect(await text(/^answer in chat$/)).toBeDefined()
  expect(await text(/Bouton\.tsx also edited in "refonte hub mobile"/)).toBeDefined()
  expect(await text(/^ready, written to handoffs\/session-1\.md$/)).toBeDefined()
  expect(await text(/^c restart$/)).toBeDefined()
  expect(await text(/next send rereads 148k tokens/)).toBeDefined()
  expect(await text(/^k keep warm$/)).toBeDefined()
  expect(await text(/74% full, \/clear or handoff/)).toBeUndefined() // a ready handoff already answers it
  // FAILED: the failed agent with view
  expect(await text(/^lint pass · agent failed · 1 min$/)).toBeDefined()
  expect((await ui.find({ type: 'Button', key: 'view-f1' }))?.props.label).toBe('view')
  // RUNNING: paused on the permission, a tool, a stuck agent with view, a long background task with stop
  expect(await text(/^RUNNING {2}paused on you$/)).toBeDefined()
  expect(await text(/^npx vitest run$/)).toBeDefined()
  expect(await text(/^review the diff · running 11m40, may be stuck$/)).toBeDefined()
  expect((await ui.find({ type: 'Button', key: 'view-a3' }))?.props.label).toBe('view')
  expect(await text(/^npm run dev · in background 12 min$/)).toBeDefined()
  expect((await ui.find({ type: 'Button', key: 'stop-b1' }))?.props.label).toBe('stop')
  // the goal with its pace, the keys
  expect(await text(/^goal 2\/4 ▰/)).toMatch(/~/)
  for (const key of ['expand', 'auto', 'keepwarm', 'continue', 'refresh']) expect(await ui.find({ type: 'Button', key })).toBeDefined()
  await ui.unmount()
})

test('a context nearly full asks for a handoff when none is ready', async ($, on) => {
  mockState(on, { ...STATE, collisions: [] })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /^74% full, \/clear or handoff$/ }))?.text).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /^h handoff$/ }))?.text).toBe('h handoff')
  await ui.unmount()
})

test('a subagent sits under the agent that spawned it, and one orphaned by a missing parent is a root of its own', async ($, on) => {
  mockState(on, { ...BUSY_ALL, waiting: null, collisions: [], agents: [
    { id: 'p', label: 'parent job', type: 'builder', status: 'running', firstSeen: LIVE - 60_000 },
    { id: 'k', label: 'child job', type: 'verify', status: 'running', firstSeen: LIVE - 30_000, parentId: 'p' },
    { id: 'o', label: 'orphan job', type: 'scout', status: 'running', firstSeen: LIVE - 30_000, parentId: 'gone' },
  ] })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const rows = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  const at = (re: RegExp) => rows.findIndex(t => re.test(t))
  expect(rows.filter(t => /└/.test(t)).length).toBe(1) // only the child carries the branch mark
  expect(at(/^parent job$/)).toBeGreaterThanOrEqual(0)
  expect(at(/^parent job$/)).toBeLessThan(at(/^child job$/))
  expect(at(/^child job$/)).toBeLessThan(at(/^orphan job$/)) // the orphan comes after the first tree, not under it
  await ui.unmount()
})

test('the head names the state, the routed model and why, and the cache; amber with its key when the cache ends soon', async ($, on) => {
  mockState(on, { ...STATE, collisions: [], turnStartedAt: LIVE - 134_000, cache: { ...(STATE.cache as object), expiresAt: LIVE / 1000 + 200 }, keepWarm: null })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /^Opus 5\.5 → Sonnet · auto$/ }))?.text).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /^for “change la couleur du lien” · classifier$/ }))?.text).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /^▲ cache cold in 3:20 {2}k keep warm$/ }))?.text).toBeDefined()
  await ui.unmount()
})

test('a kept-warm cache reads warm in the head, with the keep-warm saying so', async ($, on) => {
  mockState(on, { ...STATE, collisions: [] }) // the ping 10 min ago holds the cache 50 min more
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /^cache warm 50:00 · keep-warm on$/ }))?.text).toBeDefined()
  await ui.unmount()
})

test('the companion draws beside the head from 40 columns, above it in a narrower pane, and only a pane under 16 columns leaves it out', async ($, on) => {
  mockState(on, { ...STATE, collisions: [] })
  const read = async (columns: number) => {
    const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: columns }, surface: 'terminal' } as never)
    const halves = (await ui.findAll({ type: 'Text', text: /^[ ▀▄]*[▀▄][ ▀▄]*$/ })).length
    const title = (await ui.find({ type: 'Text', text: /Claude is working|Resting|Waiting/ }))?.text
    await ui.unmount()
    return { halves, title }
  }
  expect((await read(64)).halves).toBeGreaterThan(9)
  expect((await read(40)).halves).toBeGreaterThan(9)
  const narrow = await read(39)
  expect(narrow.halves).toBeGreaterThan(8) // stacked above the text: a docked pane shows it from the first draw
  expect(narrow.title).toBeDefined()
  expect((await read(30)).halves).toBeGreaterThan(8)
  const tiny = await read(15)
  expect(tiny.halves).toBe(0)
  expect(tiny.title).toBeDefined()
})

test('showCompanion off draws no companion, and the head text stays', { options: { showCompanion: false } }, async ($, on) => {
  mockState(on, { ...STATE, collisions: [], agents: [], turnStartedAt: LIVE - 5_000 })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.findAll({ type: 'Text', text: /^[ ▀▄]*[▀▄][ ▀▄]*$/ })).toEqual([])
  expect((await ui.find({ type: 'Text', text: /Claude is working · 0m05$/ }))?.text).toBeDefined()
  await ui.unmount()
})

test('the band says in amber that the session waits for you, in place of the agents', async ($, on) => {
  mockState(on, { ...STATE, waiting: BUSY_ALL.waiting })
  const band = await $.ui.mount({
    plugin: 'compagnon', component: 'AbovePrompt', surface: 'terminal',
    props: { hasSurvey: false, isWorking: false, maxRows: 3, bodyColumns: 90, scroll: { offset: 0, bodyRows: 3 }, view: {} },
  } as never)
  const line = /^Opus 5\.5 · advisor 2 · \$0\.29 · ▲ ctx 74% · \? waiting for you$/
  expect((await band.find({ type: 'Text', text: line }))?.text).toMatch(line)
  expect((await band.find({ type: 'Text', text: /^ · \? waiting for you$/ }))?.props.color).toBe('warning')
  expect(await band.find({ type: 'Text', text: /agents 2/ })).toBe(undefined)
  await band.unmount()
})

test('each mood is read from the real state, in the head', async ($, on) => {
  let state: Record<string, unknown> = {}
  let now = LIVE
  mockState(on, () => state, () => now)
  const head = async (next: Record<string, unknown>, at = LIVE) => {
    state = next
    now = at
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    const title = (await ui.find({ type: 'Text', text: /Claude is working|Waiting for you|Turn done|Turn ended|Something failed|Interrupted|Resting/ }))?.text
    await ui.unmount()
    return title
  }
  const calm = { ...STATE, collisions: [], running: [], agents: [], tasks: [], goal: null }
  expect(await head({ ...calm, turnStartedAt: LIVE - 5_000 })).toMatch(/Claude is working · 0m05/)
  expect(await head({ ...calm, turnStartedAt: LIVE - 5_000, waiting: BUSY_ALL.waiting })).toMatch(/Waiting for you · 0m38/)
  expect(await head({ ...calm, turnStartedAt: LIVE - 5_000, collisions: STATE.collisions })).toMatch(/Claude is working/) // a listed collision is information: nobody is asked
  expect(await head({ ...calm, turnStartedAt: LIVE - 5_000, collisionAsk: { 'c:/r/a.ts': LIVE - 38_000, 'c:/r/b.ts': LIVE - 5_000 } })).toMatch(/Waiting for you · 0m38/) // an open question waits, timed from the question, not from the other session's edit
  const failedAt = (endedAt: number) => [{ id: 'f1', label: 'lint pass', type: 'lint', status: 'failed', firstSeen: LIVE - 90_000, endedAt }]
  expect(await head({ ...calm, turnStartedAt: LIVE - 5_000, waiting: BUSY_ALL.waiting, agents: failedAt(LIVE - 1_000) })).toMatch(/Something failed/)
  // a failure of an earlier turn stays listed in FAILED but the head follows the rest
  expect(await head({ ...calm, turnStartedAt: LIVE - 5_000, waiting: BUSY_ALL.waiting, agents: failedAt(LIVE - 60_000) })).toMatch(/Waiting for you/)
  expect(await head({ ...calm, agents: failedAt(LIVE - 3_000) })).toMatch(/Something failed/) // no turn: fresh for two minutes
  expect(await head({ ...calm, agents: failedAt(LIVE - 200_000) })).toMatch(/Resting/)
  // an interrupted turn with a fresh failed agent is not an API error: the failure is named for what it is
  expect(await head({ ...calm, lastTurnEnd: LIVE - 4_000, lastTurnReason: 'aborted', agents: failedAt(LIVE - 2_000) })).toMatch(/Something failed/)
  // a turn ended by an API error or a refusal says so, an interrupted one is rest
  expect(await head({ ...calm, lastTurnEnd: LIVE - 4_000, lastTurnReason: 'error' })).toMatch(/Turn ended: API error/)
  expect(await head({ ...calm, lastTurnEnd: LIVE - 4_000, lastTurnReason: 'refusal' })).toMatch(/Turn ended: refused/)
  expect(await head({ ...calm, lastTurnEnd: LIVE - 4_000, lastTurnReason: 'aborted' })).toMatch(/Interrupted · 4 s ago/)
  expect(await head({ ...calm, lastTurnEnd: LIVE - 4_000, lastTurnReason: 'answer' })).toMatch(/Turn done/)
  expect(await head({ ...calm, lastTurnEnd: LIVE - 4_000 })).toMatch(/Turn done · 4 s ago/)
  expect(await head({ ...calm, lastTurnEnd: LIVE - 4_000 }, LIVE + DONE_MS)).toMatch(/Resting · idle 24 s/)
})

test('narrow, each section row is one line: no name column, no key hint, every piece truncating, the actions kept', async ($, on) => {
  mockState(on, { ...BUSY_ALL, cache: { ...(STATE.cache as object), warm: false }, keepWarm: null })
  const texts = async (columns: number) => {
    const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: columns }, surface: 'terminal' } as never)
    const out = { all: (await ui.findAll({ type: 'Text' })).map(t => ({ text: t.text, wrap: t.props.wrap })), buttons: (await ui.findAll({ type: 'Button' })).map(b => b.props.label), widths: (await ui.findAll({ type: 'Box' })).map(b => b.props.width).filter((w): w is number => typeof w === 'number') }
    await ui.unmount()
    return out
  }
  for (const columns of [20, 24, 28]) {
    const narrow = await texts(columns)
    // the name column and the key hints are dropped (the keys line still answers to the keys)
    for (const dropped of [/^permission {1,2}$/, /^collision {2}$/, /^handoff {4}$/, /^answer in chat$/, /^c restart$/, /^k keep warm$/, /^h handoff$/]) expect(narrow.all.find(t => dropped.test(t.text))).toBe(undefined)
    // what a row says truncates instead of wrapping
    for (const row of [/Claude needs your permission/, /also edited in/, /ready, written to/, /next send rereads/, /agent failed/, /may be stuck/, /in background/]) {
      const found = narrow.all.find(t => row.test(t.text))
      expect(found?.wrap).toBe('truncate-end')
    }
    // the actions stay: view and stop still do something
    expect(narrow.buttons).toEqual(expect.arrayContaining(['view', 'stop']))
    expect(narrow.widths.filter(w => w > columns)).toEqual([])
  }
  // wide, the name column and the hints are there
  const wide = await texts(64)
  expect(wide.all.some(t => /^permission {1,2}$/.test(t.text))).toBe(true)
  expect(wide.all.some(t => /^answer in chat$/.test(t.text))).toBe(true)
})

test('NO_COLOR set and not empty hides the companion, the head text staying; empty or unset keeps it', async ($, on) => {
  await startSession($, on, new Map(), false, { NO_COLOR: '1' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.findAll({ type: 'Text', text: /^[ ▀▄]*[▀▄][ ▀▄]*$/ })).toEqual([])
  expect((await ui.find({ type: 'Text', text: /Resting/ }))?.text).toBeDefined()
  await ui.unmount()
})

test('NO_COLOR empty keeps the companion (no-color.org: only a non-empty value counts)', async ($, on) => {
  await startSession($, on, new Map(), false, { NO_COLOR: '' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.findAll({ type: 'Text', text: /^[ ▀▄]*[▀▄][ ▀▄]*$/ })).length).toBeGreaterThan(9)
  await ui.unmount()
})

test('a teammate idle or pending shows on one dim line, a stuck agent in amber with its run time, a woken one from its run', async ($, on) => {
  mockState(on, { ...HEALTHY, running: [], agents: [
    { id: 't1', label: 'reviewer', type: 'teammate', status: 'idle', firstSeen: LIVE - 40 * 60_000 },
    { id: 't2', label: 'planner', type: 'teammate', status: 'pending', firstSeen: LIVE - 60_000 },
    { id: 's1', label: 'dead pane', type: 'teammate', status: 'running', firstSeen: LIVE - 40 * 60_000, runStart: LIVE - 700_000, isPaneTeammate: true },
    { id: 'w1', label: 'woken one', type: 'teammate', status: 'running', firstSeen: LIVE - 40 * 60_000, runStart: LIVE - 20_000, isPaneTeammate: true },
  ] })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /^idle {2}reviewer, planner$/ }))?.props.dimColor).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^dead pane · running 11m40, may be stuck$/ }))?.props.color).toBe('warning')
  expect(await ui.find({ type: 'Text', text: /^woken one$/ })).toBeDefined() // not stuck: a normal row
  expect((await ui.find({ type: 'Text', text: /may be stuck/ }))?.text).not.toMatch(/woken/)
  expect((await ui.find({ type: 'Text', text: /Claude is working · 0m20$/ }))?.text).toBeDefined() // from the run, not from 40 min ago
  await ui.unmount()
})

test('the Scouts card times a scout from its current run, like the sections', async ($, on) => {
  mockState(on, { ...OPEN, agents: [{ id: 's1', label: 'cartographie', type: 'search', status: 'running', firstSeen: LIVE - 40 * 60_000, runStart: LIVE - 20_000, isPaneTeammate: true }] })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /^● search 0:20 · map$/ }))?.text).toBeDefined()
  await ui.unmount()
})

test('only a teammate whose id is its address (a terminal pane) is marked as a pane teammate', async ($, on) => {
  const { clock, atoms, lists } = animationHarness(on)
  lists.agents = [
    { id: 'bob@team', teammateId: 'bob@team', description: 'pane', type: 'teammate', status: 'running' },
    { id: 'ag-7', teammateId: 'amy@team', description: 'in process', type: 'teammate', status: 'running' },
    { id: 'ag-8', description: 'subagent', type: 'Explore', status: 'running' },
  ]
  await clock.settle()
  await $.turn.start({ text: 'go', turnId: 't1' } as never)
  await $.turn.complete(complete('answer'))
  const rows = atoms.get('agents') as Array<{ id: string; isPaneTeammate: boolean }>
  expect(rows.map(r => [r.id, r.isPaneTeammate])).toEqual([['bob@team', true], ['ag-7', false], ['ag-8', false]])
})
