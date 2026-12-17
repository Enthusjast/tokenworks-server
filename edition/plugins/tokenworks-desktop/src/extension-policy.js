// 扩展入口的两条规则（docs/official-desktop/CICD.md「扩展入口」）：
// 1. 「允许安装和创建插件」默认打开，可在通用设置里关闭。关闭时「插件」页没有「添加插件」，
//    各处「更多」菜单没有「创建你的插件」。官方页面通过可选的 pluginAuthoringPolicy 服务读取。
// 2. 设置里的「内置插件」是给开发者看的底层清单，只在打开「开发者工具」后出现在导航里。
// 这里的两个函数不依赖界面库，可以单独测试。
export const PLUGIN_AUTHORING_FIELD='allowPluginAuthoring'
export const DESKTOP_NAMESPACE='tokenworks-desktop'

/** 从配置快照读开关：未保存过时取默认值（打开）。 */
export const pluginAuthoringAllowed=snapshot=>snapshot?.status==='ready'&&snapshot.value?.[PLUGIN_AUTHORING_FIELD]!==false

/** 插件安装与创建是否开放：配置读到之后，除非明确存为 false 都算开放；配置还没读到时按关闭处理。 */
export function pluginAuthoringPolicy(form) {
  const allowed=()=>pluginAuthoringAllowed(form.getSnapshot())
  return {
    getSnapshot:allowed,
    subscribe(listener) {
      let previous=allowed()
      return form.subscribe(()=>{
        const next=allowed()
        if(next===previous)return
        previous=next
        listener()
      })
    },
  }
}

/**
 * 给设置导航的排序表加上「哪些页不显示」。developerTools 到位之前按未开启处理。
 * 别的插件可以用 hide(id) 用自己的一页替代导航里的另一项（例如「微信控制」替代 dsh-wechat 的「微信」，MOBILE-BRIDGE.md §16.6），
 * 返回的函数取消隐藏；同一页被几处隐藏时，全部取消才重新显示。
 * @param order 原来的排序函数（settings-order.js）。
 * @returns 排序函数，带 hidden、hide、version、subscribe，以及接上开发者工具状态的 connect。
 */
export function sectionOrderWithVisibility(order,developerOnly=['plugins']) {
  let enabled=false,version=0
  const listeners=new Set()
  const hiddenBy=new Map()
  const changed=()=>{
    version+=1
    for(const listener of [...listeners])listener()
  }
  const update=next=>{
    if(next===enabled)return
    enabled=next
    changed()
  }
  return Object.assign(id=>order(id),{
    hidden:id=>(hiddenBy.get(id)??0)>0||(developerOnly.includes(id)&&!enabled),
    hide(id) {
      hiddenBy.set(id,(hiddenBy.get(id)??0)+1)
      if(hiddenBy.get(id)===1)changed()
      let done=false
      return()=>{
        if(done)return
        done=true
        const left=hiddenBy.get(id)-1
        if(left>0){hiddenBy.set(id,left);return}
        hiddenBy.delete(id)
        changed()
      }
    },
    version:()=>version,
    subscribe(listener){listeners.add(listener);return()=>listeners.delete(listener)},
    /** 接上官方的开发者工具开关；返回断开的函数。 */
    connect(developerTools) {
      update(developerTools.getSnapshot())
      const off=developerTools.subscribe(()=>update(developerTools.getSnapshot()))
      return()=>{off();update(false)}
    },
  })
}
