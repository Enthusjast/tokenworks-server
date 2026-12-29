// 占位：Qoder SDK 只在自建 MCP 服务时用到它。本插件只用 SDK 查额度，所以不随包带真正的依赖（近百个包）。
export class McpServer {
  constructor() { throw new Error('In-process MCP servers are not available in TokenWorks.') }
}
