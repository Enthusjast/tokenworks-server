import { randomUUID } from 'node:crypto'
import { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'
import { normalizeMediaConfig, normalizeRuntimeImageProvider } from './config.js'
import { generateImageForAgent, editImageForAgent, synthesizeSpeechForAgent } from './actions.js'

export const name = 'eduwork-media-openai'
export const inject = ['artifactServices', 'tools', 'agents', 'credentials', 'fs']

function executionFor(ctx, { execution, sessionId, signal }) {
  const agent = execution?.agent || ctx.agents.get(sessionId)
  if (!agent) throw new Error('媒体生成需要有效的对话会话')
  return { ...execution, agent, signal }
}
// Shared pipeline (DSH 0.3): the source argument is required and resolves by
// the call's model step (toolStep), and a nested call's parent is
// {token, host} (upgrade guides tool-call-parent, exec-host-rename). Build
// both from the enclosing execution so the subcall runs under the same Agent,
// admission and parent. The 0.2.2-rc.5 tools.executable() path is gone: the
// plugin requires DSH >=0.3.0-rc.2, where ctx.tools has no executable().
export function subcallSource(ctx) {
  return { get: (name, scope, toolStep) => {
    const entry = ctx.tools.get(name, scope)
    return entry !== undefined && (toolStep?.declares?.(entry) ?? true) ? entry : undefined
  } }
}
export function subcallInput(ctx, execution) {
  return { parent: { token: execution.token, host: execution.host }, ...(execution.toolStep ? { toolStep: execution.toolStep } : {}) }
}
async function dispatchShared(ctx, name, args, request) {
  const execution = executionFor(ctx, request)
  const pipeline = new ToolExecutionPipeline(ctx, subcallSource(ctx))
  const prepared = await pipeline.prepare({ callId: randomUUID(), rootCallId: execution.rootCallId || execution.callId,
    ...subcallInput(ctx, execution), agent: execution.agent, signal: request.signal ?? execution.signal, name,
    arguments: Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined)) })
  const outcome = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared
  const result = await pipeline.complete(prepared.exec, outcome)
  if (result.isError) throw new Error(result.error?.message || '媒体生成未获批准或生成失败')
  for (const context of result.additionalContexts || []) request.execution?.deferContext?.(context)
  if (result.concludesTurn) request.execution?.concludeTurn?.()
  return JSON.parse(result.value.reportJSON)
}

function registerImages(ctx, config, available) {
  return ctx.artifactServices.registerImageProvider({ id: config.id, title: config.title, local: false, available,
    capabilities: { nativeSizes: config.images.nativeSizes, fitModes: ['crop', 'pad'], customSize: true,
      ...(config.images.edit?{editMaxImages:config.images.editMaxImages}: {}) },
    async generate(request) {
      const { prompt, fit } = request, size = request.size || config.images.defaultSize
      if (request.execution?.name !== 'image_generate') return dispatchShared(ctx, 'image_generate', { prompt, size, fit, provider: config.id }, request)
      return generateImageForAgent(ctx, config, { prompt, size, fit }, executionFor(ctx, request))
    },
    ...(config.images.edit?{async edit(request) {
      const {prompt,images,mask,fit}=request,size=request.size||config.images.defaultSize
      if(request.execution?.name!=='image_edit')return dispatchShared(ctx,'image_edit',{prompt,images,mask,size,fit,provider:config.id},request)
      return editImageForAgent(ctx,config,{prompt,images,mask,size,fit},executionFor(ctx,request))
    }}:{}),
  })
}

export function apply(ctx, raw = { providers: [] }) {
  for (const config of normalizeMediaConfig(raw).providers) {
    const available = async () => {
      try {
        if (config.oidcProfileId) return await ctx.get?.('oidcAccounts')?.modelAuthorization?.(config.oidcProfileId, config.baseURL) === true
        return (await ctx.credentials.describe(config.credentialRef)).configured === true
      } catch { return false }
    }
    if (config.speech) {
      const dispose = ctx.artifactServices.registerSpeechProvider({ id: config.id, title: config.title, local: false,
        available, voices: async () => {
          if (!await available()) throw new Error('请先登录对应企业或配置服务凭据')
          return [...config.speech.voices].sort((a, b) => Number(b.id === config.speech.defaultVoice) - Number(a.id === config.speech.defaultVoice))
        },
        async synthesize(request) {
          const { text, speed } = request, voice = request.voice || config.speech.defaultVoice
          if (request.execution?.name !== 'speech_synthesize') return dispatchShared(ctx, 'speech_synthesize', { text, voice, speed, provider: config.id }, request)
          // The shared timeline and audio preview contract uses WAV in both UI paths.
          return synthesizeSpeechForAgent(ctx, config, { input: text, voice, speed, format: 'wav' }, executionFor(ctx, request))
        },
      })
      ctx.effect(() => dispose, `media-openai: speech ${config.id}`)
    }
    if (config.images) {
      const dispose = registerImages(ctx, config, available)
      ctx.effect(() => dispose, `media-openai: image ${config.id}`)
    }
  }
  // Host plugins whose image services come and go at runtime (such as a
  // sign-in configuration) register them here and dispose them when withdrawn.
  // Generation, permission, saving and errors are the same as configured ones.
  const runtime = new Set()
  ctx.provide('mediaImageProviders', {
    register(spec) {
      const config = normalizeRuntimeImageProvider(spec)
      const available = async () => {
        try { return config.available ? await config.available() === true : true } catch { return false }
      }
      const dispose = registerImages(ctx, config, available)
      const entry = () => { if (runtime.delete(entry)) dispose() }
      runtime.add(entry)
      return entry
    },
  })
  ctx.effect(() => () => { for (const entry of [...runtime]) entry() }, 'media-openai: runtime image providers')
  const changed = () => ctx.emit('artifact-services/images-changed')
  ctx.on('credentials/reference-updated', changed)
  ctx.on('credentials/updated', changed)
}
