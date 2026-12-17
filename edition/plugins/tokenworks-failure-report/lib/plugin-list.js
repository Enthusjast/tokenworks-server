// 失败报告附带的用户自装插件清单：排查「这一轮为什么失败」时常常要先知道装了什么（12-14 一例就是别的程序接进来的插件）。
// 只取插件配置目录 package.json 里登记的依赖，去掉安装包自带的；每项只有包名、来源类型，npm 来源再带版本范围。
// git 地址和本地路径不带：地址里可能有个人仓库名，路径里有用户名。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const MAX_PLUGINS = 50
const NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/
const RANGE = /^[0-9A-Za-z.^~<>=*|+ -]{1,64}$/

function dependencies(path) {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'))?.dependencies
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch { return {} }
}

/** 依赖写法 → 来源类型；npm 来源同时给出版本范围。 */
export function pluginSource(spec) {
  if (typeof spec !== 'string') return { source: 'other' }
  if (spec.startsWith('link:')) return { source: 'link' }
  if (spec.startsWith('file:')) return { source: 'file' }
  if (/^(?:git\+|git:|github:|gitlab:|bitbucket:)/.test(spec) || /^https?:\/\/codeload\.github\.com\//.test(spec)
    || /^https?:\/\/[^\s]*\.git(?:#.*)?$/.test(spec) || /\/-\/archive\//.test(spec)) return { source: 'git' }
  if (/^https?:\/\//.test(spec)) return { source: 'url' }
  if (RANGE.test(spec) && !spec.includes(':')) return { source: 'npm', version: spec }
  return { source: 'other' }
}

/**
 * @param {string|undefined} profileDir 插件配置目录。
 * @param {string|undefined} installAnchor 安装包的 package.json；它的依赖是自带插件，不算用户自装。
 * @returns {{name:string, source:string, version?:string}[]} 按包名排序，最多 MAX_PLUGINS 项；读不到时为空。
 */
export function userPluginList(profileDir, installAnchor) {
  if (typeof profileDir !== 'string' || !profileDir) return []
  const shipped = typeof installAnchor === 'string' && installAnchor ? dependencies(installAnchor) : {}
  return Object.entries(dependencies(join(profileDir, 'package.json')))
    .filter(([name]) => NAME.test(name) && name.length <= 214 && !Object.hasOwn(shipped, name))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, MAX_PLUGINS)
    .map(([name, spec]) => ({ name, ...pluginSource(spec) }))
}
