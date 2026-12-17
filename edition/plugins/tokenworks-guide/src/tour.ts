// 新手引导：遮罩挖亮界面区域，逐步介绍基本功能，最后引到使用教程。
// DSH 的样式类名随构建变化，目标按无障碍标签、按钮文字和少数稳定属性查找；
// 找不到目标的步骤把说明卡片放在屏幕中央，不挖亮，引导不会卡住或指错位置。

export interface Rect { left: number; top: number; width: number; height: number }

export interface TourStep {
  id: string
  title: [string, string]
  body: [string, string]
  /** 返回要挖亮的元素；null 表示居中显示。 */
  find?: (doc: Document) => Element | null
}

const visible = (el: Element): boolean => {
  const r = el.getBoundingClientRect()
  return r.width > 0 && r.height > 0
}

/** 文字完全等于某个候选的可见元素中，取最靠上、再最靠左的一个。 */
export function findByText(doc: Document, selector: string, labels: string[], within?: (r: DOMRect) => boolean): Element | null {
  const hits = [...doc.querySelectorAll(selector)].filter(el => {
    const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim()
    return labels.includes(text) && visible(el) && (!within || within(el.getBoundingClientRect()))
  })
  hits.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top || a.getBoundingClientRect().left - b.getBoundingClientRect().left)
  return hits[0] ?? null
}

/** 从起点向上找第一个宽高都达到要求的祖先（用于把输入框扩到整个输入卡片）。 */
export function growTo(el: Element | null, minWidth: number, minHeight: number): Element | null {
  let node: Element | null = el
  for (let i = 0; node && i < 8; i++, node = node.parentElement) {
    const r = node.getBoundingClientRect()
    if (r.width >= minWidth && r.height >= minHeight) return node
  }
  return el
}

const inSidebar = (r: DOMRect) => r.left < 480
const composerInput = (doc: Document) =>
  [...doc.querySelectorAll('textarea, [contenteditable="true"]')].filter(visible)
    .sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width)[0] ?? null
const PERMISSIONS = ['仅可查看', '工作区内修改', '完全权限', 'Read Only', 'Workspace Write', 'Full access', 'Auto review']

export const STEPS: TourStep[] = [
  {
    id: 'welcome',
    title: ['欢迎使用词元工坊', 'Welcome to TokenWorks'],
    body: ['花一分钟认识几个常用的地方。随时可以按 Esc 跳过。', 'Take a minute to see where things are. Press Esc to skip at any time.'],
  },
  {
    id: 'new-session',
    title: ['新会话', 'New session'],
    body: ['每个任务从这里开始。一个会话就是一段连续的对话，词元工坊会记住其中的上下文。聊得太长会变慢、发不出去，一个阶段做完就新开会话。', 'Start every task here. A session keeps its own conversation and context. Long sessions get slow and may fail to send; start a new one when a stage is done.'],
    find: doc => findByText(doc, 'button, a, [role="button"]', ['新会话', 'New Session'], inSidebar),
  },
  {
    id: 'workspaces',
    title: ['工作区', 'Workspaces'],
    body: ['工作区就是你电脑上的一个文件夹，词元工坊只在其中读写文件。会话按创建时所在的文件夹分组。', 'A workspace is a folder on your computer; TokenWorks reads and writes files only inside it. Sessions are grouped by the folder they started in.'],
    find: doc => findByText(doc, 'div, span, h2, h3, button', ['工作区', 'Workspaces'], inSidebar),
  },
  {
    id: 'composer',
    title: ['说明你的任务', 'Describe the task'],
    body: ['写清楚要做什么、相关文件在哪、怎样算完成。输入 @ 引用文件或对话，输入 / 调用指令和技能。', 'Say what to do, where the files are and what done looks like. Type @ to reference files or sessions, / for commands and skills.'],
    find: doc => {
      const input = composerInput(doc)
      return input ? growTo(input, input.getBoundingClientRect().width, 90) : null
    },
  },
  {
    id: 'permission-model',
    title: ['权限与模型', 'Permissions and model'],
    body: ['左边决定它能做什么：「工作区内修改」可以新建、修改工作区里的文件，拿不准时就用它；「完全权限」能改工作区以外的文件和系统设置，要慎用。右边选择模型和推理等级，难题可以调高。', 'On the left, choose what it may do: Workspace Write can create and edit files in the workspace and is the safe default; Full Access can change files outside it and system settings, so use it with care. On the right, pick the model and reasoning level.'],
    find: doc => {
      const permission = findByText(doc, 'button, [role="button"], [role="combobox"]', PERMISSIONS)
      const input = composerInput(doc)
      const width = input ? input.getBoundingClientRect().width * 0.8 : 300
      return permission ? growTo(permission, width, 24) : null
    },
  },
  {
    id: 'skills',
    title: ['插件、技能、MCP 与自动化任务', 'Plugins, skills, MCP and automations'],
    body: ['插件加一整块新功能；技能教它一类事怎么做，Word、PPT、表格、PDF 等需要时自动使用，也可以输入 / 手动调用；MCP 连接外部系统，即将推出；自动化任务让它按时去做。', 'Plugins add whole features; skills teach it how to do a kind of task, such as Word, slides, spreadsheets and PDF, used when needed or called with /; MCP connects outside systems and is coming soon; automations run tasks on a schedule.'],
    find: doc => findByText(doc, 'button, a, [role="button"]', ['技能', 'Skills'], inSidebar),
  },
  {
    id: 'files',
    title: ['文件栏', 'Files'],
    body: ['点这里展开右侧栏，浏览工作区里的文件，点开即可预览生成的文档、表格和图片。', 'Open the right sidebar to browse the workspace and preview generated documents, sheets and images.'],
    find: doc => doc.querySelector('[aria-label="打开右侧边栏"], [aria-label="收起右侧边栏"], [aria-label="Open right sidebar"], [aria-label="Collapse right sidebar"]'),
  },
  {
    id: 'account',
    title: ['账户与校园网', 'Account and campus network'],
    body: ['点这里查看剩余用量、打开设置。绿点表示在校园网内；在校外请先连接 iWAN 校园网隧道，否则连不上学校模型。', 'Check remaining quota and open Settings here. A green dot means you are on the campus network; off campus, connect to iWAN first.'],
    find: doc => doc.querySelector('[data-tokenworks-account]'),
  },
  {
    id: 'guide',
    title: ['想了解更多？', 'Want to learn more?'],
    body: ['《使用教程》讲了安装、对话、技能、微信、常见问题等全部内容。以后可以在账户菜单或顶部「应用」菜单里随时打开。', 'The user guide covers everything from installation to troubleshooting. Open it any time from the account menu or the application menu.'],
    find: doc => doc.querySelector('[data-tokenworks-account]'),
  },
]

/** 挖亮框外扩的边距。 */
export const PADDING = 6

/** 卡片位置：优先放在目标右侧，其次下方、上方、左侧；都放不下时居中。坐标限定在视口内。 */
export function placeCard(target: Rect | null, card: { width: number; height: number }, view: { width: number; height: number }, gap = 14): { left: number; top: number } {
  const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v))
  const margin = 16
  if (!target) return { left: (view.width - card.width) / 2, top: (view.height - card.height) / 2 }
  const t = { left: target.left - PADDING, top: target.top - PADDING, right: target.left + target.width + PADDING, bottom: target.top + target.height + PADDING }
  const fitsX = (left: number) => left >= margin && left + card.width <= view.width - margin
  const fitsY = (top: number) => top >= margin && top + card.height <= view.height - margin
  const vertical = clamp(t.top, margin, view.height - card.height - margin)
  const horizontal = clamp(t.left, margin, view.width - card.width - margin)
  const options = [
    { left: t.right + gap, top: vertical, ok: fitsX(t.right + gap) },
    { left: horizontal, top: t.bottom + gap, ok: fitsY(t.bottom + gap) },
    { left: horizontal, top: t.top - gap - card.height, ok: fitsY(t.top - gap - card.height) },
    { left: t.left - gap - card.width, top: vertical, ok: fitsX(t.left - gap - card.width) },
  ]
  const hit = options.find(option => option.ok)
  return hit ? { left: hit.left, top: hit.top } : { left: (view.width - card.width) / 2, top: (view.height - card.height) / 2 }
}

export interface TourOptions {
  zh: boolean
  onDone: (reason: 'finished' | 'skipped') => void
  onOpenGuide: () => void
  doc?: Document
  steps?: TourStep[]
}

const ROOT_ID = 'tokenworks-tour'
let stopCurrent: (() => void) | null = null
export const tourRunning = () => stopCurrent !== null
/** 收起正在进行的引导（不记为已看过）。 */
export function stopTour(): void { stopCurrent?.() }

export function startTour({ zh, onDone, onOpenGuide, doc = document, steps = STEPS }: TourOptions): void {
  if (doc.getElementById(ROOT_ID)) return
  const L = (pair: [string, string]) => pair[zh ? 0 : 1]
  const win = doc.defaultView ?? window
  const root = doc.createElement('div')
  root.id = ROOT_ID
  // 透明层挡住页面操作；挖亮框用超大阴影形成遮罩。
  root.style.cssText = 'position:fixed;inset:0;z-index:1100;pointer-events:auto'
  const hole = doc.createElement('div')
  hole.setAttribute('aria-hidden', 'true')
  hole.style.cssText = 'position:fixed;border-radius:12px;box-shadow:0 0 0 9999px var(--dsw-alias-bg-mask-1);'
    + 'outline:2px solid var(--dsw-alias-brand-primary);outline-offset:0;transition:left .25s ease,top .25s ease,width .25s ease,height .25s ease,opacity .2s'
  const card = doc.createElement('div')
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-modal', 'true')
  card.style.cssText = 'position:fixed;width:340px;max-width:calc(100vw - 32px);box-sizing:border-box;padding:18px 18px 14px;border-radius:14px;'
    + 'background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);border:.5px solid var(--dsw-alias-border-l3);'
    + 'box-shadow:var(--dsw-elevation-prominent);font-size:14px;line-height:1.7;transition:left .25s ease,top .25s ease'
  const title = doc.createElement('div')
  title.style.cssText = 'font-size:16px;font-weight:600;margin-bottom:6px'
  const body = doc.createElement('div')
  body.style.cssText = 'color:var(--dsw-alias-label-secondary)'
  const foot = doc.createElement('div')
  foot.style.cssText = 'display:flex;align-items:center;gap:8px;margin-top:14px'
  const count = doc.createElement('span')
  count.style.cssText = 'flex:1;font-size:12px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums'
  const PRIMARY = 'border:0;background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)'
  const SECONDARY = 'border:.5px solid var(--dsw-alias-border-l4);background:transparent;color:inherit'
  const button = (label: string, primary = false) => {
    const b = doc.createElement('button')
    b.type = 'button'
    b.textContent = label
    // 颜色与尺寸对齐 DSH Button 的 primary / outline、sm 档（28px 高）。
    b.style.cssText = 'height:28px;box-sizing:border-box;font:inherit;font-size:13px;line-height:20px;padding:0 12px;border-radius:8px;cursor:pointer;'
      + (primary ? PRIMARY : SECONDARY)
    return b
  }
  const skip = button(zh ? '跳过' : 'Skip')
  const back = button(zh ? '上一步' : 'Back')
  const next = button(zh ? '下一步' : 'Next', true)
  const guide = button(zh ? '打开使用教程' : 'Open user guide', true)
  foot.append(count, skip, back, next, guide)
  card.append(title, body, foot)
  root.append(hole, card)

  let index = 0
  let timer: ReturnType<typeof setInterval> | undefined
  const layout = () => {
    const step = steps[index]
    const el = step.find?.(doc) ?? null
    const r = el?.getBoundingClientRect()
    const target = r && r.width > 0 && r.height > 0 ? { left: r.left, top: r.top, width: r.width, height: r.height } : null
    if (target) {
      hole.style.opacity = '1'
      Object.assign(hole.style, { left: `${target.left - PADDING}px`, top: `${target.top - PADDING}px`, width: `${target.width + PADDING * 2}px`, height: `${target.height + PADDING * 2}px` })
    } else {
      // 居中步骤：遮罩铺满，挖亮框缩成中心一点。
      Object.assign(hole.style, { left: `${win.innerWidth / 2}px`, top: `${win.innerHeight / 2}px`, width: '0px', height: '0px', opacity: '0' })
    }
    if (!target) root.style.background = 'var(--dsw-alias-bg-mask-1)'
    else root.style.background = 'transparent'
    const box = card.getBoundingClientRect()
    const at = placeCard(target, { width: box.width || 340, height: box.height || 180 }, { width: win.innerWidth, height: win.innerHeight })
    card.style.left = `${Math.round(at.left)}px`
    card.style.top = `${Math.round(at.top)}px`
  }
  const render = () => {
    const step = steps[index]
    const last = index === steps.length - 1
    title.textContent = L(step.title)
    body.textContent = L(step.body)
    card.setAttribute('aria-label', L(step.title))
    count.textContent = `${index + 1} / ${steps.length}`
    back.hidden = index === 0
    next.textContent = last ? (zh ? '完成' : 'Done') : (zh ? '下一步' : 'Next')
    // 最后一步「完成」改为次要样式，突出「打开使用教程」。
    next.style.background = last ? 'transparent' : 'var(--dsw-alias-button-primary-fill)'
    next.style.color = last ? 'inherit' : 'var(--dsw-alias-label-primary-foreground)'
    next.style.border = last ? '.5px solid var(--dsw-alias-border-l4)' : '0'
    guide.hidden = !last
    skip.hidden = last
    layout()
    ;(last ? guide : next).focus()
  }
  const finish = (reason: 'finished' | 'skipped', notify = true) => {
    if (timer) clearInterval(timer)
    win.removeEventListener('resize', layout)
    doc.removeEventListener('keydown', onKey, true)
    root.remove()
    stopCurrent = null
    if (notify) onDone(reason)
  }
  const go = (delta: number) => {
    const target = index + delta
    if (target >= steps.length) return finish('finished')
    if (target < 0) return
    index = target
    render()
  }
  function onKey(event: KeyboardEvent) {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(index === steps.length - 1 ? 'finished' : 'skipped') }
    else if (event.key === 'ArrowRight') { event.preventDefault(); go(1) }
    else if (event.key === 'ArrowLeft') { event.preventDefault(); go(-1) }
  }
  skip.addEventListener('click', () => finish('skipped'))
  back.addEventListener('click', () => go(-1))
  next.addEventListener('click', () => go(1))
  guide.addEventListener('click', () => { finish('finished'); onOpenGuide() })
  doc.addEventListener('keydown', onKey, true)
  win.addEventListener('resize', layout)
  // 侧栏展开、列表加载会移动目标：定时重新定位。
  timer = setInterval(layout, 400)
  // 插件卸载时收起引导，不算看过。
  stopCurrent = () => finish('skipped', false)
  doc.body.append(root)
  render()
}
