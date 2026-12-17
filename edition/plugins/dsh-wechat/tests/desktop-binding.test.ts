import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WeChatDSHBridge } from "../src/bridge/bridge.js";
import { defaultConfig } from "../src/config.js";
import { StateStore } from "../src/state.js";
import { registerWechatCommand, type WechatInvocation } from "../src/desktop-command.js";

vi.mock("../src/weixin/send.js", () => ({
  sendTextMessage: vi.fn().mockResolvedValue(undefined),
  sendMediaMessage: vi.fn().mockResolvedValue(undefined),
  splitText: (text: string) => [text],
}));
const directories: string[] = [];
afterEach(() => directories.splice(0).forEach(dir => fs.rmSync(dir, { recursive: true, force: true })));

function setup({ loggedIn = true, peer = true, previous = "session-old" } = {}) {
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "eduwork-wechat-test-"));
  directories.push(storageDir);
  const received = vi.fn();
  const agent = { id: "session-target", status: "idle", followup: received, whenIdle: async () => {}, options: {} };
  const bridge = new WeChatDSHBridge({ get: (name: string) => name === "agents"
    ? { get: (id: string) => id === agent.id ? agent : undefined } : undefined, on: () => () => {} } as never,
    { ...defaultConfig(), storageDir });
  const internal = bridge as unknown as {
    state: StateStore; token: unknown; peerUserId: string | null;
    sendReply: ReturnType<typeof vi.fn>; ops: { readSessionTitle: () => Promise<string | undefined> };
  };
  if (loggedIn) internal.token = { token: "synthetic", baseUrl: "https://example.invalid", accountId: "test-bot", userId: "test-peer" };
  if (peer) {
    internal.state.ensureUser("test-peer", "/synthetic/old");
    internal.state.update("test-peer", { sessionId: previous });
    internal.peerUserId = "test-peer";
  }
  internal.sendReply = vi.fn().mockResolvedValue(undefined);
  vi.spyOn(internal.ops, "readSessionTitle").mockResolvedValue("当前任务");
  let handler!: (invocation: WechatInvocation) => Promise<{ kind: string; text: string }>;
  registerWechatCommand({ register: definition => { handler = definition.handler; } }, bridge);
  const controller = new AbortController();
  const invocation = { agent: { id: "wrong-agent-id", session: { header: { id: "session-target", cwd: "/synthetic/目标" } } }, rawInput: "", signal: controller.signal };
  return { bridge, internal, handler, invocation, controller, storageDir, received };
}

describe("desktop /wechat command", () => {
  it("uses the invoking durable session ID, warns about switching, and persists the binding", async () => {
    const s = setup();
    const result = await s.handler(s.invocation);
    expect(result.kind).toBe("success");
    expect(result.text).toContain("（old－当前任务） 已切换到当前会话");
    expect(result.text).toContain("原会话任务不会自动停止");
    expect(result.text).toContain("/s list → /s switch 2");
    expect(result.text).toContain("当前会话：（目标－当前任务）");
    expect(s.internal.state.getUser("test-peer")).toMatchObject({ sessionId: "session-target", cwd: "/synthetic/目标", cwdExplicit: true });
    expect(new StateStore(s.storageDir).getUser("test-peer")?.sessionId).toBe("session-target");
    expect(s.internal.sendReply).toHaveBeenCalledWith("test-peer", result.text);
  });
  it("shows Windows workspace names and uses a friendly name for an empty session", async () => {
    const s = setup();
    s.internal.state.update("test-peer", { cwd: "F:\\git\\old-workspace\\" });
    vi.mocked(s.internal.ops.readSessionTitle).mockResolvedValue(undefined);
    const invocation = { ...s.invocation, agent: { session: { header: {
      id: "session-target", cwd: "F:\\git\\dsh-desktop",
    } } } };
    const result = await s.handler(invocation);
    expect(result.text).toContain("（old-workspace－未命名会话）");
    expect(result.text).toContain("当前会话：（dsh-desktop－未命名会话）");
    expect(result.text).not.toContain("session-old");
    expect(result.text).not.toContain("session-target");
  });
  it("does not overwrite a binding changed during title lookup", async () => {
    const s = setup();
    vi.mocked(s.internal.ops.readSessionTitle).mockImplementation(async () => {
      s.internal.state.update("test-peer", { sessionId: "session-another" });
      return "任务";
    });
    expect((await s.handler(s.invocation)).kind).toBe("error");
    expect(s.internal.state.getUser("test-peer")?.sessionId).toBe("session-another");
  });
  it("routes the next ordinary WeChat message only into the selected session", async () => {
    const s = setup();
    await s.handler(s.invocation);
    await s.bridge.handleMessage({ message_type: 1, from_user_id: "test-peer", context_token: "synthetic-context", item_list: [{ type: 1, text_item: { text: "继续这个任务" } }] });
    expect(s.received).toHaveBeenCalledOnce();
    expect(s.received.mock.calls[0]?.[0].content).toEqual([{ type: "text", text: "继续这个任务" }]);
  });
  it("is idempotent when already bound", async () => {
    const s = setup({ previous: "session-target" });
    expect((await s.handler(s.invocation)).text).toContain("已经绑定当前会话");
  });
  it("requires login without changing the existing binding", async () => {
    const s = setup({ loggedIn: false });
    expect((await s.handler(s.invocation)).text).toContain("扫码连接");
    expect(s.internal.state.getUser("test-peer")?.sessionId).toBe("session-old");
  });
  it("does not invent a recipient from the bot login account", async () => {
    const s = setup({ peer: false });
    expect((await s.handler(s.invocation)).text).toContain("微信给机器人发送一条消息");
    expect(s.internal.state.all()).toHaveLength(0);
  });
  it("rejects missing workspace and unexpected arguments", async () => {
    const s = setup();
    expect((await s.handler({ ...s.invocation, agent: { id: "session-other" } })).kind).toBe("error");
    expect((await s.handler({ ...s.invocation, rawInput: " session-other" })).kind).toBe("error");
    expect(s.internal.state.getUser("test-peer")?.sessionId).toBe("session-old");
  });
  it("honors cancellation after asynchronous title lookup", async () => {
    const s = setup();
    vi.mocked(s.internal.ops.readSessionTitle).mockImplementation(async () => { s.controller.abort(); return "任务"; });
    expect((await s.handler(s.invocation)).kind).toBe("error");
    expect(s.internal.state.getUser("test-peer")?.sessionId).toBe("session-old");
  });
  it("retains the committed binding when notification delivery fails", async () => {
    const s = setup();
    s.internal.sendReply.mockRejectedValue(new Error("synthetic failure"));
    const result = await s.handler(s.invocation);
    expect(result.kind).toBe("success");
    expect(result.text).toContain("微信通知暂未送达");
    expect(s.internal.state.getUser("test-peer")?.sessionId).toBe("session-target");
  });
});
