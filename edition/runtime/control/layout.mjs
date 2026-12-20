// 控制面的目录布局（Phase 9 / D）：控制面自己的文件，以及每个用户实例的目录。
//
// 不变量：
// 1. resolveControl 是纯函数——只算路径，不建目录、不读文件、不写文件；
// 2. 控制面总是显式给子进程/容器这五个环境变量（TOKENWORKS_INSTANCE、TOKENWORKS_PREFIX、XDG_DATA_HOME、
//    XDG_STATE_HOME、XDG_CONFIG_HOME），所以不依赖 CLI 那边按实例切分目录的规则（paths.mjs）；
// 3. 实例 id 会直接拼进路径，所以进 instance()/instanceEnv() 之前必须过 validateInstanceId，
//    否则 `../` 就能越出实例目录读到别人的数据。
import { createHash } from 'node:crypto'
import path from 'node:path'
import { failure } from '../cli/lib/errors.mjs'

/** 控制面落盘文件的格式版本（注册表、任务表都用它）。 */
export const CONTROL_SCHEMA_VERSION = 1

/** 控制面根目录的默认值；测试与开发用 TOKENWORKS_CONTROL_ROOT 改。 */
const DEFAULT_ROOT = '/var/lib/tokenworks-control'

const INSTANCE_ID = /^[a-z0-9][a-z0-9-]{0,31}$/

/**
 * 校验实例 id。只允许小写字母、数字与连字符，最长 32 个字符。
 * @param {unknown} id
 * @returns {string} 原样返回合法的 id
 */
export function validateInstanceId(id) {
  if (typeof id !== 'string' || !INSTANCE_ID.test(id)) {
    throw failure('invalid-instance', `实例 id 不合法：${JSON.stringify(id ?? null)}（只允许小写字母、数字与连字符，1–32 个字符）`, {
      details: { id: typeof id === 'string' ? id : null },
    })
  }
  return id
}

/**
 * 主体（OIDC sub）→ 实例 id。同一主体永远得到同一个 id，且 id 里不含主体的任何内容。
 * @param {string} subject
 * @returns {string}
 */
export function instanceIdFor(subject) {
  if (typeof subject !== 'string' || subject.length === 0) {
    throw failure('invalid-instance', '主体（subject）必须是非空字符串')
  }
  return `u-${createHash('sha256').update(subject).digest('hex').slice(0, 12)}`
}

/** 实例目录下的三个数据根（备份、恢复、podman 挂载都以它们为准）。 */
function instanceLayout(control, id) {
  const dir = path.join(control.instancesDir, id)
  const prefix = path.join(dir, 'prefix')
  const dataHome = path.join(dir, 'data')
  const stateHome = path.join(dir, 'state')
  const configHome = path.join(dir, 'config')
  return { id, dir, prefix, dataHome, stateHome, configHome }
}

/**
 * 解析控制面布局。纯函数：什么都不创建。
 * @param {NodeJS.ProcessEnv} [env]
 */
export function resolveControl(env = process.env) {
  const configured = env.TOKENWORKS_CONTROL_ROOT
  const root = path.resolve(typeof configured === 'string' && configured.length > 0 ? configured : DEFAULT_ROOT)
  const sharedDir = path.join(root, 'shared')
  const control = {
    root,
    configFile: path.join(root, 'control.json'),
    registryFile: path.join(root, 'instances.json'),
    jobsFile: path.join(root, 'jobs.json'),
    auditFile: path.join(root, 'audit.jsonl'),
    socketPath: path.join(root, 'control.sock'),
    adminTokenFile: path.join(root, 'admin.token'),
    sharedDir,
    versionsDir: path.join(sharedDir, 'versions'),
    instancesDir: path.join(root, 'instances'),
    backupsDir: path.join(root, 'backups'),
    /**
     * @param {string} id
     * @returns {{id: string, dir: string, prefix: string, dataHome: string, stateHome: string, configHome: string, env: Record<string, string>}}
     */
    instance(id) {
      const layout = instanceLayout(control, validateInstanceId(id))
      return { ...layout, env: envOf(layout) }
    },
  }
  return control
}

function envOf(layout) {
  return {
    TOKENWORKS_INSTANCE: layout.id,
    TOKENWORKS_PREFIX: layout.prefix,
    XDG_DATA_HOME: layout.dataHome,
    XDG_STATE_HOME: layout.stateHome,
    XDG_CONFIG_HOME: layout.configHome,
  }
}

/**
 * 一个实例进程/容器要用的五个环境变量。
 * @param {ReturnType<typeof resolveControl>} control
 * @param {string} id
 * @returns {Record<string, string>}
 */
export function instanceEnv(control, id) {
  return envOf(instanceLayout(control, validateInstanceId(id)))
}
