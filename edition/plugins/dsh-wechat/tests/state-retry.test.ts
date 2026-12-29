import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { StateStore } from "../src/state.js";

const { rename } = vi.hoisted(() => ({ rename: vi.fn<typeof fs.renameSync>() }));

// 在所有平台上走真实的 Windows 重试分支，只替换改名调用。
vi.mock(import("../src/atomic-write.mjs"), async (importOriginal) => {
  const shared = await importOriginal();
  return {
    ...shared,
    renameReplacingSync: (from: string, to: string) => shared.renameReplacingSync(from, to, {
      platform: "win32", renameImpl: rename,
    }),
  };
});

describe("StateStore 在 Windows 上替换状态文件", () => {
  let dir: string;
  let store: StateStore;
  const busy = Object.assign(new Error("state.json busy"), { code: "EPERM" });
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wx-state-"));
    rename.mockReset().mockImplementation(fs.renameSync);
    store = new StateStore(dir);
    store.ensureUser("user", dir);
    rename.mockClear();
    return () => fs.rmSync(dir, { recursive: true, force: true });
  });

  it("短暂占用后保存新状态，重启可读", () => {
    rename.mockImplementationOnce(() => { throw busy; });
    store.update("user", { silent: true });
    expect(rename.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(new StateStore(dir).getUser("user")?.silent).toBe(true);
    expect(fs.readdirSync(dir)).toEqual(["state.json"]);
  });

  it("持续占用时保留磁盘原值、清理临时文件并报告失败", () => {
    rename.mockImplementation(() => { throw busy; });
    expect(() => store.update("user", { silent: true })).toThrow(busy);
    expect(rename).toHaveBeenCalledTimes(7);
    expect(new StateStore(dir).getUser("user")?.silent).toBe(false);
    expect(fs.readdirSync(dir)).toEqual(["state.json"]);
  });
});
