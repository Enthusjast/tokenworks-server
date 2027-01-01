/* 词元工坊 · 下一句建议 —— 客户端。
 * 解析助手最后一条文本里的隐藏引用定义，在空输入框里显示灰字；Tab 只填草稿，绝不发送。
 * 不发任何网络请求、不读会话存储、不写文件、不起子进程、无遥测。
 */
window.__ModuleLoader__.load({
  id: '@ustc/tokenworks-next-turn-ghost',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } = React

    const NS = 'tokenworks-next-turn-ghost'
    const LABEL = 'tokenworks-next-turn'
    const MARKER = 'TOKENWORKS_NEXT_TURN'
    const DEFAULT_MAX_LENGTH = 160
    const MIN_MAX_LENGTH = 40
    const MAX_MAX_LENGTH = 400

    // 底座 DOM 约定（升级风险点，README 里逐条列出）。
    const CARD = '[data-composer-card]'
    const PLACEHOLDER = '[data-composer-placeholder]'
    const INPUT = '[data-composer-input]'
    const MENU = '[data-trigger-menu], [data-composer-card] [role="listbox"]'

    /** 把任意值读成 40–400 之间的整数上限。 */
    function clampLength(value) {
      const raw = Number(value)
      if (!Number.isFinite(raw)) return DEFAULT_MAX_LENGTH
      return Math.min(MAX_MAX_LENGTH, Math.max(MIN_MAX_LENGTH, Math.trunc(raw)))
    }

    /** 按 Unicode 码点截断：不会把代理对拆开，结果不超过 limit 个码点。 */
    function truncateCodePoints(text, limit) {
      const points = Array.from(String(text))
      if (points.length <= limit) return points.join('')
      if (limit <= 1) return '\u2026'
      return points.slice(0, limit - 1).join('') + '\u2026'
    }

    const DEFINITION = new RegExp('^ {0,3}\\[' + LABEL + '\\]:[ \\t]*#[ \\t]*"([^"\\r\\n]*)"[ \\t]*$', 'i')
    const MARKER_PREFIX = new RegExp('^' + MARKER + '[ \\t]*[:\uFF1A][ \\t]*', 'i')

    /**
     * 从助手文本里取出建议：只看围栏代码块、缩进代码块、行内代码之外的定义行；
     * 必须带 marker 且引号成对；多条定义时取最后一条。
     */
    function extractPrediction(raw) {
      const text = String(raw === undefined || raw === null ? '' : raw)
      if (!text) return ''
      let fence = null
      let found = ''
      for (const line of text.split(/\r\n|\r|\n/)) {
        const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
        if (fence === null) {
          if (fenceMatch) {
            fence = { char: fenceMatch[1][0], length: fenceMatch[1].length }
            continue
          }
        } else {
          if (fenceMatch && fenceMatch[1][0] === fence.char && fenceMatch[1].length >= fence.length && fenceMatch[2].trim() === '') {
            fence = null
          }
          continue
        }
        if (/^ {4,}\S/.test(line)) continue
        if (line.indexOf('`') >= 0) continue
        const match = DEFINITION.exec(line)
        if (!match) continue
        const title = match[1].trim()
        const marked = MARKER_PREFIX.exec(title)
        if (!marked) continue
        found = title.slice(marked[0].length)
      }
      return found
    }

    /** 规整建议文本，并按上限做码点安全的硬截断。 */
    function cleanPrediction(raw, limit) {
      let text = String(raw === undefined || raw === null ? '' : raw)
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/\s{2,}/g, ' ')
        .trim()
      const pairs = { '"': '"', "'": "'", '`': '`', '\u201C': '\u201D', '\u2018': '\u2019' }
      if (text.length >= 2 && pairs[text[0]] === text[text.length - 1]) text = text.slice(1, -1).trim()
      if (!text) return ''
      if (/^(?:none|n\/a|null|\u65E0|\u6CA1\u6709|\u65E0\u6CD5\u9884\u6D4B|\u7121\u6CD5\u9810\u6E2C)$/i.test(text)) return ''
      if (text.toUpperCase().indexOf(MARKER) >= 0) return ''
      if (/^(?:as an ai|i (?:cannot|can't|am unable))/i.test(text)) return ''
      return truncateCodePoints(text, clampLength(limit))
    }

    /** 整段可见回答是 JSON 之类的机器输出时不显示灰字。 */
    function looksStructured(text) {
      const trimmed = String(text === undefined || text === null ? '' : text).trim()
      if (!/^[{[]/.test(trimmed)) return false
      try {
        JSON.parse(trimmed)
        return true
      } catch {
        return false
      }
    }

    /** 最后一条助手步骤之后只允许出现本回合的尾巴节点。 */
    const ALLOWED_AFTER = new Set(['turn-tail'])

    /**
     * 从会话快照里挑出可以显示建议的最后一条助手文本。
     * @returns {{ key: string, text: string } | null}
     */
    function pickAssistant(snapshot) {
      const nodes = snapshot && snapshot.nodes
      const order = snapshot && snapshot.order
      if (!nodes || typeof nodes.get !== 'function' || !Array.isArray(order)) return null
      let index = -1
      let node = null
      for (let i = 0; i < order.length; i += 1) {
        const candidate = nodes.get(order[i])
        if (candidate && candidate.kind === 'assistant-step' && candidate.data) {
          index = i
          node = candidate
        }
      }
      if (!node) return null
      for (let i = index + 1; i < order.length; i += 1) {
        const later = nodes.get(order[i])
        if (later && !ALLOWED_AFTER.has(later.kind)) return null
      }
      const data = node.data
      if (data.status !== 'settled') return null
      if (data.finalNode && data.finalNode.interrupted === true) return null
      const blocks = Array.isArray(data.blocks) ? data.blocks : []
      const texts = blocks.filter(block => block && block.kind === 'text').map(block => String(block.text || ''))
      const lastBlock = blocks.length > 0 ? blocks[blocks.length - 1] : null
      if (!lastBlock || lastBlock.kind !== 'text') return null
      const text = texts.join('\n')
      if (!text) return null
      const visible = text.split(/\r\n|\r|\n/).filter(line => !DEFINITION.test(line)).join('\n')
      if (looksStructured(visible)) return null
      return { key: String(node.key || node.id || ''), text }
    }

    const encodedCache = new WeakMap()

    /** useChat 的选择器：返回 "<节点 key>\0<原始建议>"，保持引用稳定。 */
    function encodePrediction(snapshot) {
      if (!snapshot || typeof snapshot !== 'object') return ''
      if (encodedCache.has(snapshot)) return encodedCache.get(snapshot)
      const picked = pickAssistant(snapshot)
      let value = ''
      if (picked && picked.key) {
        const raw = extractPrediction(picked.text)
        if (raw) value = picked.key + '\u0000' + raw
      }
      encodedCache.set(snapshot, value)
      return value
    }

    /** 读设置表单的当前值；读不到时按默认值（开启、上限 160）。 */
    function readSettings(value) {
      const source = value !== null && typeof value === 'object' ? value : {}
      return { enabled: source.enabled !== false, maxLength: clampLength(source.maxLength) }
    }

    /**
     * 灰字什么时候可见：开关开着、有建议、回合已结束、没有被关掉，
     * 草稿为空、没有附件、没有排队消息、输入框处于可编辑状态、当前没有待回答的提问或审批。
     */
    function shouldShowGhost(state) {
      if (!state || state.enabled !== true || !state.prediction) return false
      if (!state.activeKey || state.activeKey === state.dismissedKey) return false
      if (state.running === true) return false
      if (state.pendingInteraction) return false
      if (state.phase !== undefined && state.phase !== 'plain') return false
      if (String(state.draft === undefined || state.draft === null ? '' : state.draft) !== '') return false
      if (Array.isArray(state.attachmentIds) && state.attachmentIds.length > 0) return false
      if (Array.isArray(state.queue) && state.queue.length > 0) return false
      return true
    }

    /**
     * 按键判定：只有「灰字可见 + 焦点在输入框 + 不在输入法组合 + 没有菜单」时才接管。
     * @returns {'accept' | 'dismiss' | 'pass'}
     */
    function decideKey(input) {
      if (!input || input.visible !== true || input.focused !== true) return 'pass'
      if (input.isComposing === true || input.keyCode === 229 || input.key === 'Process' || input.composing === true) return 'pass'
      if (input.menuOpen === true) return 'pass'
      const draft = String(input.draft === undefined || input.draft === null ? '' : input.draft)
      if (draft.startsWith('/') || draft.startsWith('@')) return 'pass'
      const modified = input.shiftKey === true || input.ctrlKey === true || input.altKey === true || input.metaKey === true
      if (input.key === 'Escape') return modified ? 'pass' : 'dismiss'
      if (input.key !== 'Tab') return 'pass'
      return modified ? 'pass' : 'accept'
    }

    const ZH = {
      nav: '\u4E0B\u4E00\u53E5\u5EFA\u8BAE',
      title: '\u4E0B\u4E00\u53E5\u5EFA\u8BAE',
      intro: '\u56DE\u590D\u7ED3\u675F\u540E\uFF0C\u5728\u7A7A\u8F93\u5165\u6846\u91CC\u7528\u7070\u5B57\u663E\u793A\u4E00\u6761\u4F60\u4E0B\u4E00\u53E5\u53EF\u80FD\u8BF4\u7684\u8BDD\u3002\u6309 Tab \u53EA\u628A\u5B83\u586B\u8FDB\u8349\u7A3F\uFF0C\u4E0D\u4F1A\u53D1\u9001\uFF1B\u6309 Esc \u5173\u6389\u7070\u5B57\u3002',
      enable: '\u663E\u793A\u4E0B\u4E00\u53E5\u5EFA\u8BAE',
      enableHint: '\u5173\u6389\u540E\u4E0D\u518D\u5411\u6A21\u578B\u6CE8\u5165\u7EA6\u5B9A\uFF0C\u8F93\u5165\u6846\u4E5F\u4E0D\u518D\u663E\u793A\u7070\u5B57\u3002',
      length: '\u7070\u5B57\u957F\u5EA6\u4E0A\u9650',
      lengthHint: '\u8D85\u8FC7\u4E0A\u9650\u7684\u5EFA\u8BAE\u4F1A\u88AB\u622A\u65AD\uFF08\u6309\u5B57\u7B26\u8BA1\uFF0C\u4E0D\u4F1A\u622A\u65AD emoji\uFF09\u3002',
      cost: '\u5EFA\u8BAE\u7531\u4E3B\u56DE\u590D\u987A\u5E26\u5199\u51FA\uFF1A\u5B83\u4F1A\u8FDB\u5165\u4F1A\u8BDD\u65E5\u5FD7\u3001\u5BFC\u51FA\u548C\u5907\u4EFD\uFF0C\u5E76\u5728\u540E\u7EED\u8F6E\u6B21\u4F5C\u4E3A\u5386\u53F2\u91CD\u53D1\uFF1B\u731C\u51FA\u7684\u5B57\u4E5F\u8BA1\u5165\u4E3B\u56DE\u590D\u7684\u7528\u91CF\u3002',
      saveFailed: '\u8BBE\u7F6E\u6CA1\u6709\u4FDD\u5B58\u6210\u529F\uFF0C\u8BF7\u91CD\u8BD5\u3002',
    }

    const EN = {
      nav: 'Next-turn suggestion',
      title: 'Next-turn suggestion',
      intro: 'After a reply, one predicted next message appears as ghost text in the empty composer. Tab only fills the draft and never sends; Esc hides the ghost text.',
      enable: 'Show the next-turn suggestion',
      enableHint: 'When off, no convention is injected into the prompt and no ghost text is shown.',
      length: 'Ghost text length limit',
      lengthHint: 'Longer suggestions are truncated (counted in characters; emoji are never split).',
      cost: 'The suggestion is written by the main reply: it lands in the session log, exports and backups, and is resent as history in later turns; the guessed words also count toward the main reply usage.',
      saveFailed: 'The setting was not saved. Please try again.',
    }

    function GhostOverlay(props) {
      const { useChat, useInput, useSession, inputActions, sessionId, form } = props
      const t = typeof props.t === 'function' ? props.t : key => key
      // 状态钩子：标准属性里有就用，没有就用空钩子；整个挂载期内保持同一个钩子。
      const statusHookRef = useRef(null)
      if (statusHookRef.current === null) {
        statusHookRef.current = typeof props.useSessionStatus === 'function' ? props.useSessionStatus : () => undefined
      }
      const encoded = useChat(encodePrediction)
      const draft = useInput(state => state.draft)
      const phase = useInput(state => state.phase)
      const attachmentIds = useInput(state => state.attachmentIds)
      const queue = useInput(state => state.queue)
      const running = useSession(state => state.running)
      const pending = statusHookRef.current(state =>
        state && typeof state.get === 'function' ? state.get(sessionId)?.pendingInteraction : undefined)
      const subscribe = useMemo(() => form.subscribe.bind(form), [form])
      const getSnapshot = useMemo(() => form.getSnapshot.bind(form), [form])
      const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
      const settings = readSettings(snapshot && snapshot.value)
      const [dismissedKey, setDismissedKey] = useState('')
      const [box, setBox] = useState(null)
      const rootRef = useRef(null)

      let activeKey = ''
      let prediction = ''
      if (typeof encoded === 'string' && encoded) {
        const cut = encoded.indexOf('\u0000')
        if (cut > 0) {
          activeKey = encoded.slice(0, cut)
          prediction = cleanPrediction(encoded.slice(cut + 1), settings.maxLength)
        }
      }

      const visible = shouldShowGhost({
        enabled: settings.enabled,
        prediction,
        activeKey,
        dismissedKey,
        running,
        pendingInteraction: pending,
        phase,
        draft,
        attachmentIds,
        queue,
      })

      // 量出官方占位符的位置，把灰字叠在同一处；可见时把占位符临时藏起来，退出时原样恢复。
      useLayoutEffect(() => {
        if (!visible) {
          setBox(previous => (previous === null ? previous : null))
          return undefined
        }
        const root = rootRef.current
        const card = root && root.closest ? root.closest(CARD) : null
        const placeholder = card && card.querySelector ? card.querySelector(PLACEHOLDER) : null
        if (!root || !card || !placeholder) return undefined
        const previousVisibility = placeholder.style.visibility
        placeholder.style.visibility = 'hidden'
        const measure = () => {
          const origin = (root.offsetParent || card).getBoundingClientRect()
          const target = placeholder.getBoundingClientRect()
          const next = {
            top: target.top - origin.top,
            left: target.left - origin.left,
            width: target.width,
            height: target.height,
          }
          setBox(previous => (previous
            && previous.top === next.top && previous.left === next.left
            && previous.width === next.width && previous.height === next.height ? previous : next))
        }
        measure()
        let observer = null
        if (typeof ResizeObserver === 'function') {
          observer = new ResizeObserver(measure)
          observer.observe(card)
          observer.observe(placeholder)
        }
        window.addEventListener('resize', measure)
        return () => {
          if (observer) observer.disconnect()
          window.removeEventListener('resize', measure)
          placeholder.style.visibility = previousVisibility
        }
      }, [visible, prediction])

      useEffect(() => {
        if (!visible || !inputActions) return undefined
        const onKeyDown = (event) => {
          if (event.defaultPrevented) return
          const root = rootRef.current
          const card = root && root.closest ? root.closest(CARD) : null
          if (!card) return
          const active = document.activeElement
          const editor = active && active.closest ? active.closest(INPUT) : null
          const decision = decideKey({
            key: event.key,
            shiftKey: event.shiftKey,
            ctrlKey: event.ctrlKey,
            altKey: event.altKey,
            metaKey: event.metaKey,
            isComposing: event.isComposing,
            keyCode: event.keyCode,
            composing: !!editor && editor.hasAttribute('data-composer-composing'),
            visible: true,
            focused: !!editor && card.contains(active),
            draft,
            menuOpen: document.querySelector(MENU) !== null,
          })
          if (decision === 'pass') return
          if (decision === 'dismiss') {
            event.preventDefault()
            event.stopPropagation()
            setDismissedKey(activeKey)
            return
          }
          let inserted = false
          try {
            // 只写草稿：任何路径都不调用 inputActions.submit()。
            inserted = inputActions.insertText(prediction, inputActions.captureInsertion()) === true
          } catch {
            inserted = false
          }
          if (!inserted) return
          event.preventDefault()
          event.stopPropagation()
        }
        window.addEventListener('keydown', onKeyDown, true)
        return () => window.removeEventListener('keydown', onKeyDown, true)
      }, [visible, prediction, activeKey, draft, inputActions])

      if (!visible) return null
      const frame = box || { top: 0, left: 0, width: 0, height: 0 }
      return h('span', {
        ref: rootRef,
        'data-tw-next-turn': 'true',
        'aria-hidden': 'true',
        title: t('nav'),
        style: {
          position: 'absolute',
          top: frame.top,
          left: frame.left,
          width: frame.width,
          height: frame.height,
          overflow: 'hidden',
          whiteSpace: 'nowrap',
          textOverflow: 'ellipsis',
          pointerEvents: 'none',
          userSelect: 'none',
          font: 'inherit',
          color: 'var(--dsw-alias-label-caption)',
          visibility: box ? 'visible' : 'hidden',
        },
      }, prediction)
    }

    function SettingsSection(props) {
      const { form } = props
      const t = typeof props.t === 'function' ? props.t : key => key
      const subscribe = useMemo(() => form.subscribe.bind(form), [form])
      const getSnapshot = useMemo(() => form.getSnapshot.bind(form), [form])
      const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
      const settings = readSettings(snapshot && snapshot.value)
      const [lengthDraft, setLengthDraft] = useState(String(settings.maxLength))
      const [error, setError] = useState('')
      useEffect(() => { setLengthDraft(String(settings.maxLength)) }, [settings.maxLength])
      const write = (field, value) => {
        setError('')
        Promise.resolve(form.set(field, value))
          .then(ok => { if (ok !== true) setError(t('saveFailed')) })
          .catch(() => setError(t('saveFailed')))
      }
      const commitLength = () => {
        const next = clampLength(lengthDraft)
        setLengthDraft(String(next))
        if (next !== settings.maxLength) write('maxLength', next)
      }
      const row = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 24, padding: '14px 0' }
      const name = { fontSize: 14, lineHeight: '20px', color: 'var(--dsw-alias-label-primary)' }
      const hint = { marginTop: 4, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' }
      return h('div', { style: { maxWidth: 760 } },
        h('h2', { style: { margin: '0 0 6px', fontSize: 21, lineHeight: '28px', color: 'var(--dsw-alias-label-primary)' } }, t('title')),
        h('p', { style: { margin: 0, fontSize: 13, lineHeight: '20px', color: 'var(--dsw-alias-label-secondary)' } }, t('intro')),
        h('div', { style: row },
          h('div', { style: { minWidth: 0 } },
            h('div', { style: name }, t('enable')),
            h('div', { style: hint }, t('enableHint'))),
          h('input', {
            type: 'checkbox',
            checked: settings.enabled,
            'aria-label': t('enable'),
            style: { width: 18, height: 18, cursor: 'pointer', accentColor: 'var(--dsw-alias-brand-primary)' },
            onChange: event => write('enabled', event.currentTarget.checked),
          })),
        h('div', { style: row },
          h('div', { style: { minWidth: 0 } },
            h('div', { style: name }, t('length')),
            h('div', { style: hint }, t('lengthHint'))),
          h('input', {
            type: 'number',
            min: MIN_MAX_LENGTH,
            max: MAX_MAX_LENGTH,
            value: lengthDraft,
            'aria-label': t('length'),
            style: {
              boxSizing: 'border-box',
              width: 96,
              minHeight: 32,
              padding: '4px 8px',
              border: '1px solid var(--dsw-alias-border-l2)',
              borderRadius: 6,
              background: 'var(--dsw-alias-fill-l3)',
              color: 'var(--dsw-alias-label-primary)',
              font: 'inherit',
            },
            onChange: event => setLengthDraft(event.currentTarget.value),
            onBlur: commitLength,
            onKeyDown: event => { if (event.key === 'Enter') commitLength() },
          })),
        h('p', { style: hint }, t('cost')),
        error ? h('p', { role: 'alert', style: { ...hint, color: 'var(--dsw-alias-state-error-primary)' } }, error) : null,
      )
    }

    return {
      inject: ['slots', 'locale', 'configForms'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'next-turn-ghost: dictionaries')
        const t = ctx.locale.bind(NS)
        const form = ctx.configForms.get(NS)
        ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
          name: 'conversation.input.overlay',
          id: NS,
          order: 80,
          inject: () => ({ form, t }),
        }, GhostOverlay))
        ctx.effect(() => ctx.configForms.whileServed([NS], () => ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: NS,
          order: 120,
          label: () => t('nav'),
          inject: () => ({ form, t }),
        }, SettingsSection))))
      },
      // 仅供离线单测使用的纯函数；运行时不依赖它们。
      __nextTurnTest: {
        NS,
        LABEL,
        MARKER,
        DEFAULT_MAX_LENGTH,
        clampLength,
        truncateCodePoints,
        extractPrediction,
        cleanPrediction,
        looksStructured,
        pickAssistant,
        encodePrediction,
        readSettings,
        shouldShowGhost,
        decideKey,
        ZH,
        EN,
      },
    }
  },
})
