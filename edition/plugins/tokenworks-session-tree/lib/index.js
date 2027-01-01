// 宿主端没有自己的行为：本插件替换官方 ui-workspace 的浏览器端条目
// （见 edition/distribution.json 的 patches 与 plugins），界面部分由
// exports["./client"] 提供。
export const name = 'tokenworks-session-tree'

export function apply() {}
