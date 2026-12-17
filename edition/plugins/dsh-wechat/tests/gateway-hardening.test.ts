/**
 * TokenWorks hardening (audit 2026-11-24 L17): the gateway address the bot
 * token is sent to, the size and time bound on inbound media, the login
 * ticket staying out of the log, and the bound on settings request bodies.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";

const status = vi.hoisted(() => ({ next: {} as Record<string, unknown> }));
vi.mock("../src/weixin/api.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/weixin/api.js")>(),
  getBotQrcode: vi.fn(async () => ({ qrcode: "synthetic-qr", qrcode_img_content: "https://example.invalid/qr?ticket=SYNTHETIC-TICKET" })),
  getQrcodeStatus: vi.fn(async () => status.next),
}));

import { hostForLog, isWeixinGatewayUrl } from "../src/weixin/gateway-url.js";
import { login } from "../src/weixin/auth.js";
import { ConfigStore } from "../src/config-store.js";
import { defaultConfig } from "../src/config.js";
import { INBOUND_MEDIA_MAX_BYTES, downloadAndDecrypt, encryptAesEcb, readCapped } from "../src/weixin/media.js";
import { BodyTooLargeError, MAX_JSON_BODY_BYTES, readJsonBody } from "../src/index.js";

const dirs: string[] = [];
const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wx-gateway-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
  vi.unstubAllGlobals();
});

describe("gateway address rule", () => {
  it("accepts only HTTPS addresses on weixin.qq.com without credentials", () => {
    for (const ok of ["https://ilinkai.weixin.qq.com", "https://novac2c.cdn.weixin.qq.com/c2c", "https://WEIXIN.qq.com/x"]) {
      expect(isWeixinGatewayUrl(ok), ok).toBe(true);
    }
    for (const bad of [
      "http://ilinkai.weixin.qq.com", "https://evilweixin.qq.com", "https://weixin.qq.com.evil.example", "https://qq.com",
      "https://user:pw@ilinkai.weixin.qq.com", "https://127.0.0.1", "ftp://ilinkai.weixin.qq.com", "ilinkai.weixin.qq.com", "", undefined, 42,
    ]) {
      expect(isWeixinGatewayUrl(bad), String(bad)).toBe(false);
    }
  });

  it("names only the host in a log line", () => {
    expect(hostForLog("https://evil.example:8443/path?token=SECRET")).toBe("evil.example:8443");
    expect(hostForLog("not a url")).toBe("unparseable");
  });

  it("the built-in defaults satisfy the rule", () => {
    const config = defaultConfig();
    expect(isWeixinGatewayUrl(config.baseUrl)).toBe(true);
    expect(isWeixinGatewayUrl(config.cdnBaseUrl)).toBe(true);
  });
});

describe("login response", () => {
  const confirmed = (baseurl?: string) => ({ status: "confirmed", bot_token: "synthetic-token", ilink_bot_id: "bot", ilink_user_id: "user", ...(baseurl ? { baseurl } : {}) });
  const run = async (baseurl?: string) => {
    status.next = confirmed(baseurl);
    const lines: string[] = [];
    const token = await login({
      signal: new AbortController().signal, baseUrl: "https://ilinkai.weixin.qq.com", botType: "3", storageDir: tempDir(), log: (line: string) => lines.push(line),
    } as Parameters<typeof login>[0]);
    return { token, lines };
  };

  it("adopts a gateway on weixin.qq.com", async () => {
    const { token } = await run("https://sh.ilinkai.weixin.qq.com");
    expect(token.baseUrl).toBe("https://sh.ilinkai.weixin.qq.com");
  });

  it("keeps the configured gateway when the response names another host or plain HTTP, and says so once", async () => {
    for (const bad of ["https://gateway.evil.example/steal?x=SECRET-QUERY", "http://ilinkai.weixin.qq.com"]) {
      const { token, lines } = await run(bad);
      expect(token.baseUrl).toBe("https://ilinkai.weixin.qq.com");
      const warnings = lines.filter((line) => line.includes("Ignored the gateway address"));
      expect(warnings).toHaveLength(1);
      expect(lines.join("\n")).not.toContain("SECRET-QUERY");
    }
  });

  it("keeps the configured gateway when the response names none", async () => {
    expect((await run()).token.baseUrl).toBe("https://ilinkai.weixin.qq.com");
  });

  it("refuses a confirmation without the scanning account and stores no token", async () => {
    const dir = tempDir();
    status.next = { status: "confirmed", bot_token: "synthetic-token", ilink_bot_id: "bot" };
    await expect(login({
      signal: new AbortController().signal, baseUrl: "https://ilinkai.weixin.qq.com", botType: "3", storageDir: dir, log: () => {},
    } as Parameters<typeof login>[0])).rejects.toThrow(/scanning account/);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("does not write the QR URL or its ticket to the log", async () => {
    const { lines } = await run();
    expect(lines.join("\n")).not.toContain("SYNTHETIC-TICKET");
    expect(lines.join("\n")).not.toContain("example.invalid");
    expect(lines).toContain("QR code issued");
  });
});

describe("stored settings", () => {
  it("refuses a gateway or CDN address outside weixin.qq.com and stores nothing", () => {
    const dir = tempDir();
    const store = new ConfigStore(dir);
    expect(() => store.update({ baseUrl: "https://gateway.evil.example" })).toThrow(/weixin\.qq\.com HTTPS address for baseUrl/);
    expect(() => store.update({ cdnBaseUrl: "http://novac2c.cdn.weixin.qq.com/c2c" })).toThrow(/weixin\.qq\.com HTTPS address for cdnBaseUrl/);
    // The whole patch is rejected: the valid field next to the bad one is not stored either.
    expect(() => store.update({ silent: true, baseUrl: "https://127.0.0.1" } as never)).toThrow();
    expect(new ConfigStore(dir).stored()).toEqual({});
    store.update({ cdnBaseUrl: "https://novac2c.cdn.weixin.qq.com/c2c" });
    expect(new ConfigStore(dir).stored().cdnBaseUrl).toBe("https://novac2c.cdn.weixin.qq.com/c2c");
  });

  it("drops a hand-edited address elsewhere so the built-in gateway applies", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ baseUrl: "https://gateway.evil.example", cdnBaseUrl: "http://x", textChunkLimit: 3000 }));
    const resolved = new ConfigStore(dir).resolve(defaultConfig());
    expect(resolved.baseUrl).toBe("https://ilinkai.weixin.qq.com");
    expect(resolved.cdnBaseUrl).toBe("https://novac2c.cdn.weixin.qq.com/c2c");
    expect(resolved.textChunkLimit).toBe(3000);
  });
});

describe("inbound media download", () => {
  const key = Buffer.alloc(16, 7);

  it("decrypts a body within the limit and passes a timeout signal", async () => {
    const plain = Buffer.from("synthetic attachment");
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(encryptAesEcb(plain, key)));
    vi.stubGlobal("fetch", fetchMock);
    expect((await downloadAndDecrypt("q", key, "https://novac2c.cdn.weixin.qq.com/c2c")).equals(plain)).toBe(true);
    expect(fetchMock.mock.calls[0]![1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("refuses a body whose declared length is over the limit without reading it", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({ pull() { throw new Error("must not be read"); }, cancel() { cancelled = true; } });
    const res = new Response(body, { headers: { "content-length": String(INBOUND_MEDIA_MAX_BYTES + 1) } });
    await expect(readCapped(res, INBOUND_MEDIA_MAX_BYTES)).rejects.toThrow(/exceeds the \d+-byte limit/);
    expect(cancelled).toBe(true);
  });

  it("stops a stream that grows past the limit and cancels the download", async () => {
    let cancelled = false;
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { sent += 1; controller.enqueue(new Uint8Array(400)); },
      cancel() { cancelled = true; },
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body)));
    await expect(downloadAndDecrypt("q", key, "https://novac2c.cdn.weixin.qq.com/c2c", undefined, { maxBytes: 1000 })).rejects.toThrow(/more than 1000 bytes/);
    expect(cancelled).toBe(true);
    expect(sent).toBeLessThan(10);
  });

  it("gives up when the download does not finish in time", async () => {
    vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
    })));
    await expect(downloadAndDecrypt("q", key, "https://novac2c.cdn.weixin.qq.com/c2c", undefined, { timeoutMs: 20 })).rejects.toThrow();
  });
});

describe("settings request body", () => {
  const send = (chunks: Array<string | Uint8Array>) => {
    const req = new EventEmitter();
    const result = readJsonBody(req);
    for (const chunk of chunks) req.emit("data", chunk);
    req.emit("end");
    return result;
  };

  it("parses a small body and treats an empty one as an empty object", async () => {
    expect(await send(['{"silent":', "true}"])).toEqual({ silent: true });
    expect(await send([])).toEqual({});
  });

  it("refuses a body over the limit, also when it arrives in pieces", async () => {
    await expect(send(["x".repeat(MAX_JSON_BODY_BYTES + 1)])).rejects.toBeInstanceOf(BodyTooLargeError);
    const piece = new Uint8Array(MAX_JSON_BODY_BYTES / 4 + 1);
    const error = await send([piece, piece, piece, piece]).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(BodyTooLargeError);
    expect((error as BodyTooLargeError).status).toBe(413);
  });
});
