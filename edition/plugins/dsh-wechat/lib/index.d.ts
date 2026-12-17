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
import { type WorkStepsMode } from "./config.js";
import { sessionIdFrom } from "./surface-prompt.js";
export { sessionIdFrom };
export declare const name = "dsh-wechat";
export declare const inject: string[];
/** Plugin config accepted from the composition row's `config:` block. */
export interface PluginConfig {
    baseUrl?: string;
    cdnBaseUrl?: string;
    botType?: string;
    storageDir?: string;
    cwd?: string;
    textChunkLimit?: number;
    /** @deprecated Folded into `workSteps`; kept for composition-config migration. */
    silent?: boolean;
    /** @deprecated Folded into `workSteps`; kept for composition-config migration. */
    finalOnly?: boolean;
    /** 工作步骤展示: minimal / concise / standard. */
    workSteps?: WorkStepsMode;
    /** Whole-answer completion notices (`notifyTaskEvents` must also be on). */
    notifyTaskFullReply?: boolean;
    finalOnlyIdleMs?: number;
    finalOnlyCeilingMs?: number;
    surfacePromptEnabled?: boolean;
    surfacePrompt?: string;
    allowRemotePermissionEscalation?: boolean;
    allowAnyFilePath?: boolean;
    maxOutgoingFileBytes?: number;
    mergeEnabled?: boolean;
    mergeSilenceMs?: number;
    mergeMaxMsgs?: number;
    mergeSuffixTokens?: boolean;
    mergeForcedReleaseMs?: number;
    mediaMergeEnabled?: boolean;
    mediaHoldMs?: number;
    mediaAtRefEnabled?: boolean;
    statusMode?: "brief" | "full";
}
export declare function apply(ctx: unknown, rawConfig?: PluginConfig): () => Promise<void>;
interface WebRoute {
    kind: "exact" | "prefix";
    path: string;
    /** DSH 0.3 webServer admission; older hosts ignore the field. */
    auth?: "required";
    handler: (req: unknown, res: unknown, peer?: unknown) => void | Promise<void>;
}
/**
 * DSH connection service. Up to 0.2.2-rc.5 it offers `requestRejection`
 * (Host/Origin fence, then browser authentication); from 0.3 it offers
 * `authentication` and the webServer enforces each route's `auth`.
 */
interface TrustFence {
    requestRejection?(req: unknown): 401 | 403 | undefined;
    authentication?: unknown;
}
/** How a route is admitted: the legacy fence, or the webServer's own admission plus an owner check. */
export type RouteFence = {
    kind: "legacy";
    requestRejection(req: unknown): 401 | 403 | undefined;
} | {
    kind: "admitted";
};
export declare function routeFence(connection: TrustFence | undefined, authentication?: unknown): RouteFence | undefined;
/**
 * Admit a request only after the DSH connection fence (0.2.x) or for the
 * owner Peer the webServer admitted (0.3), and only with the method the
 * route expects. Mutations need POST with a JSON body type, which
 * a cross-site form or simple request cannot send without a CORS preflight.
 */
export declare function guardRoute(fence: RouteFence, path: string, handler: WebRoute["handler"]): WebRoute["handler"];
/** TokenWorks: settings requests are a few hundred bytes; a larger body is refused instead of buffered. */
export declare const MAX_JSON_BODY_BYTES: number;
export declare class BodyTooLargeError extends Error {
    readonly status = 413;
    constructor();
}
export declare function readJsonBody(req: unknown): Promise<unknown>;
