import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const runtime = await readFile(new URL('../src/hst-runtime.js', import.meta.url), 'utf8')

function loadRuntime(sessionNode) {
  const jsx = (type, props, key) => ({ type, props, key })
  const sandbox = {
    react: { useState: value => [typeof value === 'function' ? value() : value, () => {}], useEffect: () => {} },
    react_jsx_runtime: { jsx, jsxs: jsx, Fragment: Symbol.for('react.fragment') },
    HstSessionRowItem: () => null,
    displayTitle: node => node.title || 'Untitled',
    sessionNode,
    console,
  }
  vm.createContext(sandbox)
  vm.runInContext(`${runtime};globalThis.__hstTest = { hstAttachChildren, hstContainsCurrent, SessionNodeItem, hstCollapsed };`, sandbox)
  return sandbox.__hstTest
}

const summaryNode = (s) => ({
  id: s.id,
  title: s.title ?? '',
  blank: s.blank ?? false,
  running: s.running ?? false,
  runningSubagentCount: 0,
  completed: false,
  failed: false,
  pinned: false,
  archived: false,
  updatedAt: s.updatedAt ?? 0,
})

test('attaches subagent children to their parent, recursively', () => {
  const { hstAttachChildren } = loadRuntime((s, list, statuses, pinned, archived, drafts) => sessionNodeSummary(s, drafts))
  const list = {
    ids: ['p', 'c', 'g'],
    byId: {
      p: { id: 'p', title: 'Parent', origin: undefined, parentId: undefined, blank: false },
      c: { id: 'c', title: 'Child', origin: 'subagent', parentId: 'p', blank: false },
      g: { id: 'g', title: 'Grandchild', origin: 'subagent', parentId: 'c', blank: false },
    },
    projectionsBySession: {},
  }
  const root = { id: 'p', title: 'Parent', blank: false, running: false }
  hstAttachChildren([root], list, new Map(), new Set(), new Set(), new Map())
  assert.deepEqual([...root.children.map(child => child.id)], ['c'])
  assert.deepEqual([...root.children[0].children.map(child => child.id)], ['g'])
})

test('marks the current subagent and expands its ancestor path', () => {
  const { hstAttachChildren, hstContainsCurrent } = loadRuntime((s) => summaryNode(s))
  const list = {
    ids: ['p', 'c', 'g'],
    byId: {
      p: { id: 'p', title: 'Parent', blank: false, retainedBy: {} },
      c: { id: 'c', title: 'Child', origin: 'subagent', parentId: 'p', blank: false, retainedBy: {} },
      g: { id: 'g', title: 'Grandchild', origin: 'subagent', parentId: 'c', blank: false, retainedBy: { mainView: 1 } },
    },
    projectionsBySession: {},
  }
  const root = { id: 'p', title: 'Parent', blank: false, running: false }
  const [parent] = hstAttachChildren([root], list, new Map(), new Set(), new Set(), new Map())
  assert.equal(hstContainsCurrent(parent), true)
  assert.equal(parent.children[0].children[0].hstCurrent, true)
  assert.equal(parent.hstHasCurrentSubagent, true)
  assert.equal(parent.hstCurrent, undefined)
})

test('does not loop on a parentId cycle and keeps only one copy of a child', () => {
  const { hstAttachChildren } = loadRuntime((s) => summaryNode(s))
  const list = {
    ids: ['root', 'a', 'b'],
    byId: {
      root: { id: 'root', title: 'Root', blank: false },
      a: { id: 'a', title: 'A', origin: 'subagent', parentId: 'root', blank: false },
      b: { id: 'b', title: 'B', origin: 'subagent', parentId: 'a', blank: false },
    },
    projectionsBySession: {},
  }
  // Add a cycle back to a via the catalog projection; byId still says parentId a.
  list.projectionsBySession.b = { values: { subagentCatalog: [{ id: 'a', mode: 'continuable', label: 'A' }] } }
  const root = { id: 'root', title: 'Root', blank: false, running: false }
  hstAttachChildren([root], list, new Map(), new Set(), new Set(), new Map())
  assert.deepEqual([...root.children.map(child => child.id)], ['a'])
  assert.deepEqual([...root.children[0].children.map(child => child.id)], ['b'])
  assert.equal(root.children[0].children[0].children, undefined)
})

function sessionNodeSummary(s, drafts) {
  return { ...summaryNode(s), draftPreview: drafts?.get(s.id) }
}

test('keeps child titles free of routing names and falls back to the session title', () => {
  const { hstAttachChildren } = loadRuntime((s) => summaryNode(s))
  const list = {
    ids: ['root', 'c1'],
    byId: {
      root: { id: 'root', title: 'Main', blank: false },
      c1: { id: 'c1', title: '', origin: 'subagent', parentId: 'root', blank: false },
    },
    projectionsBySession: {
      root: { values: { subagentCatalog: [{ id: 'c1', mode: 'continuable', name: 'reviewer', label: '代码审查任务' }] } },
    },
  }
  const root = { id: 'root', title: 'Main', blank: false, running: false }
  hstAttachChildren([root], list, new Map(), new Set(), new Set(), new Map())
  const child = root.children[0]
  assert.equal(child.hstAgentName, undefined)
  assert.equal(child.title, '代码审查任务')
})

test('renders a trailing count pill for parents and no toggle for leaves', () => {
  const { SessionNodeItem, hstCollapsed } = loadRuntime(summaryNode)
  hstCollapsed.clear()
  const parentRow = SessionNodeItem({ node: { id: 'p', children: [{ id: 'c1' }, { id: 'c2' }] }, currentId: undefined }).props.children[0]
  const leafRow = SessionNodeItem({ node: { id: 'l' }, currentId: undefined }).props.children[0]
  assert.equal(parentRow.props.treeToggle.props.className, 'hst-session-toggle')
  assert.equal(parentRow.props.treeToggle.props['aria-expanded'], true)
  assert.equal(parentRow.props.treeToggle.props.children[0].props.children, 2)
  assert.equal(typeof parentRow.props.treeToggle.props['aria-label'], 'string')
  assert.equal(leafRow.props.treeToggle, null)
})

test('collapsed sessions hide their children and ancestors of the current subagent stay expanded', () => {
  const { SessionNodeItem, hstCollapsed } = loadRuntime(summaryNode)
  hstCollapsed.clear()
  hstCollapsed.add('p')
  const [row, group] = SessionNodeItem({ node: { id: 'p', children: [{ id: 'c' }] }, currentId: undefined }).props.children
  assert.equal(row.props.treeToggle.props['aria-expanded'], false)
  assert.equal(group.props['data-hst-collapsed'], 'true')
  assert.equal(group.props['aria-hidden'], true)
  assert.equal(group.props.children.props.className, 'hst-children-inner')
  const [pinnedRow, pinnedGroup] = SessionNodeItem({
    node: { id: 'p', children: [{ id: 'c', hstCurrent: true }], hstHasCurrentSubagent: true },
    currentId: undefined,
  }).props.children
  assert.equal(pinnedRow.props.treeToggle.props['aria-expanded'], true)
  assert.equal(pinnedGroup.props['data-hst-collapsed'], undefined)
  hstCollapsed.clear()
})

test('toggling a parent records the collapsed id without opening the row, and pinned ancestors ignore collapse clicks', () => {
  const { SessionNodeItem, hstCollapsed } = loadRuntime(summaryNode)
  hstCollapsed.clear()
  const row = SessionNodeItem({ node: { id: 'p', children: [{ id: 'c' }] }, currentId: undefined }).props.children[0]
  let stopped = 0
  row.props.treeToggle.props.onClick({
    stopPropagation: () => { stopped += 1 },
    preventDefault: () => { stopped += 1 },
  })
  assert.equal(stopped, 2)
  assert.equal(hstCollapsed.has('p'), true)
  hstCollapsed.clear()

  const pinnedRow = SessionNodeItem({
    node: { id: 'p', children: [{ id: 'c', hstCurrent: true }], hstHasCurrentSubagent: true },
    currentId: undefined,
  }).props.children[0]
  assert.equal(pinnedRow.props.treeToggle.props['data-hst-pinned'], 'true')
  pinnedRow.props.treeToggle.props.onClick({ stopPropagation() {}, preventDefault() {} })
  assert.equal(hstCollapsed.has('p'), false)

  // 当前选中的会话本身（hstCurrent: true）仍可折叠自己的子会话，不锁定。
  const currentParentRow = SessionNodeItem({
    node: { id: 'cur', hstCurrent: true, children: [{ id: 'sub' }] },
    currentId: 'cur',
  }).props.children[0]
  assert.equal(currentParentRow.props.treeToggle.props['data-hst-pinned'], undefined)
  currentParentRow.props.treeToggle.props.onClick({ stopPropagation() {}, preventDefault() {} })
  assert.equal(hstCollapsed.has('cur'), true)
  hstCollapsed.clear()
})

test('renders inactive branches without clicks and preserves child selection and nesting', () => {
  const { SessionNodeItem, hstCollapsed } = loadRuntime(summaryNode)
  hstCollapsed.clear()
  const node = { id: 'p', children: [
    { id: 'a', children: [{ id: 'g' }] },
    { id: 'b', hstCurrent: true },
  ], hstHasCurrentSubagent: true }
  const [row, group] = SessionNodeItem({ node, currentId: 'p', drag: {}, onReveal() {} }).props.children
  assert.equal(row.props.currentId, undefined)
  assert.equal(group.props['data-hst-children-of'], 'p')
  const childRows = group.props.children.props.children
  const [first, last] = childRows.map(child => child.type(child.props))
  assert.equal(first.props['data-hst-depth'], 1)
  const grandchild = first.props.children[1].props.children.props.children[0]
  assert.equal(grandchild.type(grandchild.props).props['data-hst-depth'], 2)
  assert.equal(last.props.children[0].props.currentId, 'b')
  assert.equal(last.props.children[0].props.drag, undefined)
  assert.equal(last.props.children[1], null)
})

test('project label precedes its arrow and sessions keep native quick actions without extra controls', async () => {
  const client = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  const project = client.slice(client.indexOf('function ProjectRow('), client.indexOf('if(row.createdAt===void 0)return ownRow'))
  assert.match(project, /"aria-expanded":row.expanded,onClick:onToggle/)
  assert.match(project, /hst-project-label.*children:label.*hst-project-arrow.*IconNewChatOutlineRegular/)
  assert.doesNotMatch(project, /hst-project-spacer|IconFolder|contextMenu.button/)
  const row = client.slice(client.indexOf('function HstSessionRowItem('), client.indexOf('content:(0,react_jsx_runtime.jsx)(SessionHoverContent'))
  assert.match(row, /"data-hst-session"/)
  assert.match(row, /"data-hst-slot"/)
  assert.match(row, /"data-hst-title"/)
  assert.match(row, /treeToggle\?\?null/)
  assert.match(row, /sidebar.workspaces.session.row.action/)
  assert.match(row, /getTriggerProps/)
  assert.doesNotMatch(row, /contextMenu.button/)
  assert.doesNotMatch(client, /hst-tree-toggle|data-hst-toggle/)
  assert.match(client, /\.dsham_starSlot \{ display: none !important/)
  assert.match(client, /\.hst-subtree:last-child::before/)
})

test('built client bundle wires the trailing session toggle and drops the routing badge', async () => {
  const clientJs = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(clientJs, /hst-session-toggle/)
  assert.match(clientJs, /hst-session-count/)
  assert.match(clientJs, /tokenworks\.session-tree/)
  assert.doesNotMatch(clientJs, /hst-project-spacer|hst-session-spacer|hst-agent-name|HstRenderSessionTitle/)
})

test('css collapses empty status slots, compacts child rows, and guards motion under reduced-motion', async () => {
  const css = await readFile(new URL('../src/hst.css', import.meta.url), 'utf8')
  assert.match(css, /\[data-hst-slot\]:not\(:has\(:not\(\[data-slot\], \[data-slot-item\]\)\)\)\s*\{\s*display: none;/)
  assert.match(css, /\[data-hst-depth\] > \[data-hst-session\]\s*\{[^}]*height: 28px/)
  assert.match(css, /span\.hst-project-label\s*\{[^}]*font-size: 12px/)
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\)[\s\S]*transition: grid-template-rows/)
  const bundle = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.ok(bundle.includes(JSON.stringify(css)))
})
