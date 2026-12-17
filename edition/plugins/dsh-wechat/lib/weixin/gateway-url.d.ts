/** True for an `https:` URL on weixin.qq.com or a subdomain, without credentials. */
export declare function isWeixinGatewayUrl(raw: unknown): raw is string;
/** Host of a URL for a log line, or a fixed word when it cannot be parsed. Never the path or query. */
export declare function hostForLog(raw: unknown): string;
