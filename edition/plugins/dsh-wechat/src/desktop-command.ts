import { sessionIdFromAssembleContext } from "./surface-prompt.js";

type Result = { kind: "success" | "error"; text: string };
export interface WechatInvocation {
  agent: { id?: string; session?: { id?: string; header?: { id?: string; cwd?: string } } };
  rawInput: string;
  signal: AbortSignal;
}
export interface WechatCommands {
  register(definition: {
    name: string;
    description: string;
    recordInput: boolean;
    handler(invocation: WechatInvocation): Promise<Result>;
  }): unknown;
}

/** Host-owned command: the invocation agent is authoritative, never GUI focus or list order. */
export function registerWechatCommand(commands: WechatCommands, bridge: {
  bindCurrentSession(target: { sessionId: string; cwd: string }, signal?: AbortSignal): Promise<Result>;
}): void {
  commands.register({
    name: "wechat",
    description: "将微信活跃会话切换到当前会话，并显示微信操作手册",
    recordInput: false,
    async handler(invocation) {
      if (invocation.rawInput.trim()) return { kind: "error", text: "直接输入 /wechat 即可绑定当前会话，无需参数。" };
      const sessionId = sessionIdFromAssembleContext({ agent: invocation.agent });
      const cwd = invocation.agent.session?.header?.cwd;
      if (!sessionId || !cwd) return { kind: "error", text: "无法识别当前会话及工作目录，未改变微信绑定。" };
      return bridge.bindCurrentSession({ sessionId, cwd }, invocation.signal);
    },
  });
}
