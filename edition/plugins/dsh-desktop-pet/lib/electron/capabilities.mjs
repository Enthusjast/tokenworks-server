// Connector 能力处理器：每个能力一个异步函数，参数先过协议校验再碰 Electron 依赖。
//
// 只为注入了依赖的能力生成处理器——没注入的能力在 hello 里就不会被提供，Runtime 也就不会发过来。
// 参数由 validateCapabilityParams 归一化（不认识的键丢掉），所以下游拿到的形状是固定的；
// 结果再由客户端用 validateCapabilityResult 校验，这里只负责把依赖的返回值摆成协议要的形状。
//
// 依赖的返回形状按 shell.mjs 实际注入的来：
//   - 选择框（configuration-picker）返回 {path}，也接受只给路径的依赖；
//   - 原生确认框（native-confirm）返回 {confirmed}，通用确认框返回布尔值；
//   - 系统凭据存储（secure-storage）的 encrypt/decrypt 收 {data: Buffer}，而线上传的是 base64 字符串。
import {validateCapabilityParams} from '../connector-protocol.mjs'

/**
 * @param {object} dependencies 每个能力一个依赖，缺哪个就不提供哪个能力：
 *   openExternal(url) → void；pickDirectory(title) → path | {path} | null；
 *   confirm(request) → boolean | {confirmed}；notify({title, body, silent}) → void；
 *   clipboard.readText() / clipboard.writeText(text)；browser(url) → boolean；
 *   microphone.status() → string；secureStorage.status() / .encrypt({data: Buffer}) / .decrypt({data: Buffer})。
 * @param {(event: {capability: string, code: string}) => void} [log] 能力失败时记一笔，只有能力名和错误码，不含参数与结果。
 */
export function createCapabilityHandlers({openExternal, pickDirectory, confirm, notify, clipboard, browser, microphone, secureStorage, log = () => {}}) {
  const handlers = {}
  // 依赖抛出的错误原样上抛（客户端只取 code 与 message）；这里只记「哪个能力、什么码」。
  const run = async (capability, operation) => {
    try { return await operation() }
    catch (error) {
      log({capability, code: typeof error?.code === 'string' ? error.code : error?.name ?? 'error'})
      throw error
    }
  }
  const check = (capability, params) => validateCapabilityParams(capability, params)

  if (openExternal) handlers.openExternal = params => run('openExternal', async () => {
    const {url} = check('openExternal', params)
    await openExternal(url)
    return {}
  })

  if (pickDirectory) handlers.pickDirectory = params => run('pickDirectory', async () => {
    const {title} = check('pickDirectory', params)
    const picked = await pickDirectory(title)
    const path = picked !== null && typeof picked === 'object' ? picked.path : picked
    return {path: path ?? null}
  })

  if (confirm) handlers.confirm = params => run('confirm', async () => {
    const request = check('confirm', params)
    const answer = await confirm(request)
    const confirmed = answer !== null && typeof answer === 'object' ? answer.confirmed : answer
    return {confirmed: confirmed === true}
  })

  if (notify) handlers.notifications = params => run('notifications', async () => {
    const {title, body, silent} = check('notifications', params)
    await notify({title, body, silent})
    return {}
  })

  if (clipboard) handlers.clipboard = params => run('clipboard', async () => {
    const {op, text} = check('clipboard', params)
    if (op === 'readText') return {text: await clipboard.readText()}
    await clipboard.writeText(text)
    return {}
  })

  if (browser) handlers.browser = params => run('browser', async () => {
    const {url} = check('browser', params)
    return {opened: (await browser(url)) === true}
  })

  if (microphone) handlers.microphone = params => run('microphone', async () => {
    check('microphone', params)
    return {status: await microphone.status()}
  })

  if (secureStorage) handlers.secureStorage = params => run('secureStorage', async () => {
    const {op, data} = check('secureStorage', params)
    if (op === 'status') return secureStorage.status()
    const bytes = {data: Buffer.from(data, 'base64')}
    return op === 'encrypt' ? secureStorage.encrypt(bytes) : secureStorage.decrypt(bytes)
  })

  return handlers
}
