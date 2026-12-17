import {z} from 'zod'

const pkg = '@eduwork/workbench-native'
const count = z.number().int().nonnegative()
const status = z.object({
  id:z.string(), auto:z.boolean(), state:z.enum(['idle','scanning','ready','running','complete','error']),
  message:z.string(), total:count, completed:count, imported:count, skipped:count,
  conflicts:count, files:count, warnings:z.array(z.string()), report:z.string(), backup:z.string(),
  source:z.string(), sourceVersion:z.string(), targetFormat:count, formats:z.array(count),
  scanned:count, found:count, excluded:count, olderCopies:count, failed:count,
  issues:z.array(z.object({path:z.string(), category:z.string(), reason:z.string()}).strict()),
}).strict()
const plugins = z.object({
  state:z.enum(['idle','running','done']), acknowledged:z.boolean(),
  results:z.array(z.object({name:z.string().max(214), outcome:z.enum(['installed','restart','incompatible','failed','missing-source','needs-approval','manual'])}).strict()).max(500),
  // 与内置插件同名、启动时被停用的用户安装包（还没告诉过用户的），见 released-packages.js。
  released:z.array(z.string().max(214)).max(100),
  // 出程序错误后被跳过并停用的用户自装插件（还没告诉过用户的），见 plugin-containment.js。
  contained:z.array(z.string().max(214)).max(100),
  // 底座换版本线后、加载前暂停的没声明兼容范围的用户自装插件（还没告诉过用户的），见 released-packages.js。
  paused:z.array(z.string().max(214)).max(100),
  // 归档补修归档了几个对话（还没告诉过用户时），见 legacy-archive.js。
  archived:count,
  // 归档补修还没走完：界面继续问。
  waiting:z.boolean(),
}).strict()
// 用户关掉提示条时看到的内容，见 index.js acknowledgePluginMigration。
const shown = z.object({results:z.boolean(), archived:count, released:z.array(z.string().max(214)).max(100),
  contained:z.array(z.string().max(214)).max(100).optional(), paused:z.array(z.string().max(214)).max(100).optional()}).strict()
const codec = (name, schema) => ({mode:'strict', typeSymbol:`${pkg}#${name}`, schema, create() { return this.schema }})
const parameter = (name, schema) => ({name, wire:name, source:'json', codec:codec(name, schema)})
const result = codec('ImportStatus', status)
const descriptor = (method, parameters, returnType = result) => ({
  id:`${pkg}#workbench/${method}`, service:'workbench', namespace:'workbench', method,
  invocation:{kind:'direct'}, parameters, result:returnType,
  sourceLocation:{file:'edition/plugins/workbench-native/lib/index.js',line:1,column:1},
})
export const descriptors = [
  descriptor('autoImport', []),
  descriptor('chooseImport', [], codec('ImportChoice', z.object({picker:z.enum(['unavailable','canceled','inspected']), status}).strict())),
  descriptor('inspectImport', [parameter('source', z.string().min(1).max(4096))]),
  descriptor('importData', [parameter('jobId', z.string().uuid())]),
  descriptor('cancelImport', []), descriptor('importStatus', []),
  descriptor('pluginMigration', [], codec('PluginMigration', plugins)), descriptor('acknowledgePluginMigration', [parameter('shown', shown)], codec('PluginMigration', plugins)),
  descriptor('exportDiagnostics', [], codec('DiagnosticArchive',z.object({
    filename:z.string().regex(/^TokenWorks-diagnostics-[\w-]+\.zip$/u),archive:z.string().max(5*1024*1024),report:z.string().max(64*1024),
  }).strict())),
]
export const packageName = pkg
