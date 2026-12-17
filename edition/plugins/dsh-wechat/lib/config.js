/**
 * Configuration types and defaults for dsh-wechat.
 */
import path from "node:path";
import os from "node:os";
/** The three work-steps modes, in the order the settings menu shows them. */
export const WORK_STEPS_MODES = ["minimal", "concise", "standard"];
/** Narrow an untrusted value to a work-steps mode. */
export function normalizeWorkSteps(value) {
    return value === "minimal" || value === "concise" || value === "standard" ? value : undefined;
}
/**
 * Fold the removed `silent` / `finalOnly` booleans into `workSteps`.
 *
 * Mutates `raw` so it can be used on a parsed `config.json` object or on a
 * shallow copy of a composition `config:` block. A valid `workSteps` wins; a
 * malformed one falls back to the legacy booleans, then is deleted so the
 * caller's default applies. The legacy keys are always removed.
 */
export function normalizeWorkStepsConfig(raw) {
    const current = normalizeWorkSteps(raw.workSteps);
    if (current) {
        raw.workSteps = current;
    }
    else if (raw.finalOnly === true) {
        raw.workSteps = "minimal";
    }
    else if (raw.silent === true) {
        raw.workSteps = "concise";
    }
    else if (raw.silent === false) {
        // This fork always defaulted silent on, so a missing `silent` is the concise default,
        // and `finalOnly: false` alone is no choice at all.
        raw.workSteps = "standard";
    }
    else {
        delete raw.workSteps;
    }
    delete raw.silent;
    delete raw.finalOnly;
}
/** Default WeChat surface prompt — injected as a runtime-context snapshot. */
export const DEFAULT_SURFACE_PROMPT = "你正在通过微信(WeChat)与用户聊天。回复会发送到微信，请使用适合微信阅读的格式（支持简单的 Markdown、适度使用 emoji、避免过长的表格）。";
/**
 * Superseded built-in prompts. `surfacePrompt` is persisted verbatim once the
 * settings page is saved, so a stored value equal to one of these is an
 * untouched default rather than a user customization: it is dropped on load so
 * the current {@link DEFAULT_SURFACE_PROMPT} applies. Genuinely edited prompts
 * never match and are always preserved.
 */
export const LEGACY_SURFACE_PROMPTS = [
    "你正在通过微信(WeChat)与用户聊天。回复会发送到微信，请使用适合微信阅读的格式（纯文本、适度使用 emoji、避免过长的表格）。",
];
export function defaultStorageDir() {
    return path.join(os.homedir(), ".dsh-wechat");
}
export function defaultConfig() {
    return {
        baseUrl: "https://ilinkai.weixin.qq.com",
        cdnBaseUrl: "https://novac2c.cdn.weixin.qq.com/c2c",
        botType: "3",
        storageDir: defaultStorageDir(),
        cwd: process.cwd(),
        textChunkLimit: 4000,
        crossSessionNotify: false,
        notifyTaskEvents: false,
        // The notice stays a one-glance card by default; the full answer is opt-in
        // (`notifyTaskFullReply`).
        notifyTaskFullReply: false,
        workSteps: "concise",
        finalOnlyIdleMs: 45_000,
        finalOnlyCeilingMs: 10 * 60_000,
        surfacePromptEnabled: false,
        surfacePrompt: DEFAULT_SURFACE_PROMPT,
        sendWechatRateLimitPerMinute: 10,
        allowedUsers: [],
        allowRemotePermissionEscalation: false,
        allowAnyFilePath: false,
        maxOutgoingFileBytes: 20 * 1024 * 1024,
        mergeEnabled: false,
        mergeSilenceMs: 3000,
        mergeMaxMsgs: 10,
        mergeSuffixTokens: true,
        mergeForcedReleaseMs: 3 * 60_000,
        mediaMergeEnabled: false,
        mediaHoldMs: 3 * 60_000,
        // Plain path by default: `@文件` only becomes a chip when the host has
        // `dsh-file-reference` mounted, and an unparsed mention shows the reader a
        // raw `@C:/…`. A path always reads correctly. The wording is the only thing
        // this switch changes — neither value inlines content.
        mediaAtRefEnabled: false,
        // Brief by default: `/status` is read on a phone, and the two rows that
        // actually change what the user does next are `[模式]` and `[后台任务]`.
        // `full` is one `/status full` away and persists like every other switch.
        statusMode: "brief",
        // Passthrough never survives a restart (it is not in EDITABLE_KEYS), so a
        // bridge that just came up always answers commands first.
        passthrough: false,
    };
}
