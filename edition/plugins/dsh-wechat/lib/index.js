/**
 * dsh-wechat — Bridge WeChat (iLink bot) to DeepSeek Harness (DSH).
 *
 * Cordis host plugin entry. Loaded through the package's cordis.patch.yml
 * bundle layer (`- insert: - id: dsh-wechat name: 'dsh-wechat'`).
 *
 * Zero runtime dependencies on `@deepseek-ai/*` packages: every DSH
 * service is read through `ctx.get(...)` and all message/value types are
 * constructed by local vendors or structural shapes.
 */
import { WeChatDSHBridge } from "./bridge/bridge.js";
import path from "node:path";
import fs from "node:fs";
import { formatHelp } from "./bridge/slash.js";
import { helpCatalog } from "./help-catalog.js";
import { ConfigStore } from "./config-store.js";
import { defaultConfig, normalizeWorkStepsConfig } from "./config.js";
import { registerWechatCommand } from "./desktop-command.js";
import { qrSvgFor } from "./qr.js";
import { sessionIdFrom, sessionIdFromAssembleContext, weChatSurfaceText } from "./surface-prompt.js";
export { sessionIdFrom };
export const name = "dsh-wechat";
export const inject = [];
export function apply(ctx, rawConfig = {}) {
    // Migrate the removed silent/finalOnly keys on a copy so the caller's
    // composition object is never mutated. A valid workSteps wins.
    const raw = { ...rawConfig };
    normalizeWorkStepsConfig(raw);
    const context = ctx;
    const baseConfig = {
        ...defaultConfig(),
        storageDir: rawConfig.storageDir ?? path.join(context.get("profileContext").home, "wechat"),
        ...pickDefined(raw),
    };
    const defaultWorkspace = path.join(baseConfig.storageDir, "workspace");
    if (rawConfig.cwd === undefined)
        baseConfig.cwd = defaultWorkspace;
    const configStore = new ConfigStore(baseConfig.storageDir);
    const config = configStore.resolve(baseConfig);
    if (config.cwd === defaultWorkspace)
        fs.mkdirSync(defaultWorkspace, { recursive: true });
    const bridge = new WeChatDSHBridge(context, config, undefined, configStore);
    // TokenWorks: a different campus account signed in on this computer. The WeChat binding belongs to the
    // previous person; drop it so their messages stop driving sessions under the new login.
    context.on("tokenworks/account-switched", () => {
        void bridge.logout().catch(() => { });
    });
    // ─── Session event feed: assistant output → WeChat ───
    context.on("session/event", (session, event) => {
        const sessionId = sessionIdFrom(session);
        if (!sessionId) {
            console.warn("[dsh-wechat] session/event dropped: no session id on payload");
            return;
        }
        bridge.handleSessionEvent(sessionId, event);
    });
    console.log("[dsh-wechat] session/event listener attached");
    context.on("agent/assistant-stream", (payload) => {
        const { agent, frame } = payload;
        if (agent?.id && frame)
            bridge.handleAssistantStream(agent.id, frame);
    });
    context.on("session/disposed", (session) => {
        const sessionId = sessionIdFrom(session);
        if (sessionId) {
            bridge.clearSessionOutput(sessionId);
            bridge.clearModelOverride(sessionId);
        }
    });
    // ─── Agent idleness → 极简模式 (per-task hold) quiescence ───
    // The goal round-driver wakes the NEXT round exactly when `agent.status`
    // flips to `idle`, so this is also the signal that tells the hold "more
    // rounds are coming" (running cancels the countdown) versus "the task is
    // genuinely finished" (idle arms it). `agent.id` IS the session id in DSH
    // (`Agent.id: SessionId`), so no session lookup is needed.
    context.on("agent/status", (payload) => {
        const data = payload;
        const sessionId = data?.agent?.id;
        const status = data?.status;
        if (!sessionId || !status)
            return;
        bridge.handleAgentStatus(sessionId, status);
    });
    // ─── Agent errors → WeChat notification ───
    context.on("agent/error", (payload) => {
        const agentId = payload?.agent?.id;
        if (!agentId)
            return;
        bridge.handleAgentError(agentId, payload?.error);
    });
    // ─── Model overrides: /model switch applies to the live agent's next
    // request by rewriting the frozen call config (same cooperative pattern
    // as dsh-agent's installModelSelection: await next(), then replace). ───
    context.on("agent/request", async (payload, next) => {
        const agent = payload?.agent;
        const agentId = agent?.id;
        const nextFn = next;
        const config = await nextFn();
        if (!agentId || !bridge.userForAgent(agentId))
            return config;
        return bridge.applyModelOverride(config, agentId, agent);
    });
    // ─── send_wechat tool: agent-initiated push to the bound user ───
    // (Approval/question cards are fully native — the Host waterfalls below
    // race WeChat against the GUI so whoever answers first wins.)
    //
    // The registration ALWAYS goes through `ctx.effect` / the `ctx.inject`
    // fiber so its disposer is parked on the plugin's fiber: `register()`
    // returns the exact disposer that unregisters the tool, and discarding
    // it leaves `send_wechat` bound to a stale bridge after the plugin is
    // reloaded or removed. Both paths dispose identically — `effect` gives
    // the disposer an explicit, labelled owner and is the host's own idiom
    // (see `packages/host/open-in-app`).
    if (typeof context.inject === "function") {
        context.inject(["tools"], (toolsCtx) => {
            const toolsService = toolsCtx.get("tools");
            if (!toolsService)
                return;
            const registerSendWechatTool = () => {
                const dispose = toolsService.register({
                    name: "send_wechat",
                    description: "Send a text message or a local file to a WeChat user. " +
                        "If the calling session is bound to a WeChat user, the message goes to that user; " +
                        "otherwise it goes to the first known WeChat user (single-user deployments are the norm). " +
                        "Use this to proactively push results, confirmations, or files to WeChat. " +
                        "A file must live inside the calling session's working directory or a registered " +
                        "workspace, and must be under the configured size limit; anything else is refused.",
                    parameters: {
                        type: "object",
                        properties: {
                            text: {
                                type: "string",
                                description: "The text message to send to WeChat.",
                            },
                            file_path: {
                                type: "string",
                                description: "Path of a local file to send to WeChat. Must resolve inside the calling "
                                    + "session's working directory or a registered workspace (unless the operator "
                                    + "enabled allowAnyFilePath), and must fit maxOutgoingFileBytes.",
                            },
                        },
                    },
                    output: {
                        schema: {
                            type: "object",
                            additionalProperties: false,
                            properties: {
                                ok: { type: "boolean" },
                                message: { type: "string" },
                            },
                        },
                        render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
                    },
                    async execute(args, exec) {
                        return bridge.handleSendWeChat(exec.agent?.id ?? "", args);
                    },
                });
                return () => {
                    if (typeof dispose === "function")
                        dispose();
                };
            };
            if (typeof context.effect === "function") {
                context.effect(registerSendWechatTool);
            }
            else {
                // Legacy host without `ctx.effect`: `register()` still binds the
                // tool to the calling (injected) scope, and `ctx.inject` returns
                // the child fiber that owns it, so unload already unregisters it.
                registerSendWechatTool();
            }
        });
    }
    else {
        console.warn("[dsh-wechat] ctx.inject unavailable; send_wechat tool disabled");
    }
    // ─── Approval / question cards: Host waterfalls (GUI-equivalent mirror) ───
    // Untagged listeners are admitted globally by scopeTarget, so a host-level
    // answerer sees every session. prepend:true so we wrap next() (the GUI
    // terminal answerer) instead of running after it. No WeChat peer →
    // immediately next() so the GUI remains the sole answerer. Errors fall
    // through to next() rather than collapsing the GUI card.
    context.on("approval/request", async (req, next) => {
        const nextFn = next;
        try {
            return await bridge.answerApprovalRequest(req, nextFn);
        }
        catch (err) {
            console.error(`[dsh-wechat] approval/request answerer failed: ${String(err)}`);
            return nextFn();
        }
    }, { prepend: true });
    context.on("user-questions/request", async (req, next) => {
        const nextFn = next;
        try {
            return await bridge.answerQuestionRequest(req, nextFn);
        }
        catch (err) {
            // WeChat /rq cancels by rejecting the waiter; rethrow so the Host
            // settles the ask. ASK_CANCELLED = user closed the card (Web X);
            // ASK_ABORTED = turn/signal abort. Other failures fall through to GUI.
            const code = err && typeof err === "object" ? err.code : undefined;
            if (code === "ASK_CANCELLED" || code === "ASK_ABORTED") {
                throw err;
            }
            console.error(`[dsh-wechat] user-questions/request answerer failed: ${String(err)}`);
            return nextFn();
        }
    }, { prepend: true });
    console.log("[dsh-wechat] approval/question waterfall answerers attached");
    // ─── DSH native command registry (ctx.commands) ───
    // When the host composes `@deepseek-ai/dsh-commands`, late-bind the
    // command surface so WeChat can dispatch `/plan`, `/goal`, `/compact`
    // and any other plugin-registered slash command through the same
    // native handler the GUI uses. If the registry is not composed
    // (minimal headless profiles, host version drift, etc.) we fall through
    // to the local whitelist exactly like before — no behavioral change.
    if (typeof context.inject === "function") {
        context.inject(["commands"], (cmdCtx) => {
            const commands = cmdCtx.get("commands");
            if (!commands) {
                console.warn("[dsh-wechat] ctx.commands unavailable; 原生命令层禁用，回落到本地白名单");
                return;
            }
            // Cast through the bridge's structural surface — we never reference
            // the actual `@deepseek-ai/dsh-commands` types here, so zero runtime
            // dep is added.
            bridge.attachCommands(commands);
            registerWechatCommand(commands, bridge);
            console.log("[dsh-wechat] 原生命令层已挂载 (/plan、/goal 等通过 ctx.commands 分发)");
        });
    }
    else {
        console.warn("[dsh-wechat] ctx.inject unavailable; 原生命令层禁用，回落到本地白名单");
    }
    // ─── Dynamic WeChat surface prompt (per-message-source) ───
    // Registered as a GLOBAL RUNTIME CONTEXT (not a prompt section): DSH's
    // system-prompt assembly applies a "complete-section replacement" pass to
    // sections (a preset's complete section replaces ALL ordinary sections,
    // which would drop a section-registered surface prompt — exactly the
    // failure observed), while CONTEXTS are assembled on an independent path
    // ("Current runtime context" snapshot) that complete replacement never
    // touches. The context text is evaluated per assembly: the bridge tracks
    // the most recent user-message source per session, and the context returns
    // the WeChat prompt ONLY while the session's last user message came from
    // WeChat; otherwise it returns "" (empty contexts are filtered out, so
    // GUI-driven assemblies are untouched). Global registration means EVERY
    // agent — old or new, GUI- or WeChat-created, live or resumed — gets the
    // same dynamic context, so the WeChat prompt follows the message source
    // rather than the session's setup path.
    if (typeof context.inject === "function") {
        context.inject(["systemPrompt"], (promptCtx) => {
            const systemPrompt = promptCtx.get("systemPrompt");
            if (!systemPrompt) {
                console.warn("[dsh-wechat] systemPrompt unavailable; WeChat surface prompt disabled");
                return;
            }
            systemPrompt.context({
                name: "dsh-wechat-surface",
                order: 50,
                text: (context) => {
                    const sessionId = sessionIdFromAssembleContext(context);
                    const source = sessionId ? bridge.surfaceSourceFor(sessionId) : undefined;
                    const cfg = bridge.getConfig();
                    return weChatSurfaceText({
                        enabled: cfg.surfacePromptEnabled,
                        prompt: cfg.surfacePrompt,
                        source,
                    });
                },
            });
        });
    }
    // ─── QR page + settings-page API ───
    // The webserver row activates only after `webStartup` resolves (it waits on
    // inject), so `ctx.get('webServer')` at apply time is undefined. Use the
    // conditional-inject pattern to register the routes once the service is
    // available; the bridge itself works without them (QR URL is logged).
    if (typeof context.inject === "function") {
        context.inject(["webServer", "connection"], (httpCtx) => {
            const services = httpCtx;
            // getOrigin: real bound origin; optional so an older host still gets the routes.
            const rawWebServer = services.get("webServer");
            const connection = services.get("connection");
            if (!rawWebServer) {
                console.warn("[dsh-wechat] webServer service unavailable; settings API disabled");
                return;
            }
            const mountRoutes = (ownerCtx, fence) => {
                const webServer = {
                    register: (route) => {
                        const wrapped = { ...route, auth: "required", handler: guardRoute(fence, route.path, route.handler) };
                        // Park every route disposer on the owning scope so disabling/re-enabling
                        // WeChat (e.g. switching between WeChat and mobile remote) unregisters old
                        // routes instead of leaking stale bridge closures or colliding on reload.
                        if (typeof ownerCtx.effect === "function") {
                            return ownerCtx.effect(() => {
                                const dispose = rawWebServer.register(wrapped);
                                return typeof dispose === "function" ? dispose : undefined;
                            }, `dsh-wechat: ${route.path}`);
                        }
                        const dispose = rawWebServer.register(wrapped);
                        if (typeof dispose === "function" && typeof ownerCtx.on === "function") {
                            ownerCtx.on("dispose", () => { dispose(); });
                        }
                        return dispose;
                    },
                    getOrigin: rawWebServer.getOrigin ? () => rawWebServer.getOrigin() : undefined,
                };
                // QR login page (standalone viewer; the settings page is the primary UI).
                webServer.register({
                    kind: "exact",
                    path: "/wechat/qr",
                    handler: (_req, res) => {
                        const response = res;
                        response.setHeader("Content-Type", "text/html; charset=utf-8");
                        response.setHeader("Cache-Control", "no-store");
                        response.end(QR_PAGE);
                    },
                });
                // QR image: the iLink qrcode_img_content URL is an HTML page, not an
                // image — the URL string is encoded into a QR server-side instead.
                webServer.register({
                    kind: "exact",
                    path: "/wechat/api/qr-image",
                    handler: (_req, res) => {
                        const status = bridge.getStatus();
                        const response = res;
                        if (!status.qrUrl) {
                            response.statusCode = 404;
                            response.setHeader("Content-Type", "text/plain; charset=utf-8");
                            response.setHeader("Cache-Control", "no-store");
                            response.end("no QR available");
                            return;
                        }
                        response.statusCode = 200;
                        response.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
                        response.setHeader("Cache-Control", "no-store");
                        response.end(qrSvgFor(status.qrUrl));
                    },
                });
                // QR page poll endpoint (phase/qrUrl/botId/error).
                webServer.register({
                    kind: "exact",
                    path: "/wechat/status",
                    handler: (_req, res) => {
                        sendJson(res, 200, bridge.getStatus());
                    },
                });
                // Settings-page API.
                webServer.register({
                    kind: "exact",
                    path: "/wechat/api/status",
                    handler: (_req, res) => {
                        sendJson(res, 200, bridge.getStatus());
                    },
                });
                webServer.register({
                    kind: "exact",
                    path: "/wechat/api/help",
                    handler: (_req, res) => {
                        // `text` stays the verbatim `/help` reply (the WeChat side and any
                        // older client keep working); `catalog` is the settings page's
                        // plain-language view of the same command set. Both come from this
                        // install, so they cannot disagree about which commands exist —
                        // `tests/help-catalog.test.ts` pins the two sets together.
                        sendJson(res, 200, { ok: true, text: formatHelp(), catalog: helpCatalog() });
                    },
                });
                webServer.register({
                    kind: "exact",
                    path: "/wechat/api/config",
                    handler: async (req, res) => {
                        try {
                            const patch = (await readJsonBody(req));
                            const stored = configStore.update(patch);
                            const result = await bridge.updateConfig(stored);
                            sendJson(res, 200, { ok: true, ...result });
                        }
                        catch (err) {
                            sendJson(res, bodyErrorStatus(err), { ok: false, message: String(err) });
                        }
                    },
                });
                webServer.register({
                    kind: "exact",
                    path: "/wechat/api/relogin",
                    handler: async (_req, res) => {
                        const result = await bridge.relogin();
                        sendJson(res, 200, { ok: result.ok, message: result.message });
                    },
                });
                webServer.register({
                    kind: "exact",
                    path: "/wechat/api/logout",
                    handler: async (_req, res) => {
                        const result = await bridge.logout();
                        sendJson(res, 200, { ok: result.ok, message: result.message });
                    },
                });
                // Per-user toggles (silent / crossSessionNotify) for the WebUI
                webServer.register({
                    kind: "prefix",
                    path: "/wechat/api/user/",
                    handler: async (req, res) => {
                        try {
                            const httpReq = req;
                            const rawUrl = (httpReq.url ?? httpReq.path ?? "");
                            const prefix = "/wechat/api/user/";
                            const after = rawUrl.startsWith(prefix) ? rawUrl.slice(prefix.length) : rawUrl.split("/").pop() ?? "";
                            const userId = decodeURIComponent(after.split("?")[0].split("#")[0].trim());
                            if (!userId) {
                                sendJson(res, 400, { ok: false, message: "缺少 userId" });
                                return;
                            }
                            const patch = (await readJsonBody(req));
                            const normalized = {};
                            if (typeof patch.silent === "boolean")
                                normalized.silent = patch.silent;
                            if (patch.crossSessionNotify === "on" || patch.crossSessionNotify === "off" || patch.crossSessionNotify === "inherit") {
                                normalized.crossSessionNotify = patch.crossSessionNotify;
                            }
                            const result = bridge.updateUserConfig(userId, normalized);
                            sendJson(res, result.ok ? 200 : 400, result);
                        }
                        catch (err) {
                            sendJson(res, bodyErrorStatus(err), { ok: false, message: String(err) });
                        }
                    },
                });
                webServer.register({
                    kind: "exact",
                    path: "/wechat/api/user",
                    handler: async (req, res) => {
                        try {
                            const patch = (await readJsonBody(req));
                            const userId = typeof patch.userId === "string" ? patch.userId.trim() : "";
                            if (!userId) {
                                sendJson(res, 400, { ok: false, message: "缺少 userId" });
                                return;
                            }
                            const normalized = {};
                            if (typeof patch.silent === "boolean")
                                normalized.silent = patch.silent;
                            if (patch.crossSessionNotify === "on" || patch.crossSessionNotify === "off" || patch.crossSessionNotify === "inherit") {
                                normalized.crossSessionNotify = patch.crossSessionNotify;
                            }
                            const result = bridge.updateUserConfig(userId, normalized);
                            sendJson(res, result.ok ? 200 : 400, result);
                        }
                        catch (err) {
                            sendJson(res, bodyErrorStatus(err), { ok: false, message: String(err) });
                        }
                    },
                });
                // The port is chosen at listen time (3080 only when free), so print the
                // origin the server actually bound instead of a hardcoded guess. The
                // same address serves the GUI, so this is the URL the user already has.
                let origin = "";
                try {
                    origin = webServer.getOrigin?.() ?? "";
                }
                catch {
                    origin = ""; // not listening yet — the path alone is still actionable
                }
                console.log(origin
                    ? `[dsh-wechat] Settings UI available: 设置 → WeChat；扫码页 ${origin}/wechat/qr`
                    : "[dsh-wechat] Settings UI available: 设置 → WeChat；扫码页 <DSH 地址>/wechat/qr");
            };
            // Before DSH 0.2.2-rc.2 (TokenWorks: up to the 0.2.2-rc.5 base) raw
            // webServer routes were not authenticated by DSH and the plugin asked
            // the connection fence itself (already injected on `httpCtx`).
            const legacyFence = routeFence(connection);
            if (legacyFence !== undefined) {
                mountRoutes(services, legacyFence);
                return;
            }
            // From DSH 0.3 the fence lives on the named sub-service
            // `connection.authentication`; webServer admits each route by `auth` and
            // hands the handler the admitted Peer. Always bind 0.3 routes to a nested
            // `connection.authentication` scope when supported — whether it is already
            // active or activates later — so unloading/reloading authentication always
            // withdraws and re-mounts the routes cleanly. Hosts offering neither fence
            // never fire the callback, preserving fail-closed behavior.
            if (typeof services.inject === "function") {
                services.inject(["connection.authentication"], (authCtx) => {
                    const authServices = authCtx;
                    const authFence = routeFence(connection, authServices.get("connection.authentication"));
                    if (authFence !== undefined) {
                        mountRoutes(authServices, authFence);
                    }
                });
                return;
            }
            const syncFence = routeFence(connection, services.get("connection.authentication"));
            if (syncFence !== undefined) {
                mountRoutes(services, syncFence);
                return;
            }
            console.warn("[dsh-wechat] connection service unavailable; settings API disabled");
        });
    }
    else {
        console.log("[dsh-wechat] ctx.inject unavailable; QR page disabled (login QR is logged)");
    }
    // Start the bridge (token resume or QR login), stop on dispose.
    void bridge.start().catch((err) => {
        console.error(`[dsh-wechat] bridge start failed: ${String(err)}`);
    });
    const stopBridge = () => bridge.stop();
    // Park the teardown on the plugin's OWN fiber (`ctx.effect`) and only fall
    // back to the returned function. This host's cordis does not turn a
    // functional plugin's return value into a disposer, so returning it alone
    // left `bridge.stop()` uncalled: the iLink long poll, its timers and its
    // socket survived dispose, the host process could never drain its event
    // loop, and the desktop shell killed it after the 10 s graceful deadline
    // (which is what refused every in-app update).
    //
    // Both paths are registered on purpose: `stop()` is idempotent, so a host
    // that honours the return value as well cannot tear down twice.
    if (typeof context.effect === "function") {
        context.effect(() => stopBridge);
    }
    return stopBridge;
}
function pickDefined(raw) {
    const out = {};
    for (const [key, value] of Object.entries(raw)) {
        if (value !== undefined) {
            out[key] = value;
        }
    }
    return out;
}
export function routeFence(connection, authentication) {
    if (typeof connection?.requestRejection === "function") {
        const requestRejection = connection.requestRejection.bind(connection);
        return { kind: "legacy", requestRejection };
    }
    if (typeof authentication === "object" && authentication !== null)
        return { kind: "admitted" };
    return undefined;
}
function peerRejection(peer) {
    if (peer === undefined || peer === null)
        return 401;
    const principal = peer.principal;
    return principal?.kind === "owner" ? undefined : 403;
}
/** Routes that change login, binding or configuration. */
const MUTATING_ROUTES = new Set(["/wechat/api/config", "/wechat/api/relogin", "/wechat/api/logout", "/wechat/api/user/", "/wechat/api/user"]);
/**
 * Admit a request only after the DSH connection fence (0.2.x) or for the
 * owner Peer the webServer admitted (0.3), and only with the method the
 * route expects. Mutations need POST with a JSON body type, which
 * a cross-site form or simple request cannot send without a CORS preflight.
 */
export function guardRoute(fence, path, handler) {
    const mutating = MUTATING_ROUTES.has(path);
    return (req, res, peer) => {
        const request = req;
        const response = res;
        const method = (request.method ?? "GET").toUpperCase();
        if (mutating ? method !== "POST" : method !== "GET" && method !== "HEAD") {
            response.statusCode = 405;
            response.setHeader("Allow", mutating ? "POST" : "GET, HEAD");
            response.end("");
            return;
        }
        const rejection = fence.kind === "legacy" ? fence.requestRejection(req) : peerRejection(peer);
        if (rejection !== undefined) {
            response.statusCode = rejection;
            response.end(rejection === 401 ? "unauthorized" : "forbidden");
            return;
        }
        const type = String(request.headers?.["content-type"] ?? "").split(";")[0].trim().toLowerCase();
        if (mutating && type !== "application/json") {
            response.statusCode = 415;
            response.end("");
            return;
        }
        return handler(req, res, peer);
    };
}
function sendJson(res, status, body) {
    const response = res;
    response.statusCode = status;
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.setHeader("Cache-Control", "no-store");
    response.end(JSON.stringify(body));
}
/** TokenWorks: settings requests are a few hundred bytes; a larger body is refused instead of buffered. */
export const MAX_JSON_BODY_BYTES = 64 * 1024;
export class BodyTooLargeError extends Error {
    status = 413;
    constructor() {
        super(`request body exceeds ${MAX_JSON_BODY_BYTES} bytes`);
    }
}
function bodyErrorStatus(err) {
    return err instanceof BodyTooLargeError ? 413 : 400;
}
export function readJsonBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        let refused = false;
        const stream = req;
        stream.on("data", (chunk) => {
            if (refused)
                return;
            const piece = typeof chunk === "string" ? Buffer.from(chunk) : chunk instanceof Uint8Array ? Buffer.from(chunk) : undefined;
            if (!piece)
                return;
            total += piece.length;
            if (total > MAX_JSON_BODY_BYTES) {
                // Keep draining so the response can be written, but hold nothing.
                refused = true;
                chunks.length = 0;
                reject(new BodyTooLargeError());
                return;
            }
            chunks.push(piece);
        });
        stream.on("end", () => {
            if (refused)
                return;
            const raw = Buffer.concat(chunks).toString("utf-8");
            if (!raw.trim()) {
                resolve({});
                return;
            }
            try {
                resolve(JSON.parse(raw));
            }
            catch (err) {
                reject(new Error(`invalid JSON body: ${String(err)}`));
            }
        });
        stream.on("error", reject);
    });
}
/** Standalone QR login page (no client build needed). */
const QR_PAGE = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>DSH 微信登录</title>
<style>
  body { font-family: system-ui, sans-serif; background: #f5f5f5; display: flex; justify-content: center; padding: 2rem; }
  .card { background: #fff; border-radius: 12px; padding: 2rem; max-width: 420px; width: 100%; box-shadow: 0 2px 12px rgba(0,0,0,.08); text-align: center; }
  h1 { font-size: 1.2rem; margin: 0 0 .5rem; }
  .state { color: #666; margin: 1rem 0; min-height: 1.5em; }
  img.qr { width: 260px; height: 260px; border: 1px solid #eee; border-radius: 8px; }
  .error { color: #c0392b; white-space: pre-wrap; }
  .ok { color: #27ae60; font-weight: 600; }
</style>
</head>
<body>
<div class="card">
  <h1>📱 DSH 微信助手 — 扫码登录</h1>
  <div id="state" class="state">正在获取二维码…</div>
  <img id="qr" class="qr" alt="QR" style="display:none" />
  <div id="err" class="error"></div>
  <p style="color:#999;font-size:.8rem">用微信扫描二维码，确认登录后本页自动刷新。二维码 5 分钟有效，过期自动刷新。</p>
</div>
<script>
  // This page is served at <mount>/wechat/qr, so its OWN address carries the
  // mount prefix — a NAS app gateway (飞牛) mounts the whole app under e.g.
  // /app/Harness/dsh, and a root-absolute /wechat/... would escape it.
  var API_BASE = (function () {
    var path = location.pathname;
    while (path.length > 1 && path.charAt(path.length - 1) === '/') path = path.slice(0, -1);
    var suffix = '/wechat/qr';
    return path.slice(-suffix.length) === suffix ? path.slice(0, path.length - suffix.length) : '';
  })();
  async function poll() {
    try {
      const res = await fetch(API_BASE + '/wechat/status');
      const data = await res.json();
      const state = document.getElementById('state');
      const qr = document.getElementById('qr');
      const err = document.getElementById('err');
      err.textContent = '';
      if (data.phase === 'logged-in') {
        state.className = 'state ok';
        state.textContent = '✅ 已登录 (Bot: ' + (data.botId || '') + ')';
        if (!data.userCount) state.textContent += '。请在微信中给刚绑定的机器人发一条消息（任意内容），收到回复后连接才算完成；在此之前词元工坊无法向微信推送消息。';
        qr.style.display = 'none';
        return;
      }
      if (data.phase === 'failed') {
        state.textContent = '❌ 登录失败';
        err.textContent = data.error || '';
        return;
      }
      if (data.phase === 'idle') {
        state.textContent = '未登录：请在 设置 → 微信 点击「扫码登录」，二维码会在这里显示';
        qr.style.display = 'none';
      } else if (data.phase === 'scaned') {
        state.textContent = '已扫码，请在微信中确认…';
      } else {
        state.textContent = data.qrUrl ? '请用微信扫描下方二维码' : '正在获取二维码…';
      }
      if (data.qrUrl) {
        qr.src = API_BASE + '/wechat/api/qr-image?v=' + encodeURIComponent(data.qrUrl);
        qr.style.display = 'block';
      }
    } catch (e) {
      document.getElementById('state').textContent = '无法连接 DSH（' + e + '）';
    }
    setTimeout(poll, 2000);
  }
  poll();
</script>
</body>
</html>`;
