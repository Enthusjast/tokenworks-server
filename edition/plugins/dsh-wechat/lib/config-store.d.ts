/**
 * Editable WeChat configuration, persisted under the selected profile's WeChat directory.
 *
 * Merge order (later wins): built-in defaults ← composition `config:` block
 * ← config.json (edited from the Settings page).
 */
import { type WeChatDSHConfig } from "./config.js";
export type EditableConfig = Pick<WeChatDSHConfig, "baseUrl" | "cdnBaseUrl" | "botType" | "cwd" | "textChunkLimit" | "crossSessionNotify" | "notifyTaskEvents" | "notifyTaskFullReply" | "workSteps" | "finalOnlyIdleMs" | "finalOnlyCeilingMs" | "surfacePromptEnabled" | "surfacePrompt" | "sendWechatRateLimitPerMinute" | "allowedUsers" | "allowRemotePermissionEscalation" | "allowAnyFilePath" | "maxOutgoingFileBytes" | "mergeEnabled" | "mergeSilenceMs" | "mergeMaxMsgs" | "mergeSuffixTokens" | "mergeForcedReleaseMs" | "mediaMergeEnabled" | "mediaHoldMs" | "mediaAtRefEnabled" | "statusMode">;
export declare const EDITABLE_KEYS: Array<keyof EditableConfig>;
export declare class ConfigStore {
    private readonly filePath;
    private overrides;
    constructor(storageDir: string);
    private load;
    private save;
    /** Resolve the effective config: composition defaults overridden by stored values. */
    resolve(base: WeChatDSHConfig): WeChatDSHConfig;
    /** Validate the whole patch before persisting; invalid fields leave disk and memory unchanged. */
    update(patch: Partial<EditableConfig>): Partial<EditableConfig>;
    /** The raw stored overrides (for display in the settings page). */
    stored(): Partial<EditableConfig>;
}
