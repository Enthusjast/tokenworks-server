/**
 * WeChat QR login flow + token persistence.
 * Ported from wechat-opencode (MIT) — https://github.com/pan17/wechat-opencode
 */

import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { getBotQrcode, getQrcodeStatus } from "./api.js";
import { chmodPrivate, ensurePrivateDir } from "../utils/secure-fs.js";
import { hostForLog, isWeixinGatewayUrl } from "./gateway-url.js";

export interface TokenData {
  token: string;
  baseUrl: string;
  accountId: string;
  userId: string;
  savedAt: string;
}

function getAuthDir(storageDir: string): string {
  return path.join(storageDir, "auth");
}

function getTokenPath(storageDir: string): string {
  return path.join(getAuthDir(storageDir), "token.json");
}

/** Login was cancelled on purpose (dispose / logout / a new flow). */
export class LoginCancelledError extends Error {
  readonly code = "LOGIN_CANCELLED";
  constructor() {
    super("login cancelled");
    this.name = "LoginCancelledError";
  }
}

export function loadToken(storageDir: string): TokenData | null {
  const tokenPath = getTokenPath(storageDir);
  if (!fs.existsSync(tokenPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(tokenPath, "utf-8")) as TokenData;
  } catch {
    return null;
  }
}

export function saveToken(storageDir: string, data: TokenData): void {
  const authDir = getAuthDir(storageDir);
  ensurePrivateDir(authDir);
  const tokenPath = getTokenPath(storageDir);
  // 0o600 (dir 0o700): this file IS the bot credential. Write a sibling and
  // rename so a power loss cannot leave a truncated or zero-filled token.
  const pending = tokenPath + ".pending";
  fs.writeFileSync(pending, JSON.stringify(data, null, 2), { encoding: "utf-8", mode: 0o600 });
  chmodPrivate(pending);
  fs.renameSync(pending, tokenPath);
}

interface LoginParams {
  baseUrl: string;
  botType?: string;
  storageDir: string;
  log: (msg: string) => void;
  renderQrUrl?: (url: string) => void;
  /**
   * Cancels the scan poll (plugin dispose, logout, a superseded re-login).
   * `abortSignal` is upstream's name for the same signal; either may be given.
   */
  signal?: AbortSignal;
  abortSignal?: AbortSignal;
}

/**
 * Run the QR login. A cancelled flow rejects with {@link LoginCancelledError},
 * so a caller can tell "cancelled" from "unreachable".
 */
export async function login(params: LoginParams): Promise<TokenData> {
  const signal = params.signal ?? params.abortSignal ?? new AbortController().signal;
  try {
    return await loginFlow(params, signal);
  } catch (err) {
    if (signal.aborted) throw new LoginCancelledError();
    throw err;
  }
}

async function loginFlow(params: LoginParams, signal: AbortSignal): Promise<TokenData> {
  const { baseUrl, botType, storageDir, log, renderQrUrl } = params;
  signal.throwIfAborted();

  log("Starting WeChat QR login...");

  const qrResp = await getBotQrcode({ baseUrl, botType, abortSignal: signal });
  signal.throwIfAborted();
  const qrcodeUrl = qrResp.qrcode_img_content;

  log("Please scan the QR code with WeChat:");
  if (renderQrUrl) {
    renderQrUrl(qrcodeUrl);
  } else {
    // TokenWorks: the URL carries the login ticket; it is not written to the log.
    log("QR code issued");
  }

  const deadline = Date.now() + 5 * 60_000;
  let currentQrcode = qrResp.qrcode;
  let refreshCount = 0;
  let pollFailures = 0;

  while (Date.now() < deadline) {
    let statusResp: Awaited<ReturnType<typeof getQrcodeStatus>>;
    try {
      statusResp = await getQrcodeStatus({ baseUrl, qrcode: currentQrcode, abortSignal: signal });
      signal.throwIfAborted();
      pollFailures = 0;
    } catch (err) {
      signal.throwIfAborted();
      // Keep polling through transient network loss until the deadline.
      if (++pollFailures > 10) throw err;
      log(`QR status poll failed (${pollFailures}/10): ${String(err)}`);
      await delay(3000, undefined, { signal, ref: false });
      continue;
    }

    switch (statusResp.status) {
      case "wait":
        break;
      case "scaned":
        log("QR scanned, please confirm in WeChat...");
        break;
      case "expired": {
        refreshCount++;
        if (refreshCount > 3) {
          throw new Error("QR code expired multiple times, please retry");
        }
        log(`QR expired, refreshing (${refreshCount}/3)...`);
        const newQr = await getBotQrcode({ baseUrl, botType, abortSignal: signal });
        signal.throwIfAborted();
        currentQrcode = newQr.qrcode;
        if (renderQrUrl) {
          renderQrUrl(newQr.qrcode_img_content);
        } else {
          // TokenWorks: the URL carries the login ticket; it is not written to the log.
          log("New QR code issued");
        }
        break;
      }
      case "confirmed": {
        // TokenWorks: the scanning account becomes the only peer the bridge accepts (bridge.ts processMessage).
        // Without its id the bridge would fall back to "whoever messages first", so refuse the login instead.
        if (typeof statusResp.ilink_user_id !== "string" || !statusResp.ilink_user_id) {
          throw new Error("Login confirmed without the scanning account; please scan the QR code again");
        }
        log("Login successful!");
        // TokenWorks: every later request carries the bot token to this address, so a gateway named by the
        // login response is adopted only when it is a weixin.qq.com HTTPS address.
        let gateway = baseUrl;
        if (statusResp.baseurl) {
          if (isWeixinGatewayUrl(statusResp.baseurl)) gateway = statusResp.baseurl;
          else log(`Ignored the gateway address in the login response (host ${hostForLog(statusResp.baseurl)}); keeping the configured one`);
        }
        const tokenData: TokenData = {
          token: statusResp.bot_token!,
          baseUrl: gateway,
          accountId: statusResp.ilink_bot_id!,
          userId: statusResp.ilink_user_id,
          savedAt: new Date().toISOString(),
        };
        saveToken(storageDir, tokenData);
        log(`Bot ID: ${tokenData.accountId}`);
        log(`Token saved to ${getTokenPath(storageDir)}`);
        return tokenData;
      }
    }

    await delay(1500, undefined, { signal, ref: false });
  }

  throw new Error("Login timeout (5 minutes)");
}
