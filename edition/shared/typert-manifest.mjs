// 自研插件的 Typert 胶水（审计 1215 R4）：此前每个插件各写一份 typert.host.js 和 typert.remote-client.js，只差包名。
// 插件的这两个文件仍在原位置（package.json 的 ./typert、./remote 指向它们），内容改为用这里的函数按包名生成。
// dsh-typert-loader 挂载插件时读 ./typert 的 TYPERT，并核对 package 与插件包名相同、face 为 host、schemas 与 model 各项是数组。

/**
 * Host 面的 Typert 清单（./typert 的 TYPERT）：只有调用，没有 schema、服务、事件和对象。
 * @param {string} packageName 插件的 npm 包名，须与 package.json 的 name 相同
 * @param {readonly object[]} invocations typert-schemas.js 里的调用描述
 */
export function hostTypert(packageName, invocations) {
  return { package: packageName, face: 'host', schemas: [], invocations, model: { services: [], events: [], objects: [] } }
}

/**
 * Client 面挂载进 ctx.remote 的描述（$mount 的参数，./remote 的默认导出）。
 * @param {string} packageName
 * @param {readonly object[]} descriptors 与 host 面相同的调用描述
 */
export function remoteTypert(packageName, descriptors) {
  return { package: packageName, descriptors }
}
