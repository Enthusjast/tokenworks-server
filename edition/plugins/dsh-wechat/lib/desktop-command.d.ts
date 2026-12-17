type Result = {
    kind: "success" | "error";
    text: string;
};
export interface WechatInvocation {
    agent: {
        id?: string;
        session?: {
            id?: string;
            header?: {
                id?: string;
                cwd?: string;
            };
        };
    };
    rawInput: string;
    signal: AbortSignal;
}
export interface WechatCommands {
    register(definition: {
        name: string;
        description: string;
        recordInput: boolean;
        handler(invocation: WechatInvocation): Promise<Result>;
    }): unknown;
}
/** Host-owned command: the invocation agent is authoritative, never GUI focus or list order. */
export declare function registerWechatCommand(commands: WechatCommands, bridge: {
    bindCurrentSession(target: {
        sessionId: string;
        cwd: string;
    }, signal?: AbortSignal): Promise<Result>;
}): void;
export {};
