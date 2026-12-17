/**
 * Host-contract hardening guards that only show up at the plugin boundary:
 *
 *   - `send_wechat` must be UNREGISTERED when the plugin is disposed. The
 *     registration's disposer used to be discarded, so a reload left the tool
 *     bound to a dead bridge.
 *   - the settings panel's `slots.inject` disposer must survive into the
 *     plugin's effect (same failure shape: a panel that outlives its plugin).
 *
 * Both halves are checked structurally — the real Cordis runtime is not
 * present in this repo, so the tests drive `apply()` with a recording fake.
 */

import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { apply } from "../src/index.js";
import { DshOps } from "../src/dsh/ops.js";

const client = fs.readFileSync(fileURLToPath(new URL("../src/client.js", import.meta.url)), "utf8");

/** Minimal context recording what the plugin registered and how it disposes. */
function makeHostContext() {
  const disposed: string[] = [];
  const effects: Array<() => unknown> = [];
  const toolsRegister = vi.fn((definition: { name?: string }) => () => {
    disposed.push(definition.name ?? "?");
  });
  const ctx = {
    get: (name: string) => (name === "tools" ? { register: toolsRegister } : undefined),
    on: () => () => {},
    inject: (_deps: string[], callback: (ctx: unknown) => unknown) => callback(ctx),
    effect: (body: () => unknown) => {
      const disposer = body();
      if (typeof disposer === "function") effects.push(disposer as () => unknown);
      return () => {};
    },
  };
  return { ctx, disposed, effects, toolsRegister };
}

/** One applied plugin plus the storage dir it must clean up. */
async function applyPlugin() {
  const host = makeHostContext();
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wx-dispose-"));
  const stop = apply(host.ctx as never, { storageDir, workSteps: "concise" } as never) as () => Promise<void>;
  return { host, stop, storageDir };
}

describe("A4: send_wechat registration is parked on a disposer", () => {
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    logSpy.mockRestore();
    vi.restoreAllMocks();
  });

  it("captures the tools.register disposer through ctx.effect", async () => {
    const { host, storageDir } = await applyPlugin();
    try {
      expect(host.toolsRegister).toHaveBeenCalledTimes(1);
      expect(host.toolsRegister.mock.calls[0]![0]).toMatchObject({ name: "send_wechat" });
      // The effect body returned the unregister function; the host owns it now.
      expect(host.effects.length).toBeGreaterThan(0);
      expect(host.disposed).toEqual([]);
    } finally {
      fs.rmSync(storageDir, { recursive: true, force: true });
    }
  });

  it("running the parked disposer unregisters the tool", async () => {
    const { host, storageDir } = await applyPlugin();
    try {
      for (const dispose of host.effects) dispose();
      expect(host.disposed).toContain("send_wechat");
    } finally {
      fs.rmSync(storageDir, { recursive: true, force: true });
    }
  });
});

describe("A5: the settings panel registration is parked too", () => {
  // EduWork: the client also registers its locale strings and the
  // "/wechat" command view, so every registration goes through the same owner.
  function load(withEffect: boolean) {
    const registered: Array<Record<string, unknown>> = [];
    const injected: string[] = [];
    let effectCalls = 0;
    let declaredInject: string[] = [];
    const fakeWindow = {
      __ModuleLoader__: {
        load: (spec: { factory: (require: (id: string) => unknown) => { apply: (ctx: unknown) => void; inject: string[] } }) => {
          const mod = spec.factory((id: string) => {
            if (id === "@deepseek-ai/dsh-client-ui-primitives") return {};
            if (id !== "react") throw new Error(`unexpected require ${id}`);
            return { createElement: () => null, useState: () => [null, () => {}], useCallback: (f: unknown) => f, useEffect: () => {} };
          });
          declaredInject = mod.inject;
          mod.apply({
            ...(withEffect ? { effect: (body: () => unknown) => { effectCalls += 1; body(); } } : {}),
            locale: { register: () => () => {}, bind: () => (key: string) => key },
            slots: {
              inject: (key: string, run: () => unknown) => { injected.push(key); run(); },
              register: (definition: Record<string, unknown>) => { registered.push(definition); },
            },
          });
        },
      },
    };
    // eslint-disable-next-line no-new-func -- the client bundle is a script, not a module
    new Function("window", "document", "setInterval", "clearInterval", client)(fakeWindow, undefined, () => 0, () => {});
    return { registered, injected, effectCalls, declaredInject };
  }

  it("parks the locale, settings panel and command view on ctx.effect", () => {
    const { registered, injected, effectCalls, declaredInject } = load(true);
    expect(declaredInject).toEqual(["slots", "locale"]);
    expect(injected).toEqual(["settings.section", "conversation.chat.commandview"]);
    expect(effectCalls).toBe(3);
    expect(registered.map((d) => d.name)).toEqual(["settings.section", "conversation.chat.commandview"]);
    expect(registered[0]).toMatchObject({ id: "wechat", order: 40, locale: "eduwork.wechat" });
  });

  it("falls back to the bare call when the kernel has no ctx.effect", () => {
    const { injected, effectCalls } = load(false);
    expect(effectCalls).toBe(0);
    expect(injected).toEqual(["settings.section", "conversation.chat.commandview"]);
  });
});

describe("A6: webServer routes are parked on disposers and wait for 0.3 authentication", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function makeWebHost(options: { delayedAuth?: boolean; noAuth?: boolean; withEffect?: boolean } = {}) {
    const activeRoutes = new Set<string>();
    const httpEffects: Array<() => unknown> = [];
    const authEffects: Array<() => unknown> = [];
    const httpDisposers: Array<() => unknown> = [];
    const authDisposers: Array<() => unknown> = [];
    const authSubscribers: Array<(ctx: unknown) => unknown> = [];
    let authReady = !options.delayedAuth && !options.noAuth;
    const withEffect = options.withEffect !== false;

    const webServer = {
      register: vi.fn((route: { path: string; auth?: string }) => {
        if (activeRoutes.has(route.path)) throw new Error(`duplicate route: ${route.path}`);
        activeRoutes.add(route.path);
        return () => {
          activeRoutes.delete(route.path);
        };
      }),
      getOrigin: () => "http://127.0.0.1:3080",
    };

    const makeScope = (effects: Array<() => unknown>, disposers: Array<() => unknown>) => {
      const scope = {
        get: (name: string) => {
          if (name === "webServer") return webServer;
          if (name === "connection") return {};
          if (name === "connection.authentication") return authReady ? {} : undefined;
          return undefined;
        },
        on: (event: string, listener: () => unknown) => {
          if (event === "dispose") disposers.push(listener);
          return () => {};
        },
        inject: (deps: string[], callback: (subCtx: unknown) => unknown) => {
          if (deps.includes("connection.authentication")) {
            authSubscribers.push(callback);
            if (authReady) callback(authScope);
            return () => {};
          }
          if (deps.includes("webServer")) {
            callback(httpScope);
          }
          return () => {};
        },
        ...(withEffect
          ? {
              effect: (body: () => unknown) => {
                const disposer = body();
                if (typeof disposer === "function") effects.push(disposer as () => unknown);
                return () => {};
              },
            }
          : {}),
      };
      return scope;
    };

    const httpScope = makeScope(httpEffects, httpDisposers);
    const authScope = makeScope(authEffects, authDisposers);

    const disposeScope = (effects: Array<() => unknown>, disposers: Array<() => unknown>) => {
      for (const dispose of effects.splice(0).reverse()) dispose();
      for (const dispose of disposers.splice(0).reverse()) dispose();
    };

    return {
      ctx: httpScope,
      webServer,
      activeRoutes,
      activateAuth: () => {
        authReady = true;
        for (const cb of authSubscribers) cb(authScope);
      },
      disposeAuth: () => {
        authReady = false;
        disposeScope(authEffects, authDisposers);
      },
      disposeAll: () => {
        disposeScope(authEffects, authDisposers);
        disposeScope(httpEffects, httpDisposers);
      },
    };
  }

  it("unregisters all 10 routes on dispose so re-enabling does not hit duplicate routes", () => {
    const host = makeWebHost();
    const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wx-routes-"));
    try {
      apply(host.ctx as never, { storageDir, workSteps: "concise" } as never);
      expect(host.activeRoutes.size).toBe(10);
      expect(host.activeRoutes.has("/wechat/api/status")).toBe(true);

      host.disposeAll();
      expect(host.activeRoutes.size).toBe(0);

      // Re-enabling WeChat (e.g. switching back from mobile remote) succeeds cleanly.
      apply(host.ctx as never, { storageDir, workSteps: "concise" } as never);
      expect(host.activeRoutes.size).toBe(10);
    } finally {
      host.disposeAll();
      fs.rmSync(storageDir, { recursive: true, force: true });
    }
  });

  it("binds even initially-ready 0.3 routes to connection.authentication so auth unload/reload withdraws and remounts cleanly", () => {
    const host = makeWebHost();
    const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wx-auth-reload-"));
    try {
      apply(host.ctx as never, { storageDir, workSteps: "concise" } as never);
      expect(host.activeRoutes.size).toBe(10);

      // Unloading only connection.authentication (while httpCtx stays alive) must withdraw all 10 routes.
      host.disposeAuth();
      expect(host.activeRoutes.size).toBe(0);

      // Reloading connection.authentication remounts cleanly with no duplicate route errors.
      host.activateAuth();
      expect(host.activeRoutes.size).toBe(10);
    } finally {
      host.disposeAll();
      fs.rmSync(storageDir, { recursive: true, force: true });
    }
  });

  it("falls back to on('dispose') cleanup when ownerCtx has no effect helper", () => {
    const host = makeWebHost({ withEffect: false });
    const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wx-ondispose-"));
    try {
      apply(host.ctx as never, { storageDir, workSteps: "concise" } as never);
      expect(host.activeRoutes.size).toBe(10);
      host.disposeAll();
      expect(host.activeRoutes.size).toBe(0);
    } finally {
      host.disposeAll();
      fs.rmSync(storageDir, { recursive: true, force: true });
    }
  });

  it("waits for delayed DSH 0.3 connection.authentication and fails closed when absent", () => {
    const delayed = makeWebHost({ delayedAuth: true });
    const noAuth = makeWebHost({ noAuth: true });
    const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wx-delayed-auth-"));
    try {
      apply(delayed.ctx as never, { storageDir, workSteps: "concise" } as never);
      expect(delayed.activeRoutes.size).toBe(0);
      delayed.activateAuth();
      expect(delayed.activeRoutes.size).toBe(10);
      delayed.disposeAll();
      expect(delayed.activeRoutes.size).toBe(0);

      apply(noAuth.ctx as never, { storageDir, workSteps: "concise" } as never);
      expect(noAuth.activeRoutes.size).toBe(0);
    } finally {
      delayed.disposeAll();
      noAuth.disposeAll();
      fs.rmSync(storageDir, { recursive: true, force: true });
    }
  });
});

describe("A7: DshOps reads DSH 0.3 sessionProjections.getProjectionsFromCache before cachedSnapshot", () => {
  it("uses sessionProjections.getProjectionsFromCache when cachedSnapshot is absent on DSH 0.3", async () => {
    const getProjectionsFromCache = vi.fn(() => ({
      values: {
        title: "DSH 0.3 会话标题",
        sessionListMetadata: { lastPromptAt: 1_765_000_000_000 },
      },
    }));
    const ctx = {
      get: (name: string) => {
        if (name === "sessionProjections") return { getProjectionsFromCache };
        if (name === "sessionProjectionCache") return {}; // 0.3 removed cachedSnapshot
        return undefined;
      },
      on: () => () => {},
    };
    const ops = new DshOps(ctx as never);
    const header = { version: 4, id: "s-03-cached", cwd: "/proj", createdAt: 1_764_000_000_000 };
    const activity = await ops.inspectSessionActivity("s-03-cached", "/proj", header);
    expect(activity).toEqual({ ok: true, lastUserMessageTime: 1_765_000_000_000 });
    const facts = await ops.readSessionListFacts("s-03-cached", "/proj", header);
    expect(facts).toMatchObject({ title: "DSH 0.3 会话标题", lastUserMessageTime: 1_765_000_000_000 });
    expect(getProjectionsFromCache).toHaveBeenCalledWith(header, ["title", "sessionListMetadata"], { acceptLowerFormatVersion: true });
  });

  it("falls back to 0.2 sessionProjectionCache.cachedSnapshot when getProjectionsFromCache is unavailable", async () => {
    const cachedSnapshot = vi.fn(() => ({
      values: {
        title: "DSH 0.2 会话标题",
        sessionListMetadata: { lastPromptAt: 1_764_500_000_000 },
      },
    }));
    const ctx = {
      get: (name: string) => (name === "sessionProjectionCache" ? { cachedSnapshot } : undefined),
      on: () => () => {},
    };
    const ops = new DshOps(ctx as never);
    const header = { version: 4, id: "s-02-cached", cwd: "/proj", createdAt: 1_764_000_000_000 };
    const activity = await ops.inspectSessionActivity("s-02-cached", "/proj", header);
    expect(activity).toEqual({ ok: true, lastUserMessageTime: 1_764_500_000_000 });
    const facts = await ops.readSessionListFacts("s-02-cached", "/proj", header);
    expect(facts).toMatchObject({ title: "DSH 0.2 会话标题", lastUserMessageTime: 1_764_500_000_000 });
    expect(cachedSnapshot).toHaveBeenCalledWith(header);
  });
});
