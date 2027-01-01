// Generate lib/client.js: TokenWorks workspace client 0.3.0-rc.5 with a
// hierarchical native-subagent tree in the sidebar.
//
// Source bundle: vendor/ui-workspace.0.3.0-rc.5.client.js (built from the
// TokenWorks-patched @deepseek-ai/dsh-client-ui-workspace 0.3.0-rc.5 sources;
// SHA-256 below pins the artifact this script was verified against).
// Tree semantics adapted from BestQ-A/dsh-session-tree (MIT).
import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const baseFile = 'vendor/ui-workspace.0.3.0-rc.5.client.js'
const BASE_SHA256 = 'ee02586743882160ea13d0bc3f48d8bc9d30e45570956d8d33b74e2e7bacdef8'
const MODULE_ID = '@ustc/tokenworks-session-tree'
const sha256 = data => createHash('sha256').update(data).digest('hex')

// 会话级展开按钮的文案：注册自己的命名空间，不改官方字典。
const TREE_LOCALES = {
  zh: { 'session-tree.expand': '展开 {n} 个子会话', 'session-tree.collapse': '收起 {n} 个子会话' },
  en: { 'session-tree.expand': 'Expand {n} child sessions', 'session-tree.collapse': 'Collapse {n} child sessions' },
}

const base = await readFile(path.join(root, baseFile), 'utf8')
assert.equal(sha256(base), BASE_SHA256, `unexpected base bundle: ${baseFile}`)
const helpers = await readFile(path.join(root, 'src/hst-runtime.js'), 'utf8')
const css = await readFile(path.join(root, 'src/hst.css'), 'utf8')

let text = base.replaceAll('\r\n', '\n')
const once = (from, to, label = from.slice(0, 80)) => {
  assert.equal(text.split(from).length - 1, 1, `upstream anchor must be unique: ${label}`)
  text = text.replace(from, to)
}

// The loader registers this module under the name used by the manifest and
// by the distribution row that replaces ui-workspace.
once('id:`@deepseek-ai/dsh-client-ui-workspace`', `id:\`${MODULE_ID}\``, 'module id')

// Own style element scoped to this bundle. The upstream module id is changed,
// so install our own copy instead of relying on css class names from the old module.
once(
  'function apply(ctx,config){',
  'function apply(ctx,config){try{ctx.effect(()=>{const tag=document.createElement(`style`);tag.dataset.plugin=`@ustc/tokenworks-session-tree`;tag.textContent=' +
    JSON.stringify(css) +
    ';document.head.appendChild(tag);return()=>tag.remove();},`tokenworks-session-tree: style`);}catch{}',
  'apply entry',
)

// Keep the project row's native toggle, aria-expanded, drag, context menu,
// and the trailing "new session in this workspace" hover action.
const projectStart = 'children:[(0,react_jsx_runtime.jsx)(`span`,{className:clsx(Rows_module_css_default.slot,Rows_module_css_default.folder,'
const projectEnd = ']});if(row.createdAt===void 0)return ownRow;'
const start = text.indexOf(projectStart)
const end = text.indexOf(projectEnd, start)
assert(start !== -1 && end > start && end - start < 2500, 'project controls changed')
once(
  text.slice(start, end),
  'children:[(0,react_jsx_runtime.jsx)(`span`,{className:clsx(Rows_module_css_default.title,`hst-project-label`),children:label}),'
    + '(0,react_jsx_runtime.jsx)(`span`,{className:`hst-project-arrow`,"aria-hidden":true}),'
    + 'create!==void 0&&(0,react_jsx_runtime.jsx)(`span`,{className:Rows_module_css_default.rowActions,children:(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.Tooltip,{label:t(`actions.newSession`),shortcutKeys:newShortcut?.keys,side:`bottom`,align:`end`,delayMs:500,portal:true,children:(0,react_jsx_runtime.jsx)(`button`,{type:`button`,className:Rows_module_css_default.iconButton,"aria-keyshortcuts":newShortcut?.aria,"aria-label":t(`actions.newSession.aria`,{name:label}),onClick:e=>{e.stopPropagation();create()},children:(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.IconNewChatOutlineRegular,{size:14})})})})',
  'project label, arrow and new-session button',
)

// Keep native quick actions (archive and pin) and the row context menu.
once(
  'renderFactorySlot(`contextMenu.button`,{target:{kind:`session`,value:{sessionId:node.id,displayTitle:row.title}},label:t(`actions.session.aria`,{name:title}),size:`row`,opener:menuOpener}),',
  '',
  'session overflow button',
)

// Keep the original row renderer internal and install SessionNodeItem below as
// the tree-aware wrapper. The original keeps all status, hover, menu and drag
// behavior for top-level rows.
once('function SessionNodeItem(', 'function HstSessionRowItem(', 'SessionNodeItem declaration')
once(
  'useSessionAccess,t}){const{getTriggerProps}',
  'useSessionAccess,t,treeDepth=0,treeToggle}){const{getTriggerProps}',
  'SessionNodeItem props',
)
once(
  '"data-row-key":`session:${node.id}`,className:clsx(',
  '"data-hst-session":"","data-row-key":treeDepth>0?void 0:`session:${node.id}`,className:clsx(',
  'child data-row-key',
)
// 有子会话的父行在标题右侧显示紧凑计数折叠胶囊，不占用左侧缩进列。
once(
  'children:renderSessionTitle(node,title,Rows_module_css_default.draftTag,t)}),!row.blank&&',
  'children:renderSessionTitle(node,title,Rows_module_css_default.draftTag,t)}),treeToggle??null,!row.blank&&',
  'row trailing toggle',
)
// 状态位与标题各加一个标记，样式和树线才能在有展开按钮时仍对准它们。
once(
  'className:Rows_module_css_default.slot,children:!row.archived&&!row.blank&&(showStatus?',
  'className:Rows_module_css_default.slot,"data-hst-slot":"",children:!row.archived&&!row.blank&&(showStatus?',
  'row status slot',
)
once(
  'className:Rows_module_css_default.title,onMouseDown:armRename',
  'className:Rows_module_css_default.title,"data-hst-title":"",onMouseDown:armRename',
  'row title',
)
// 会话级展开按钮的文案；translate 挂在全局上，供内联运行时取用。
once(
  'ctx.effect(()=>ctx.locale.register(NS,{zh,en,ja,es,fr,de,ru,pt}),`ui-workspace: dictionaries`);',
  'ctx.effect(()=>ctx.locale.register(NS,{zh,en,ja,es,fr,de,ru,pt}),`ui-workspace: dictionaries`);'
    + 'ctx.effect(()=>ctx.locale.register(`tokenworks.session-tree`,' + JSON.stringify(TREE_LOCALES) + '),`tokenworks-session-tree: dictionaries`);'
    + 'try{globalThis.__hst=globalThis.__hst||{};__hst.translate=ctx.locale.bind(`tokenworks.session-tree`)}catch{}',
  'workspace dictionaries',
)
// Only top-level rows remain group members; subagent children are attached to
// each visible session node from the Host list's durable parentId/origin facts
// and the subagentCatalog projection. Top-level membership, welcome counts and
// search semantics stay those of the official browser.
once(
  'sessions:expanded?sectionMembers(g.sessions,pinned,archived).map(session=>sessionNode(session,list,statuses,pinned,archived,drafts)):[]',
  'sessions:expanded?hstAttachChildren(sectionMembers(g.sessions,pinned,archived).map(session=>sessionNode(session,list,statuses,pinned,archived,drafts)),list,statuses,pinned,archived,drafts):[]',
  'deriveGroups sessions',
)

// Inline runtime (from src/hst-runtime.js) after the shared imports are bound.
once(
  'let react_jsx_runtime=require("react/jsx-runtime");',
  `let react_jsx_runtime=require("react/jsx-runtime");\n${helpers}\n`,
  'require block',
)

const out = text
assert(!out.includes('@deepseek-ai/dsh-client-ui-workspace'), 'module id must not remain')
await writeFile(path.join(root, 'lib/client.js'), out)
console.log(JSON.stringify({ output: 'lib/client.js', bytes: Buffer.byteLength(out), sha256: sha256(out) }, null, 2))
