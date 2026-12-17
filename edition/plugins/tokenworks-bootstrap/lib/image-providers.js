// 把 bootstrap 下发的生图模型（imageModels）注册到核心 media-openai 的运行时生图服务 mediaImageProviders。
// 生成、工具审批、保存到工作区和报错都由核心完成；这里只按每次拉到的配置注册或撤下。
// Key 不进注册信息，每次请求时从当前配置取。生图模型不进对话模型列表。

const GENERATIONS = '/images/generations'

/** @param {ReturnType<import('./bootstrap-config.js').readBootstrapConfig> | null} config */
export function imageProviderSpecs(config) {
  if (!config) return []
  const used = new Set()
  return config.imageModels.map((model, index) => {
    const slug = model.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
    let id = `tokenworks-image-${slug}`
    if (!slug || used.has(id)) id = `tokenworks-image-${index + 1}`
    used.add(id)
    return {
      id, title: model.label, model: model.name,
      baseURL: config.gateway.baseURL + model.endpoint.slice(0, -GENERATIONS.length),
      // 没有 sizes 时不传 size，由网关用默认尺寸；n 固定 1。
      nativeSizes: model.sizes, responseFormat: 'b64_json', count: 1,
      // 服务端声明能改图时一并注册编辑：模型调用 image_edit，请求发到同一基地址的 /images/edits。
      ...(model.editEndpoint ? { edit: true, editMaxImages: model.editMaxImages } : {}),
    }
  })
}

/**
 * @param {{ register(spec: object): () => void }} service 核心的 mediaImageProviders
 * @param {{ resolveApiKey: () => Promise<string | undefined>, log?: { info?(msg: string): void, warn?(msg: string): void } }} deps
 */
export function createImageProviderSync(service, { resolveApiKey, log = {} }) {
  let disposers = []
  let signature = '[]'
  const available = async () => Boolean(await resolveApiKey().catch(() => undefined))
  const clear = () => { for (const dispose of disposers) dispose(); disposers = [] }
  return {
    update(config) {
      const specs = imageProviderSpecs(config)
      const next = JSON.stringify(specs)
      if (next === signature) return
      clear()
      signature = next
      for (const spec of specs) {
        try { disposers.push(service.register({ ...spec, resolveApiKey, available })) }
        catch (error) { log.warn?.(`tokenworks-bootstrap: 生图模型 ${spec.model} 未启用：${error?.message ?? error}`) }
      }
      log.info?.(`tokenworks-bootstrap: 生图模型 ${disposers.length} 个`)
    },
    dispose() { clear(); signature = '[]' },
  }
}
