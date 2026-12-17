/**
 * AES-128-ECB encrypt/decrypt for WeChat CDN media.
 * Adapted from @tencent-weixin/openclaw-weixin cdn/aes-ecb.ts and
 * wechat-opencode (MIT) — https://github.com/pan17/wechat-opencode
 */
import crypto from "node:crypto";
export function encryptAesEcb(plaintext, key) {
    const cipher = crypto.createCipheriv("aes-128-ecb", key, null);
    return Buffer.concat([cipher.update(plaintext), cipher.final()]);
}
export function decryptAesEcb(ciphertext, key) {
    const decipher = crypto.createDecipheriv("aes-128-ecb", key, null);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}
/**
 * Parse the AES key from CDN media reference.
 * The key can be either:
 *   - base64 → 16 raw bytes (use directly)
 *   - base64 → 32 hex chars → parse hex → 16 bytes
 */
export function parseAesKey(media) {
    const raw = media.aes_key;
    if (!raw)
        return null;
    const decoded = Buffer.from(raw, "base64");
    if (decoded.length === 16)
        return decoded;
    if (decoded.length === 32) {
        const hexStr = decoded.toString("ascii");
        if (/^[0-9a-fA-F]{32}$/.test(hexStr)) {
            return Buffer.from(hexStr, "hex");
        }
    }
    if (decoded.length < 16)
        return null;
    return decoded.subarray(0, 16);
}
/** TokenWorks: an inbound attachment larger than this is refused instead of being read into memory (WeChat's own file limit). */
export const INBOUND_MEDIA_MAX_BYTES = 100 * 1024 * 1024;
/** TokenWorks: a download that has not finished by then is abandoned. */
export const INBOUND_MEDIA_TIMEOUT_MS = 5 * 60_000;
/** Read a response body up to `maxBytes`; a longer body cancels the download and throws. */
export async function readCapped(res, maxBytes) {
    const declared = Number(res.headers?.get?.("content-length"));
    if (Number.isFinite(declared) && declared > maxBytes) {
        await res.body?.cancel().catch(() => { });
        throw new Error(`CDN download refused: ${declared} bytes exceeds the ${maxBytes}-byte limit`);
    }
    if (!res.body) {
        const whole = Buffer.from(await res.arrayBuffer());
        if (whole.length > maxBytes)
            throw new Error(`CDN download refused: more than ${maxBytes} bytes`);
        return whole;
    }
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done)
            break;
        total += value.byteLength;
        if (total > maxBytes) {
            await reader.cancel().catch(() => { });
            throw new Error(`CDN download refused: more than ${maxBytes} bytes`);
        }
        chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, total);
}
export async function downloadAndDecrypt(encryptQueryParam, aesKey, cdnBaseUrl, filekey, limits = {}) {
    let url = `${cdnBaseUrl}/download?encrypted_query_param=${encodeURIComponent(encryptQueryParam)}`;
    if (filekey) {
        url += `&filekey=${encodeURIComponent(filekey)}`;
    }
    const res = await fetch(url, { signal: AbortSignal.timeout(limits.timeoutMs ?? INBOUND_MEDIA_TIMEOUT_MS) });
    if (!res.ok) {
        await res.body?.cancel?.().catch(() => { });
        throw new Error(`CDN download failed: HTTP ${res.status}`);
    }
    const ciphertext = await readCapped(res, limits.maxBytes ?? INBOUND_MEDIA_MAX_BYTES);
    return decryptAesEcb(ciphertext, aesKey);
}
/** Maximum retry attempts for CDN upload. */
const UPLOAD_MAX_RETRIES = 3;
export async function uploadToCdn(params) {
    const encrypted = encryptAesEcb(params.buffer, params.aesKey);
    const url = params.uploadUrl ?? `${params.cdnBaseUrl}/upload?encrypted_query_param=${encodeURIComponent(params.uploadParam)}&filekey=${encodeURIComponent(params.filekey)}`;
    const timeoutMs = params.timeoutMs ?? INBOUND_MEDIA_TIMEOUT_MS;
    let downloadParam;
    let lastError;
    for (let attempt = 1; attempt <= UPLOAD_MAX_RETRIES; attempt++) {
        try {
            const res = await fetch(url, {
                method: "POST",
                headers: { "Content-Type": "application/octet-stream" },
                body: new Uint8Array(encrypted),
                signal: AbortSignal.timeout(timeoutMs),
            });
            if (res.status >= 400 && res.status < 500) {
                const headerErr = res.headers.get("x-error-message");
                let errMsg;
                if (headerErr !== null) {
                    await res.body?.cancel?.().catch(() => { });
                    errMsg = headerErr;
                }
                else {
                    errMsg = await res.text();
                }
                throw new Error(`CDN upload client error ${res.status}: ${errMsg}`);
            }
            if (res.status !== 200) {
                const errMsg = res.headers.get("x-error-message") ?? `status ${res.status}`;
                await res.body?.cancel?.().catch(() => { });
                throw new Error(`CDN upload server error: ${errMsg}`);
            }
            downloadParam = res.headers.get("x-encrypted-param") ?? undefined;
            if (!downloadParam) {
                const body = await res.text();
                throw new Error(`CDN upload: missing x-encrypted-param header. Body: ${body}`);
            }
            await res.body?.cancel?.().catch(() => { });
            break;
        }
        catch (err) {
            lastError = err;
            if (err instanceof Error && err.message.includes("client error"))
                throw err;
            if (attempt < UPLOAD_MAX_RETRIES) {
                // retry
            }
        }
    }
    if (!downloadParam) {
        throw lastError instanceof Error
            ? lastError
            : new Error(`CDN upload failed after ${UPLOAD_MAX_RETRIES} attempts`);
    }
    return downloadParam ?? "";
}
