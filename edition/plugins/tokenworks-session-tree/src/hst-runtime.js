/* TokenWorks session tree adaptation runtime helpers.
 * Adapted for DeepSeek Harness 0.3.0-rc.5 from the MIT-licensed
 * BestQ-A/dsh-session-tree tree model (see NOTICE.md).
 * This file is embedded verbatim into lib/client.js by scripts/adapt.mjs.
 */

function hstContainsCurrent(node) {
  if (node.hstCurrent === true) return true;
  const children = node.children;
  if (!children) return false;
  for (let i = 0; i < children.length; i += 1) {
    if (hstContainsCurrent(children[i])) return true;
  }
  return false;
}

// 会话级折叠状态只存在内存里：重启后恢复默认展开，不会把用户收起的分支永久藏起来。
const hstCollapsed = new Set();

/** 取随包注册的会话树文案；没有注册成功时退回内置中文，保证按钮仍然可读。 */
function hstLabel(key, fallback, params) {
  try {
    const translate = globalThis.__hst && globalThis.__hst.translate;
    if (typeof translate === 'function') {
      const text = translate(key, params);
      if (typeof text === 'string' && text && text !== key) return text;
    }
  } catch { /* 文案缺失不影响展开收起 */ }
  return fallback;
}

function hstToggleLabel(expanded, count) {
  const fallback = expanded ? `收起 ${count} 个子会话` : `展开 ${count} 个子会话`;
  return hstLabel(expanded ? 'session-tree.collapse' : 'session-tree.expand', fallback, { n: count });
}

function hstSubagentCatalog(list, id) {
  const snapshot = list.projectionsBySession && list.projectionsBySession[id];
  const values = snapshot && snapshot.values;
  if (values && Array.isArray(values.subagentCatalog)) return values.subagentCatalog;
  const summary = list.byId && list.byId[id];
  const projected = summary && summary.projectionValues;
  return projected && Array.isArray(projected.subagentCatalog) ? projected.subagentCatalog : [];
}

/**
 * Turn visible top-level session rows into a forest of native subagent children.
 * 0.3 keeps ordinary sessions in the sidebar but leaves subagent children in the
 * Host list (origin === 'subagent', parentId set). Build children only from
 * those durable facts; never add a subagent as a top-level row.
 */
function hstAttachChildren(roots, list, statuses, pinned, archived, drafts) {
  const byParent = new Map();
  const add = (parentId, id) => {
    let ids = byParent.get(parentId);
    if (ids === undefined) {
      ids = [];
      byParent.set(parentId, ids);
    }
    if (!ids.includes(id)) ids.push(id);
  };
  const ids = list && Array.isArray(list.ids) ? list.ids : [];
  for (let i = 0; i < ids.length; i += 1) {
    const summary = list.byId[ids[i]];
    if (summary && summary.origin === 'subagent' && summary.parentId !== undefined) {
      add(summary.parentId, summary.id);
    }
  }
  if (list && list.byId) {
    const entries = Object.values(list.byId);
    for (let i = 0; i < entries.length; i += 1) {
      const summary = entries[i];
      if (summary && summary.origin === 'subagent' && summary.parentId !== undefined) {
        add(summary.parentId, summary.id);
      }
    }
  }
  const actual = Object.values(list.byId).find(row => (row.retainedBy && row.retainedBy.mainView) > 0);
  const currentSubagent = actual && actual.origin === 'subagent' ? actual.id : undefined;
  const visiting = new Set();

  function attach(node) {
    if (visiting.has(node.id)) return node;
    visiting.add(node.id);
    const catalog = hstSubagentCatalog(list, node.id);
    const childIds = (byParent.get(node.id) || []).slice();
    for (let i = 0; i < catalog.length; i += 1) {
      const entry = catalog[i];
      if (!entry || entry.mode === 'external' || entry.id === node.id) continue;
      if (!childIds.includes(entry.id)) childIds.push(entry.id);
    }
    const children = [];
    for (let i = 0; i < childIds.length; i += 1) {
      const id = childIds[i];
      if (visiting.has(id)) continue;
      const entry = catalog.find(candidate => candidate && candidate.id === id);
      let summary = list.byId[id];
      if (summary === undefined) {
        if (entry === undefined) continue;
        summary = {
          id,
          title: entry.label || entry.name || '',
          displayTitle: entry.label || entry.name || id,
          cwd: node.cwd,
          parentId: node.id,
          origin: 'subagent',
          blank: false,
          running: false,
          updatedAt: typeof entry.createdAt === 'number' ? entry.createdAt : 0,
        };
      }
      if (summary.origin !== 'subagent') continue;
      let child;
      try {
        child = sessionNode(summary, list, statuses, pinned, archived, drafts);
      } catch {
        continue;
      }
      child.blank = false;
      // 标题缺失时退回目录条目里的名称，不显示路由名徽标。
      if (!child.title) child.title = summary.displayTitle || summary.title || (entry && (entry.label || entry.name)) || summary.id || '';
      child.origin = 'subagent';
      child.parentId = node.id;
      if (id === currentSubagent) child.hstCurrent = true;
      attach(child);
      children.push(child);
    }
    if (children.length > 0) node.children = children;
    if (children.some(hstContainsCurrent)) node.hstHasCurrentSubagent = true;
    visiting.delete(node.id);
    return node;
  }

  for (let i = 0; i < roots.length; i += 1) attach(roots[i]);
  return roots;
}

function SessionNodeItem(props) {
  const { node, currentId } = props;
  const children = Array.isArray(node.children) ? node.children : [];
  const depth = props.hstDepth || 0;
  const hasChildren = children.length > 0;
  // 正在查看的子会话所在的祖先链始终展开，但当前选中的会话本身仍可折叠自己的下级。
  const pinned = node.hstHasCurrentSubagent === true;
  const [collapsed, setCollapsed] = react.useState(() => hstCollapsed.has(node.id));
  const isCollapsed = hasChildren && collapsed && !pinned;
  // 有子会话的父行在标题右侧显示紧凑计数胶囊，无子会话的行不渲染占位，实现全栏顶格左对齐。
  const toggle = hasChildren
    ? react_jsx_runtime.jsxs('button', {
        type: 'button',
        className: 'hst-session-toggle',
        'aria-expanded': !isCollapsed,
        'aria-disabled': pinned ? true : undefined,
        'data-hst-pinned': pinned ? 'true' : undefined,
        'aria-label': hstToggleLabel(!isCollapsed, children.length),
        title: hstToggleLabel(!isCollapsed, children.length),
        onClick: event => {
          event.stopPropagation();
          event.preventDefault();
          if (pinned) return;
          if (isCollapsed) hstCollapsed.delete(node.id);
          else hstCollapsed.add(node.id);
          setCollapsed(!isCollapsed);
        },
        children: [
          react_jsx_runtime.jsx('span', { className: 'hst-session-count', children: children.length }),
          react_jsx_runtime.jsx('span', { className: 'hst-session-arrow', 'aria-hidden': true }),
        ],
      })
    : null;
  const row = react_jsx_runtime.jsx(HstSessionRowItem, {
    ...props,
    node,
    currentId: node.hstCurrent === true ? node.id : node.hstHasCurrentSubagent === true ? undefined : currentId,
    treeDepth: depth,
    treeToggle: toggle,
  });
  const childrenElement = hasChildren
    ? react_jsx_runtime.jsx('div', {
        className: 'hst-children',
        role: 'group',
        'data-hst-children-of': node.id,
        'data-hst-collapsed': isCollapsed ? 'true' : undefined,
        'aria-hidden': isCollapsed ? true : undefined,
        children: react_jsx_runtime.jsx('div', {
          className: 'hst-children-inner',
          children: children.map(child => react_jsx_runtime.jsx(SessionNodeItem, {
            ...props,
            node: child,
            drag: undefined,
            onReveal: undefined,
            hstDepth: depth + 1,
          }, child.id)),
        }),
      })
    : null;
  if (depth === 0) {
    return react_jsx_runtime.jsxs(react_jsx_runtime.Fragment, { children: [row, childrenElement] });
  }
  return react_jsx_runtime.jsxs('div', {
    className: 'hst-subtree',
    'data-hst-depth': depth,
    children: [row, childrenElement],
  });
}
