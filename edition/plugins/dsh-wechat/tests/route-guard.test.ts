/**
 * The settings API sits on DSH webServer routes. Up to DSH 0.2.2-rc.5 DSH
 * does not authenticate them and every route must pass the connection fence
 * first; from DSH 0.3 the webServer admits the route and the guard accepts
 * only the owner Peer. Mutations must be POST with a JSON body type.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("../src/weixin/monitor.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/weixin/monitor.js")>()),
  startMonitor: vi.fn(async () => {}),
}));

import { guardRoute, routeFence } from "../src/index.js";

function response() {
  const headers: Record<string, string> = {};
  const res = {
    statusCode: 200,
    body: undefined as string | undefined,
    setHeader: (name: string, value: string) => { headers[name.toLowerCase()] = value; },
    end: (chunk: string) => { res.body = chunk; },
    headers,
  };
  return res;
}

const request = (method: string, contentType?: string) => ({ method, headers: contentType ? { "content-type": contentType } : {} });

describe("WeChat settings route guard", () => {
  it("rejects unauthenticated and foreign-host requests before the handler runs", async () => {
    const handler = vi.fn();
    for (const rejection of [401, 403] as const) {
      const res = response();
      await guardRoute({ kind: "legacy" as const, requestRejection: () => rejection }, "/wechat/api/qr-image", handler)(request("GET"), res);
      expect(res.statusCode).toBe(rejection);
    }
    const res = response();
    await guardRoute({ kind: "legacy" as const, requestRejection: () => 401 }, "/wechat/api/relogin", handler)(request("POST", "application/json"), res);
    expect(res.statusCode).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });

  it("admits trusted reads and JSON mutations", async () => {
    const handler = vi.fn();
    const open = { kind: "legacy" as const, requestRejection: () => undefined };
    await guardRoute(open, "/wechat/api/status", handler)(request("GET"), response());
    await guardRoute(open, "/wechat/api/config", handler)(request("POST", "application/json; charset=utf-8"), response());
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("refuses mutations sent as simple cross-site requests or with the wrong method", async () => {
    const handler = vi.fn();
    const open = { kind: "legacy" as const, requestRejection: () => undefined };
    for (const [method, type, status] of [["GET", undefined, 405], ["POST", "text/plain", 415], ["POST", undefined, 415]] as const) {
      const res = response();
      await guardRoute(open, "/wechat/api/logout", handler)(request(method, type), res);
      expect(res.statusCode).toBe(status);
    }
    const res = response();
    await guardRoute(open, "/wechat/api/status", handler)(request("POST", "application/json"), res);
    expect(res.statusCode).toBe(405);
    expect(handler).not.toHaveBeenCalled();
  });

  it("on DSH 0.3 admits only the owner Peer the webServer passes", async () => {
    const handler = vi.fn();
    const admitted = { kind: "admitted" as const };
    for (const [peer, status] of [[undefined, 401], [{ principal: { kind: "guest" } }, 403], [{}, 403]] as const) {
      const res = response();
      await guardRoute(admitted, "/wechat/api/status", handler)(request("GET"), res, peer);
      expect(res.statusCode).toBe(status);
    }
    expect(handler).not.toHaveBeenCalled();
    const owner = { principal: { kind: "owner" } };
    await guardRoute(admitted, "/wechat/api/config", handler)(request("POST", "application/json"), response(), owner);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0]![2]).toBe(owner);
    const res = response();
    await guardRoute(admitted, "/wechat/api/logout", handler)(request("POST", "text/plain"), res, owner);
    expect(res.statusCode).toBe(415);
  });

  it("chooses the legacy fence, the 0.3 admission, or nothing", () => {
    const legacy = { requestRejection: () => undefined };
    expect(routeFence(legacy)?.kind).toBe("legacy");
    // From DSH 0.3 the fence arrives as the named sub-service `connection.authentication`;
    // the connection object itself no longer carries it.
    expect(routeFence({}, {})?.kind).toBe("admitted");
    expect(routeFence({ authentication: {} })).toBeUndefined();
    expect(routeFence({})).toBeUndefined();
    expect(routeFence(undefined)).toBeUndefined();
  });
});
