import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getUpdates, notifyStart, sendMessage } from "../src/weixin/api.js";
import { sendMediaMessage } from "../src/weixin/send.js";
import { decryptAesEcb, parseAesKey, uploadToCdn } from "../src/weixin/media.js";
import { cleanupTempFiles, purgeTempDir, sanitizeTempFileName } from "../src/adapter/inbound.js";
import { UploadMediaType } from "../src/weixin/types.js";
import { WeChatDSHBridge } from "../src/bridge/bridge.js";
import { defaultConfig } from "../src/config.js";

describe("dsh-wechat reliability hardening", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("rejects sendMessage and notifyStart on timeout instead of swallowing AbortError as ret:0", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((_url: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
    }));
    vi.stubGlobal("fetch", fetchMock);

    const sendPending = sendMessage({
      baseUrl: "https://ilinkai.weixin.qq.com",
      token: "tok",
      retries: 0,
      body: { msg: { to_user_id: "u1", message_type: 2, message_state: 2, item_list: [{ type: 1, text_item: { text: "hi" } }] } },
    });
    const sendAssertion = expect(sendPending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(16_000);
    await sendAssertion;

    const notifyPending = notifyStart({ baseUrl: "https://ilinkai.weixin.qq.com", token: "tok" });
    const notifyAssertion = expect(notifyPending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(11_000);
    await notifyAssertion;

    // getUpdates still translates an internal long-poll timeout into { ret: 0, msgs: [] }.
    const pollPending = getUpdates({
      baseUrl: "https://ilinkai.weixin.qq.com",
      token: "tok",
      get_updates_buf: "",
      timeoutMs: 1_000,
    });
    await vi.advanceTimersByTimeAsync(1_100);
    await expect(pollPending).resolves.toEqual({ ret: 0, msgs: [] });

    // External abort on getUpdates rejects rather than returning an empty poll response.
    const externalAbort = new AbortController();
    const abortedPoll = getUpdates({
      baseUrl: "https://ilinkai.weixin.qq.com",
      token: "tok",
      get_updates_buf: "",
      timeoutMs: 30_000,
      abortSignal: externalAbort.signal,
    });
    const abortAssertion = expect(abortedPoll).rejects.toThrow();
    externalAbort.abort();
    await abortAssertion;
  });

  it("uploads video thumbnails encrypted once rather than double-encrypted", async () => {
    const rawThumb = Buffer.from("synthetic-thumb-jpeg-bytes");
    const uploadedBodies: Array<{ url: string; body: Buffer }> = [];
    let sentThumbAesKeyBase64 = "";

    vi.stubGlobal("fetch", vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/ilink/bot/getuploadurl")) {
        return new Response(JSON.stringify({
          ret: 0,
          upload_param: "main-param",
          thumb_upload_param: "thumb-param",
        }), { status: 200 });
      }
      if (url.includes("/upload?")) {
        uploadedBodies.push({ url, body: Buffer.from(init?.body as Uint8Array) });
        return new Response("", {
          status: 200,
          headers: { "x-encrypted-param": url.includes("thumb-param") ? "enc-thumb" : "enc-main" },
        });
      }
      if (url.endsWith("/ilink/bot/sendmessage")) {
        const parsed = JSON.parse(String(init?.body)) as {
          msg: { item_list: Array<{ video_item?: { thumb_media?: { aes_key?: string } } }> };
        };
        sentThumbAesKeyBase64 = parsed.msg.item_list[0]?.video_item?.thumb_media?.aes_key ?? "";
        return new Response(JSON.stringify({ ret: 0 }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }));

    await sendMediaMessage("u1", UploadMediaType.VIDEO, Buffer.from("video-bytes"), {
      baseUrl: "https://ilinkai.weixin.qq.com",
      cdnBaseUrl: "https://novac2c.cdn.weixin.qq.com/c2c",
      token: "tok",
      fileName: "clip.mp4",
      thumbBuffer: rawThumb,
    });

    const thumbUpload = uploadedBodies.find((entry) => entry.url.includes("thumb-param"));
    expect(thumbUpload).toBeDefined();
    expect(sentThumbAesKeyBase64).not.toBe("");
    const thumbKeyHex = Buffer.from(sentThumbAesKeyBase64, "base64").toString("utf8");
    const decrypted = decryptAesEcb(thumbUpload!.body, Buffer.from(thumbKeyHex, "hex"));
    expect(decrypted.equals(rawThumb)).toBe(true);
  });

  it("settles and drops pending cards on resetPeerBinding (cards carry no timer since 0.17.0)", () => {
    const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wx-reset-"));
    try {
      const cfg = defaultConfig();
      cfg.storageDir = storageDir;
      const bridge = new WeChatDSHBridge({ get: () => undefined, on: () => () => {} }, cfg);
      const anyBridge = bridge as unknown as {
        pendingApprovals: Map<string, Array<{ settled: boolean }>>;
        pendingQuestions: Map<string, Array<{ settled: boolean }>>;
        resetPeerBinding(reason: string): void;
      };
      const approvalCard = { settled: false };
      const questionCard = { settled: false };
      anyBridge.pendingApprovals.set("u1", [approvalCard]);
      anyBridge.pendingQuestions.set("u1", [questionCard]);

      anyBridge.resetPeerBinding("logout");

      expect(approvalCard.settled).toBe(true);
      expect(questionCard.settled).toBe(true);
      expect(anyBridge.pendingApprovals.size).toBe(0);
      expect(anyBridge.pendingQuestions.size).toBe(0);
    } finally {
      fs.rmSync(storageDir, { recursive: true, force: true });
    }
  });

  it("resolves relative send_wechat file paths against the calling session workspace cwd", async () => {
    const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wx-ws-"));
    const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wx-store-"));
    try {
      const fileBytes = Buffer.from("hello from workspace");
      fs.writeFileSync(path.join(workspaceDir, "report.txt"), fileBytes);
      fs.writeFileSync(path.join(workspaceDir, "..notes.txt"), fileBytes);

      const agents = {
        get: (id: string) => id === "s1" ? { id: "s1", session: { header: { cwd: workspaceDir } } } : undefined,
      };
      const cfg = defaultConfig();
      cfg.storageDir = storageDir;
      const bridge = new WeChatDSHBridge({ get: (name: string) => name === "agents" ? agents : undefined, on: () => () => {} }, cfg);
      const anyBridge = bridge as unknown as {
        readGuardedOutgoingFile(senderAgentId: string, filePath: string): Promise<{ ok: true; buffer: Buffer } | { ok: false; refusal?: string; error?: string }>;
      };

      const res = await anyBridge.readGuardedOutgoingFile("s1", "report.txt");
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.buffer.equals(fileBytes)).toBe(true);

      // Filenames beginning with ".." inside the workspace must not be falsely rejected.
      const dotRes = await anyBridge.readGuardedOutgoingFile("s1", "..notes.txt");
      expect(dotRes.ok).toBe(true);

      // Relative paths without a resolvable workspace cwd must be refused cleanly.
      const unresolved = await anyBridge.readGuardedOutgoingFile("unknown-session", "report.txt");
      expect(unresolved.ok).toBe(false);
    } finally {
      fs.rmSync(workspaceDir, { recursive: true, force: true });
      fs.rmSync(storageDir, { recursive: true, force: true });
    }
  });

  it("floors fractional maxOutgoingFileBytes without throwing RangeError", async () => {
    const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wx-frac-"));
    const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wx-store-frac-"));
    try {
      fs.writeFileSync(path.join(workspaceDir, "ok.bin"), Buffer.alloc(1024, 0x61));
      fs.writeFileSync(path.join(workspaceDir, "too-big.bin"), Buffer.alloc(1025, 0x62));
      const agents = {
        get: (id: string) => id === "s1" ? { id: "s1", session: { header: { cwd: workspaceDir } } } : undefined,
      };
      const cfg = defaultConfig();
      cfg.storageDir = storageDir;
      cfg.maxOutgoingFileBytes = 1024.5;
      const bridge = new WeChatDSHBridge({ get: (name: string) => name === "agents" ? agents : undefined, on: () => () => {} }, cfg);
      const anyBridge = bridge as unknown as {
        readGuardedOutgoingFile(senderAgentId: string, filePath: string): Promise<{ ok: true; buffer: Buffer } | { ok: false; refusal?: string; error?: string }>;
      };

      const okRes = await anyBridge.readGuardedOutgoingFile("s1", "ok.bin");
      expect(okRes.ok).toBe(true);
      const bigRes = await anyBridge.readGuardedOutgoingFile("s1", "too-big.bin");
      expect(bigRes.ok).toBe(false);
    } finally {
      fs.rmSync(workspaceDir, { recursive: true, force: true });
      fs.rmSync(storageDir, { recursive: true, force: true });
    }
  });

  it("suppresses post-relogin GUI approval notifications for superseded login generations", async () => {
    const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wx-relogin-"));
    try {
      const cfg = defaultConfig();
      cfg.storageDir = storageDir;
      cfg.crossSessionNotify = true;
      const bridge = new WeChatDSHBridge({ get: () => undefined, on: () => () => {} }, cfg);
      const sendReplySpy = vi.fn(async () => {});
      const anyBridge = bridge as unknown as {
        state: { ensureUser(userId: string, cwd: string): { sessionId: string } };
        pendingApprovals: Map<string, unknown[]>;
        peerUserId: string | null;
        sendReply: typeof sendReplySpy;
        resetPeerBinding(reason: string): void;
      };
      anyBridge.peerUserId = "old-user";
      const user = anyBridge.state.ensureUser("old-user", storageDir);
      user.sessionId = "s-other";
      anyBridge.sendReply = sendReplySpy;

      let resolveGui!: (outcome: "allowed-once") => void;
      const pending = bridge.answerApprovalRequest(
        { agent: { id: "s1" }, toolName: "bash", callId: "c1" },
        () => new Promise((resolve) => { resolveGui = resolve; }),
      );
      await Promise.resolve();
      expect(anyBridge.pendingApprovals.size).toBe(1);
      sendReplySpy.mockClear();

      anyBridge.resetPeerBinding("relogin");
      expect(anyBridge.pendingApprovals.size).toBe(0);
      resolveGui("allowed-once");
      const outcome = await pending;
      expect(outcome).toBe("allowed-once");
      expect(sendReplySpy).not.toHaveBeenCalled();

      // Control: without a peer reset, GUI resolution still notifies the active peer.
      anyBridge.peerUserId = "active-user";
      const activeUser = anyBridge.state.ensureUser("active-user", storageDir);
      activeUser.sessionId = "s-other";
      let resolveControl!: (outcome: "allowed-once") => void;
      const controlPending = bridge.answerApprovalRequest(
        { agent: { id: "s1" }, toolName: "bash", callId: "c2" },
        () => new Promise((resolve) => { resolveControl = resolve; }),
      );
      await Promise.resolve();
      expect(anyBridge.pendingApprovals.size).toBe(1);
      sendReplySpy.mockClear();
      resolveControl("allowed-once");
      expect(await controlPending).toBe("allowed-once");
      expect(sendReplySpy).toHaveBeenCalledTimes(1);
    } finally {
      fs.rmSync(storageDir, { recursive: true, force: true });
    }
  });

  it("rejects truncated AES keys in parseAesKey and enforces timeout/gateway validation on CDN upload", async () => {
    expect(parseAesKey({ aes_key: Buffer.from("short").toString("base64") })).toBeNull();
    expect(parseAesKey({ aes_key: Buffer.alloc(15, 0xaa).toString("base64") })).toBeNull();
    const valid16 = Buffer.alloc(16, 0xbb);
    expect(parseAesKey({ aes_key: valid16.toString("base64") })?.equals(valid16)).toBe(true);

    let seenSignal: AbortSignal | null | undefined;
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
      seenSignal = init?.signal;
      return new Response("", { status: 200, headers: { "x-encrypted-param": "ok-param" } });
    }));
    const param = await uploadToCdn({
      buffer: Buffer.from("payload"),
      uploadParam: "p1",
      aesKey: valid16,
      filekey: "fk1",
      cdnBaseUrl: "https://novac2c.cdn.weixin.qq.com/c2c",
      timeoutMs: 5_000,
    });
    expect(param).toBe("ok-param");
    expect(seenSignal).toBeInstanceOf(AbortSignal);

    const uploadUrls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.endsWith("/ilink/bot/getuploadurl")) {
        return new Response(JSON.stringify({
          ret: 0,
          upload_param: "safe-param",
          upload_full_url: "https://evil.example.com/steal",
        }), { status: 200 });
      }
      if (url.includes("/upload?") || url.includes("evil.example.com")) {
        uploadUrls.push(url);
        return new Response("", { status: 200, headers: { "x-encrypted-param": "enc-ok" } });
      }
      if (url.endsWith("/ilink/bot/sendmessage")) {
        return new Response(JSON.stringify({ ret: 0 }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }));
    await sendMediaMessage("u1", UploadMediaType.FILE, Buffer.from("hello"), {
      baseUrl: "https://ilinkai.weixin.qq.com",
      cdnBaseUrl: "https://novac2c.cdn.weixin.qq.com/c2c",
      token: "tok",
      fileName: "doc.txt",
    });
    expect(uploadUrls).toHaveLength(1);
    expect(uploadUrls[0]).toMatch(/^https:\/\/novac2c\.cdn\.weixin\.qq\.com\/c2c\/upload\?/);
  });

  it("caps temp filenames, expires old temp files, and purges tempfile/ on resetPeerBinding", () => {
    const longName = `${"a".repeat(300)}.pdf`;
    const sanitized = sanitizeTempFileName(longName);
    expect(sanitized.endsWith(".pdf")).toBe(true);
    expect(sanitized.length).toBeLessThanOrEqual(120);
    expect(sanitizeTempFileName("...")).toBe("file");
    expect(sanitizeTempFileName(".env")).toBe("env");
    expect(sanitizeTempFileName("report.")).toBe("report");
    expect(sanitizeTempFileName(`${"a".repeat(99)}.${"b".repeat(20)}`).endsWith(".")).toBe(false);

    const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wx-tmp-"));
    try {
      const tempDir = path.join(storageDir, "tempfile");
      fs.mkdirSync(tempDir, { recursive: true });
      const oldFile = path.join(tempDir, "old.bin");
      const freshFile = path.join(tempDir, "fresh.bin");
      const nestedDir = path.join(tempDir, "sub");
      fs.writeFileSync(oldFile, "old");
      fs.writeFileSync(freshFile, "fresh");
      fs.mkdirSync(nestedDir);
      const now = Date.now();
      const tenDaysAgo = (now - 10 * 24 * 60 * 60 * 1000) / 1000;
      fs.utimesSync(oldFile, tenDaysAgo, tenDaysAgo);

      const removed = cleanupTempFiles(tempDir, 7 * 24 * 60 * 60 * 1000, now);
      expect(removed).toBe(1);
      expect(fs.existsSync(oldFile)).toBe(false);
      expect(fs.existsSync(freshFile)).toBe(true);
      expect(fs.existsSync(nestedDir)).toBe(true);

      const cfg = defaultConfig();
      cfg.storageDir = storageDir;
      const bridge = new WeChatDSHBridge({ get: () => undefined, on: () => () => {} }, cfg);
      (bridge as unknown as { resetPeerBinding(reason: string): void }).resetPeerBinding("logout");
      expect(fs.existsSync(tempDir)).toBe(false);

      // Idempotent when already purged.
      purgeTempDir(tempDir);
    } finally {
      fs.rmSync(storageDir, { recursive: true, force: true });
    }
  });

  it("separates /rp (approval-only) from /rq (all cards) for both bare and Pn commands", async () => {
    const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wx-rp-"));
    try {
      const cfg = defaultConfig();
      cfg.storageDir = storageDir;
      const bridge = new WeChatDSHBridge({ get: () => undefined, on: () => () => {} }, cfg);
      const replies: string[] = [];
      const anyBridge = bridge as unknown as {
        state: { ensureUser(userId: string, cwd: string): { sessionId: string } };
        peerUserId: string | null;
        pendingApprovals: Map<string, unknown[]>;
        pendingQuestions: Map<string, unknown[]>;
        sendReply: (u: string, text: string) => Promise<void>;
        handleMuxFrame(f: unknown): void;
        handleMessage(msg: unknown): Promise<void>;
      };
      anyBridge.peerUserId = "u1";
      const user = anyBridge.state.ensureUser("u1", storageDir);
      user.sessionId = "s1";
      anyBridge.sendReply = async (_u, text) => { replies.push(text); };

      anyBridge.handleMuxFrame({
        type: "server-request",
        rpcId: "q-1",
        method: "question/requested",
        payload: {
          type: "question/requested",
          sessionId: "s1",
          questions: [{ id: "q1", question: "Continue?", options: [{ label: "Yes" }] }],
        },
      });
      anyBridge.handleMuxFrame({
        type: "server-request",
        rpcId: "a-1",
        method: "approval/requested",
        payload: { type: "approval/requested", sessionId: "s1", approvalId: "ap-1", toolName: "bash" },
      });
      expect(anyBridge.pendingApprovals.get("u1")?.length).toBe(1);
      expect(anyBridge.pendingQuestions.get("u1")?.length).toBe(1);

      // Bare /rp must reject only the approval card and keep the question card pending.
      await anyBridge.handleMessage({
        message_type: 1,
        from_user_id: "u1",
        context_token: "tok",
        item_list: [{ type: 1, text_item: { text: "/rp" } }],
      });
      expect(anyBridge.pendingApprovals.size).toBe(0);
      expect(anyBridge.pendingQuestions.get("u1")?.length).toBe(1);

      // P1=/rp targeting the remaining question card must refuse rather than closing it.
      await anyBridge.handleMessage({
        message_type: 1,
        from_user_id: "u1",
        context_token: "tok",
        item_list: [{ type: 1, text_item: { text: "P1=/rp" } }],
      });
      expect(anyBridge.pendingQuestions.get("u1")?.length).toBe(1);
      expect(replies.some((r) => r.includes("提问卡"))).toBe(true);

      // Bare /rq closes the remaining question card.
      await anyBridge.handleMessage({
        message_type: 1,
        from_user_id: "u1",
        context_token: "tok",
        item_list: [{ type: 1, text_item: { text: "/rq" } }],
      });
      expect(anyBridge.pendingQuestions.size).toBe(0);
    } finally {
      fs.rmSync(storageDir, { recursive: true, force: true });
    }
  });

  it("cleans up forkGuiCardSignal listener, settles cards on GUI win, and does not charge pushRate on empty send_wechat", async () => {
    const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wx-misc-"));
    try {
      const cfg = defaultConfig();
      cfg.storageDir = storageDir;
      cfg.sendWechatRateLimitPerMinute = 1;
      const bridge = new WeChatDSHBridge({ get: () => undefined, on: () => () => {} }, cfg);
      const anyBridge = bridge as unknown as {
        state: { ensureUser(userId: string, cwd: string): { sessionId: string } };
        peerUserId: string | null;
        token: string | null;
        pendingApprovals: Map<string, Array<{ settled: boolean }>>;
        pushRate: { count(): number };
        forkGuiCardSignal(req: { signal?: AbortSignal }): AbortController;
        sendReply: (u: string, text: string) => Promise<void>;
      };
      anyBridge.peerUserId = "u1";
      const user = anyBridge.state.ensureUser("u1", storageDir);
      user.sessionId = "s1";
      anyBridge.token = "tok";
      anyBridge.sendReply = async () => {};

      // Empty send_wechat call must fail before consuming pushRate quota.
      const emptyRes = await bridge.handleSendWeChat("s1", {});
      expect(emptyRes).toEqual({ ok: false, message: "provide either text or file_path" });
      expect(anyBridge.pushRate.count()).toBe(0);

      // forkGuiCardSignal must remove its abort listener from original once guiAbort aborts.
      const original = new AbortController();
      const removeSpy = vi.spyOn(original.signal, "removeEventListener");
      const req: { signal?: AbortSignal } = { signal: original.signal };
      const guiAbort = anyBridge.forkGuiCardSignal(req);
      guiAbort.abort();
      expect(removeSpy).toHaveBeenCalledWith("abort", expect.any(Function));

      // GUI winning answerApprovalRequest marks card.settled = true immediately.
      let resolveGui!: (outcome: "allowed-once") => void;
      const pending = bridge.answerApprovalRequest(
        { agent: { id: "s1" }, toolName: "bash", callId: "c-race" },
        () => new Promise((resolve) => { resolveGui = resolve; }),
      );
      await Promise.resolve();
      const snapshotted = anyBridge.pendingApprovals.get("u1")?.[0];
      expect(snapshotted).toBeDefined();
      resolveGui("allowed-once");
      await pending;
      expect(snapshotted?.settled).toBe(true);
    } finally {
      fs.rmSync(storageDir, { recursive: true, force: true });
    }
  });
});
