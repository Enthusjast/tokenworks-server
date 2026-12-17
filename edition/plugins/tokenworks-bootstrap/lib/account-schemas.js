// tokenworksAccount 远程方法的参数和结果格式（宿主端 account-remote.js 实现）。
//
// 写成以 zod 为参数的工厂，本文件不 import 任何包：
//   - 宿主端由 typert-schemas.js 传入 zod，交给 typert 加载器（package.json 的 ./typert、./remote）；
//   - 界面 src/client.ts import typert.remote-client.js 后 $mount，打包时连同 zod 打进 lib/client.js。
// 格式只有这一份；改这里后运行 node tools/build/build-client-bundles.mjs 重建界面产物（--check 会拦住忘了重建的情况）。
export const pkg = '@ustc/tokenworks-bootstrap'
export const service = 'tokenworksAccount'
export const methods = ['reportingStatus', 'setReporting', 'personalStatus', 'setPersonal', 'accountSwitchStatus', 'dismissAccountSwitch']

export function accountDescriptors(z) {
  const codec = (name, schema) => ({ mode: 'strict', create() { return this.schema }, typeSymbol: `${pkg}#${name}`, schema })
  const parameter = (name, schema) => ({ name, wire: name, source: 'json', codec: codec(name, schema) })
  const reporting = codec('ErrorReporting', z.object({ available: z.boolean(), enabled: z.boolean() }).strict())
  const accountSwitch = codec('AccountSwitch', z.object({ switched: z.boolean() }).strict())
  // model：个人模型时当前的默认模型（不是个人服务商的模型时为 null），学校模式下不带。
  const personal = codec('PersonalModels', z.object({ available: z.boolean(), active: z.boolean(), model: z.string().max(512).nullable().optional() }).strict())
  return [
    ['reportingStatus', [], reporting],
    ['setReporting', [parameter('enabled', z.boolean())], reporting],
    ['personalStatus', [], personal],
    ['setPersonal', [parameter('active', z.boolean())], personal],
    ['accountSwitchStatus', [], accountSwitch],
    ['dismissAccountSwitch', [], accountSwitch],
  ].map(([method, parameters, result]) => ({ id: `${pkg}#${service}/${method}`, service, namespace: service, method, parameters, result,
    invocation: { kind: 'direct' }, sourceLocation: { file: 'lib/account-remote.js', line: 1, column: 1 } }))
}
