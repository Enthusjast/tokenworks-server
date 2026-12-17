/**
 * TokenWorks: sessions the bridge creates or resumes follow the deployment default model, as GUI sessions do.
 * Without agentOptions a session that records no model selection failed its first turn with
 * `agent "…" has no provider/model` (seen from the WeChat channel, 2026-11-15).
 */
import { describe, expect, it, vi } from "vitest";
import { AgentStore } from "../src/dsh/sessions.js";
import type { UserState } from "../src/state.js";

const agent = (id: string) => ({ id, status: "idle", followup: () => {}, steer: () => {}, cancel: () => {}, whenIdle: async () => {}, options: {} });

describe("AgentStore default model", () => {
  it("passes the current default to create and resume, read when used", async () => {
    let selection = { provider: "ustc-llm", model: "deepseek-flash", reasoningEffort: "high" };
    const seen: Array<{ provider?: string; model?: string; reasoningEffort?: string }> = [];
    const create = vi.fn(async (opts: { sessionId: string; agentOptions?: { provider?: string; model?: string } }) => {
      seen.push(opts.agentOptions!);
      return { agent: agent(opts.sessionId) };
    });
    const resume = vi.fn(async (opts: { resumeSessionId: string; agentOptions?: { provider?: string; model?: string } }) => {
      seen.push(opts.agentOptions!);
      return { agent: agent(opts.resumeSessionId) };
    });
    const store = new AgentStore({
      get: (name: string) => name === "agents" ? { create, resume, get: () => undefined, list: () => [] }
        : name === "agentDefaultModel" ? { currentSelection: () => selection } : undefined,
      on: () => () => {},
    } as never);
    const user = { userId: "u", sessionId: "", cwd: "/tmp" } as unknown as UserState;
    await store.ensure(user);
    expect(create).toHaveBeenCalledOnce();
    // The effort travels with the model: the agent/request hook proposes the default effort, and the loop
    // rejects one that differs from the step selection (WeChat sessions on 0.2.204, 2026-11-17).
    expect({ provider: seen[0]!.provider, model: seen[0]!.model, reasoningEffort: seen[0]!.reasoningEffort })
      .toEqual({ provider: "ustc-llm", model: "deepseek-flash", reasoningEffort: "high" });
    // The options follow a later default change, like the GUI's.
    selection = { provider: "ustc-llm", model: "glm-5.3-flash", reasoningEffort: "xhigh" };
    expect(seen[0]!.model).toBe("glm-5.3-flash");
    expect(seen[0]!.reasoningEffort).toBe("xhigh");
    await store.ensure({ userId: "v", sessionId: "session-x", cwd: "/tmp" } as unknown as UserState);
    expect(resume).toHaveBeenCalledOnce();
    expect(seen[1]!.provider).toBe("ustc-llm");
    expect(seen[1]!.reasoningEffort).toBe("xhigh");
  });

  it("leaves the selection empty when the host has no default model service", async () => {
    let options: { provider?: string; model?: string; reasoningEffort?: string } | undefined;
    const create = vi.fn(async (opts: { sessionId: string; agentOptions?: { provider?: string; model?: string } }) => {
      options = opts.agentOptions;
      return { agent: agent(opts.sessionId) };
    });
    const store = new AgentStore({
      get: (name: string) => name === "agents" ? { create, resume: vi.fn(), get: () => undefined, list: () => [] } : undefined,
      on: () => () => {},
    } as never);
    await store.ensure({ userId: "u", sessionId: "", cwd: "/tmp" } as unknown as UserState);
    expect(options?.provider).toBeUndefined();
    expect(options?.model).toBeUndefined();
    expect(options?.reasoningEffort).toBeUndefined();
  });
});
