/**
 * TokenWorks: which addresses the bot token and message traffic may be sent to.
 *
 * The iLink gateway and its CDN live under weixin.qq.com. The login response
 * can name a different gateway and the settings can override both addresses;
 * neither may move the traffic (and the bot token that travels with it) to
 * another host or to plain HTTP.
 */
const WEIXIN_DOMAIN = "weixin.qq.com";
/** True for an `https:` URL on weixin.qq.com or a subdomain, without credentials. */
export function isWeixinGatewayUrl(raw) {
    if (typeof raw !== "string" || raw === "")
        return false;
    let url;
    try {
        url = new URL(raw);
    }
    catch {
        return false;
    }
    if (url.protocol !== "https:" || url.username !== "" || url.password !== "")
        return false;
    const host = url.hostname.toLowerCase();
    return host === WEIXIN_DOMAIN || host.endsWith(`.${WEIXIN_DOMAIN}`);
}
/** Host of a URL for a log line, or a fixed word when it cannot be parsed. Never the path or query. */
export function hostForLog(raw) {
    try {
        return new URL(String(raw)).host || "unparseable";
    }
    catch {
        return "unparseable";
    }
}
