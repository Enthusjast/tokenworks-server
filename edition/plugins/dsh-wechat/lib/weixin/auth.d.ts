/**
 * WeChat QR login flow + token persistence.
 * Ported from wechat-opencode (MIT) — https://github.com/pan17/wechat-opencode
 */
export interface TokenData {
    token: string;
    baseUrl: string;
    accountId: string;
    userId: string;
    savedAt: string;
}
/** Login was cancelled on purpose (dispose / logout / a new flow). */
export declare class LoginCancelledError extends Error {
    readonly code = "LOGIN_CANCELLED";
    constructor();
}
export declare function loadToken(storageDir: string): TokenData | null;
export declare function saveToken(storageDir: string, data: TokenData): void;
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
export declare function login(params: LoginParams): Promise<TokenData>;
export {};
