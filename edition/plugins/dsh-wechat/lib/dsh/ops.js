/**
 * DSH read/write operations behind the WeChat workspace/session/agent/model
 * commands. All service access goes through `ctx.get(...)` with undefined
 * checks — no runtime imports of `@deepseek-ai/*` packages.
 */
import { modelSelectionFromProjection, sessionEvents } from "./types.js";
/** Settings namespace owning the busy-Enter preference (dsh-client-ui-conversation). */
export const BUSY_ENTER_NAMESPACE = "ui-conversation";
export class DshOps {
    ctx;
    constructor(ctx) {
        this.ctx = ctx;
    }
    get(name) {
        return this.ctx.get(name);
    }
    // ─── Workspaces ───
    listWorkspaces() {
        return this.get("workspaceRegistry")?.list() ?? [];
    }
    /** Sessions hidden from every grouping surface (dsh-workspace archive set). */
    archivedSessionIds() {
        return this.get("workspaceRegistry")?.archivedSessionIds ?? [];
    }
    /**
     * Whether the GUI archive set hides this one session.
     *
     * The same set {@link listSessions} filters on, exposed as one predicate for
     * callers that hold a single binding (`/s new`'s "already blank" branch, the
     * blocked-turn notice).
     */
    isSessionArchived(sessionId) {
        if (!sessionId)
            return false;
        try {
            return this.archivedSessionIds().includes(sessionId);
        }
        catch {
            return false;
        }
    }
    /**
     * Sessions pinned on every grouping surface (dsh-workspace pin set), in the
     * host's own order — most recently pinned first. Empty when the registry is
     * absent or the host version predates the pin feature.
     */
    pinnedSessionIds() {
        try {
            return this.get("workspaceRegistry")?.pinnedSessionIds ?? [];
        }
        catch {
            return [];
        }
    }
    /**
     * Whether this host exposes the durable pin API at all. Callers need it to
     * avoid reading an *absent* pin set as "nothing is pinned" — on an older
     * host that reading is indistinguishable from a genuinely empty set, so
     * `/s unpin` would otherwise claim a session is not pinned instead of
     * reporting that the service is missing.
     */
    supportsPin() {
        const registry = this.get("workspaceRegistry");
        return typeof registry?.pinSession === "function" && typeof registry?.unpinSession === "function";
    }
    /**
     * Pin one session through the host registry, so the GUI sidebar and WeChat
     * read one durable set. Never throws: the outcome is mapped for the caller's
     * wording (see {@link PinOutcome}).
     */
    async pinSession(sessionId) {
        return this.writePin("pinSession", sessionId);
    }
    /**
     * Unpin one session through the host registry. Idempotent, and the host runs
     * no existence check here — an id that is not pinned simply resolves.
     */
    async unpinSession(sessionId) {
        return this.writePin("unpinSession", sessionId);
    }
    /**
     * Shared body of {@link pinSession} / {@link unpinSession}: resolve the
     * registry, refuse when this host exposes no such method, then classify the
     * rejection by `err.name` (the host's stable discriminator, which avoids a
     * runtime `@deepseek-ai/*` import).
     */
    async writePin(method, sessionId) {
        if (!sessionId)
            return "unknown";
        const registry = this.get("workspaceRegistry");
        if (!registry)
            return "unavailable";
        const write = registry[method];
        if (typeof write !== "function")
            return "unavailable";
        try {
            await write.call(registry, sessionId);
            return "ok";
        }
        catch (err) {
            const name = err instanceof Error ? err.name : "";
            if (name === "WorkspaceArchivedSessionPinError")
                return "archived";
            if (name === "WorkspaceUnknownSessionError")
                return "unknown";
            return "failed";
        }
    }
    async resolveWorkspaceByPath(path) {
        try {
            return await this.get("workspaceRegistry")?.resolveByPath(path);
        }
        catch {
            return undefined;
        }
    }
    async createWorkspace(path) {
        try {
            return await this.get("workspaceRegistry")?.create(path);
        }
        catch (err) {
            return undefined;
        }
    }
    // ─── Sessions ───
    async listSessions() {
        const query = this.get("sessionQuery");
        if (!query)
            return [];
        try {
            const all = await query.listSessions();
            // Top-level sessions only (no subagent origin), and never archived
            // sessions — the same "hidden from every grouping surface" rule the
            // GUI sidebar applies (dsh-workspace archivedSessionIds).
            const archived = new Set(this.get("workspaceRegistry")?.archivedSessionIds ?? []);
            return all.filter((r) => r.header.origin !== "subagent" && !archived.has(r.header.id));
        }
        catch {
            return [];
        }
    }
    /**
     * Latest `session/title` text. Does not call host `readTitle()` (that
     * inspects the complete validated log). Live events / projection cache /
     * the raw-log fold used by `/s list` are enough for WeChat labels.
     */
    async readSessionTitle(sessionId, cwd, header) {
        if (!sessionId)
            return undefined;
        const facts = await this.readSessionListFacts(sessionId, cwd, header);
        return facts.title;
    }
    /**
     * The preset a session actually runs under, with the same precedence the
     * host reads (`@deepseek-ai/dsh-agent-presets.resolveSessionPreset`):
     * newest `agent-preset/selected` event wins, else the header's frozen
     * creation value, else undefined.
     *
     * Reading the header alone silently reverts a session that was switched
     * after creation — the same bug class the host module's doc-comment calls
     * out: "Reconstruction reads resolveSessionPreset, never the header alone."
     * The bridge surfaces `/s list` and `/status` from this path.
     * `/preset status` reports the deployment default instead.
     *
     * Why a raw log read here, not `sessionQuery.listEvents`: that service
     * returns lightweight `{sessionId, seq, type, time, surface}` records
     * (a recency-recovery shape) and intentionally drops `data` to keep the
     * surface small. The `agent-preset/selected` payload lives in
     * `data.agentPreset`, so the bridge has to reach the persistence layer.
     * `session-log.cjs` reproduces the host's frame-scanning path
     * (multi-frame Zstandard) so this stays a single-process, dependency-
     * free read — no `@deepseek-ai/*` imports.
     *
     * @param sessionId - the durable session id (the same format the GUI
     *   mints via `mintSessionId()`).
     * @param cwd - optional recorded working directory. `/s list` already
     *   has this from the first `listSessions()`; passing it avoids a
     *   second full roster scan per row. When omitted, the roster is
     *   consulted once to recover `header.cwd`.
     * @returns the preset id, or undefined when the session has none on
     *   record (no header value, no switch events, no readable log).
     */
    async resolveSessionPreset(sessionId, cwd, header) {
        if (!sessionId)
            return undefined;
        const facts = await this.readSessionListFacts(sessionId, cwd, header);
        return facts.preset;
    }
    async sessionLog() {
        try {
            return await import("./session-log.cjs");
        }
        catch {
            return undefined;
        }
    }
    /**
     * Walk a live agent's in-memory log newest-first. `found: true` means
     * the session is attached (even when it has no user prompt).
     */
    liveListFacts(sessionId) {
        try {
            const agents = this.get("agents");
            const session = agents?.get(sessionId)?.session;
            if (!session)
                return { found: false, facts: {} };
            // A live Session object is not enough: 0.1.5 always has one, but
            // the log is only readable via snapshotEvents() (or the legacy
            // `events` array). Without either, fall through to disk.
            if (typeof session.snapshotEvents !== "function" && !Array.isArray(session.events)) {
                return { found: false, facts: {} };
            }
            const events = sessionEvents(session);
            const facts = {};
            if (typeof session?.header?.agentPreset === "string" && session.header.agentPreset.length > 0) {
                facts.preset = session.header.agentPreset;
            }
            for (const ev of events) {
                if (!ev || typeof ev !== "object")
                    continue;
                if (ev.type === "agent-preset/selected") {
                    const data = ev.data;
                    if (typeof data?.agentPreset === "string" && data.agentPreset.length > 0) {
                        facts.preset = data.agentPreset;
                    }
                }
                else if (ev.type === "session/title") {
                    const data = ev.data;
                    if (typeof data?.title === "string" && data.title.length > 0) {
                        facts.title = data.title;
                    }
                }
                else if (ev.type === "user/message" && typeof ev.time === "number") {
                    const data = ev.data;
                    const kind = data?.source?.kind;
                    if (!kind || kind === "user")
                        facts.lastUserMessageTime = ev.time;
                }
            }
            return { found: true, facts };
        }
        catch {
            return { found: false, facts: {} };
        }
    }
    /** Zero-I/O listing hint from the host projection cache (same source as the GUI sidebar). */
    cachedListHint(header) {
        if (!header)
            return undefined;
        const factsFrom = (values) => {
            if (!values)
                return undefined;
            const hint = {};
            const meta = values.sessionListMetadata;
            if (meta && typeof meta === "object") {
                const lastPromptAt = meta.lastPromptAt;
                if (typeof lastPromptAt === "number")
                    hint.lastUserMessageTime = lastPromptAt;
            }
            const title = values.title;
            if (typeof title === "string" && title.length > 0)
                hint.title = title;
            return hint;
        };
        // DSH 0.3 removed sessionProjectionCache.cachedSnapshot; the replacement
        // is a zero-I/O read on the projection registry itself. Keep the old
        // service path below as the 0.2.x fallback.
        const projections = this.get("sessionProjections");
        if (projections?.getProjectionsFromCache) {
            try {
                const snap = projections.getProjectionsFromCache(header, ["title", "sessionListMetadata"], { acceptLowerFormatVersion: true });
                const hint = factsFrom(snap?.values);
                if (hint && (hint.title !== undefined || hint.lastUserMessageTime !== undefined))
                    return hint;
            }
            catch {
                // fall through to the legacy cache service, then to the log fold
            }
        }
        const cache = this.get("sessionProjectionCache");
        if (!cache || typeof cache.cachedSnapshot !== "function")
            return undefined;
        try {
            return factsFrom(cache.cachedSnapshot(header)?.values);
        }
        catch {
            return undefined;
        }
    }
    /**
     * Read whether a session log is usable and, if so, when the last
     * `user/message` landed. Distinguishes a true blank session (readable,
     * never spoken to) from a corrupt / unreadable log — `/s new` must not
     * treat the latter as "already blank".
     *
     * With `cwd`, `/s new` can skip `listEvents()` for sessions that are
     * obviously used (live log, projection cache, or an artifact larger
     * than a blank header). Full inspect remains the authority for small
     * unknown files and for callers that only have an id.
     */
    async inspectSessionActivity(sessionId, cwd, header) {
        const live = this.liveListFacts(sessionId);
        if (live.found) {
            return { ok: true, lastUserMessageTime: live.facts.lastUserMessageTime };
        }
        const cachedPrompt = this.cachedListHint(header)?.lastUserMessageTime;
        if (cachedPrompt !== undefined) {
            return { ok: true, lastUserMessageTime: cachedPrompt };
        }
        if (typeof cwd === "string" && cwd.length > 0) {
            const runtime = await this.sessionLog();
            if (runtime) {
                try {
                    const hint = runtime.readSessionUsedHint(cwd, sessionId, undefined);
                    if (hint.status === "used") {
                        return { ok: true, lastUserMessageTime: hint.time ?? header?.createdAt ?? 1 };
                    }
                    if (hint.status === "blank")
                        return { ok: true };
                }
                catch {
                    // fall through to listEvents
                }
            }
        }
        const query = this.get("sessionQuery");
        // No query service: we cannot prove corruption. Treat as a readable
        // empty log so `/s new` keeps the historical "already blank" path
        // instead of minting a duplicate session on every command.
        if (!query)
            return { ok: true };
        try {
            const records = await query.listEvents(sessionId);
            for (let i = records.length - 1; i >= 0; i--) {
                if (records[i].type === "user/message") {
                    return { ok: true, lastUserMessageTime: records[i].time };
                }
            }
            return { ok: true };
        }
        catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
    }
    /**
     * Time of the session's last user-prompt event (`user/message`).
     *
     * `/s list` calls this for every visible session on a cold start, so this
     * must not `listEvents()` (that inspects the complete validated log).
     * Prefer the live in-memory log, then the GUI's projection-cache hint,
     * then a newest-first tail read of the raw artifact. `cwd` comes from
     * the roster header; without it we fall back to {@link inspectSessionActivity}.
     */
    async lastUserMessageTime(sessionId, cwd, header) {
        const live = this.liveListFacts(sessionId);
        if (live.found)
            return live.facts.lastUserMessageTime;
        const cached = this.cachedListHint(header)?.lastUserMessageTime;
        if (cached !== undefined)
            return cached;
        if (typeof cwd === "string" && cwd.length > 0) {
            const runtime = await this.sessionLog();
            if (!runtime)
                return undefined;
            try {
                // `undefined` here means "no prompt in the cheap tail" (or blank),
                // not "try the full inspect". `/s list` falls back to createdAt.
                return runtime.readSessionRecency(cwd, sessionId, undefined);
            }
            catch {
                return undefined;
            }
        }
        const activity = await this.inspectSessionActivity(sessionId);
        return activity.ok ? activity.lastUserMessageTime : undefined;
    }
    /**
     * Title + live preset + recency for one displayed `/s list` row. One
     * raw-log fold replaces a `readTitle` inspect plus a second preset scan.
     */
    async readSessionListFacts(sessionId, cwd, header) {
        const live = this.liveListFacts(sessionId);
        if (live.found) {
            return {
                ...this.cachedListHint(header),
                ...live.facts,
            };
        }
        const hint = this.cachedListHint(header) ?? {};
        let resolvedCwd = typeof cwd === "string" && cwd.length > 0 ? cwd : undefined;
        if (!resolvedCwd) {
            const query = this.get("sessionQuery");
            if (query) {
                try {
                    resolvedCwd = (await query.listSessions()).find((r) => r.header.id === sessionId)?.header.cwd;
                }
                catch {
                    resolvedCwd = undefined;
                }
            }
        }
        if (!resolvedCwd)
            return hint;
        const runtime = await this.sessionLog();
        if (!runtime)
            return hint;
        try {
            const facts = runtime.readSessionListFacts(resolvedCwd, sessionId, undefined);
            return {
                ...hint,
                ...facts,
                lastUserMessageTime: facts.lastUserMessageTime ?? hint.lastUserMessageTime,
                title: facts.title ?? hint.title,
                preset: facts.preset ?? hint.preset,
            };
        }
        catch {
            return hint;
        }
    }
    // ─── Turns & fork ─────────────────────────────────────────────────────────
    /**
     * Classify one `user/message` payload as a genuine human turn or a
     * synthesized system injection.
     *
     * The host attributes synthesized user-role messages through
     * `source.kind` — `plugin` (context injections / compaction
     * checkpoints), `goal` (goal rounds), `session-reference` (recalls),
     * `agent-message` (relays). The GUI sidebar lists only `kind === "user"`
     * (session-turn-outline). Legacy payloads without a source stay human
     * so nothing real is hidden. Nested `data.message.source` is accepted
     * alongside the host's flat `data.source`.
     */
    userMessageRole(data) {
        if (!data || typeof data !== "object")
            return "user";
        const d = data;
        const direct = d.source?.kind;
        const nested = d.message?.source?.kind;
        const kind = direct ?? nested;
        return kind === undefined || kind === "user" ? "user" : "system";
    }
    // ─── Turns & fork ─────────────────────────────────────────────────────────
    /**
     * Read one session's durable log as event records that carry `seq`.
     *
     * Two sources, in this order: the live in-memory log first (no I/O, and the
     * bound session is normally live), then the persisted
     * `sessionQuery.readSession()` read (full validated events with `data`).
     * `listEvents` is deliberately NOT a fallback — since 0.1.2 it is
     * metadata-only and cannot reconstruct prompt/reply text, so folding it
     * would silently produce empty turns.
     *
     * Returns `[]` on any error; callers render a friendly empty state.
     */
    async sessionLogRecords(sessionId) {
        try {
            const agents = this.get("agents");
            const events = sessionEvents(agents?.get(sessionId)?.session);
            if (events.length > 0)
                return [...events];
        }
        catch {
            // fall through to persisted path
        }
        const query = this.get("sessionQuery");
        if (!query || typeof query.readSession !== "function")
            return [];
        try {
            const snapshot = await query.readSession(sessionId);
            return snapshot.events ?? [];
        }
        catch {
            return [];
        }
    }
    /**
     * Text of one message event, mirroring the host's own extraction shape:
     * `assistant/message` nests the message under `data.message`, while
     * `user/message` carries it directly in `data`.
     *
     * Text blocks are joined with a newline in block order and left otherwise
     * untouched — the turn fold needs the full, unnormalized body so `/fork show`
     * and `/history show` can print it verbatim.
     */
    turnMessageText(data, nested) {
        if (!data || typeof data !== "object")
            return "";
        const holder = nested ? data.message : data;
        if (!holder || typeof holder !== "object")
            return "";
        const content = holder.content;
        if (!Array.isArray(content))
            return "";
        const parts = content
            .filter((block) => !!block &&
            typeof block === "object" &&
            block.type === "text" &&
            typeof block.text === "string")
            .map((block) => block.text);
        return parts.join("\n");
    }
    /**
     * Fold a log into turns, exactly as the host's `turnOutline` projection
     * folds it — with full text and the closing seq attached.
     *
     * The rules, copied from `@deepseek-ai/dsh-session-turn-outline`:
     *   - `turn/start` anchors a turn, but only when its `data.turn` ADVANCES
     *     past the previous entry (a retried boundary reuses the number and
     *     must not create a second row);
     *   - the turn's FIRST human `user/message` fills the prompt, and later
     *     human messages in the same turn (steering) never overwrite it;
     *   - every text-bearing `assistant/message` overwrites a draft;
     *   - `turn/end` commits the draft as the reply and records its own seq,
     *     which is the exact inclusive fork boundary.
     *
     * Synthesized user-role messages (compaction checkpoints, plugin context,
     * goal rounds — see {@link userMessageRole}) never become a prompt.
     */
    turnEntries(events) {
        const turns = [];
        let draft = "";
        for (const event of events) {
            if (!event || typeof event !== "object")
                continue;
            switch (event.type) {
                case "turn/start": {
                    const turn = event.data?.turn;
                    if (typeof turn !== "number")
                        break;
                    // `seq` is the load-through anchor and the coordinate space the fork
                    // boundary lives in; without it the turn cannot be addressed at all.
                    if (typeof event.seq !== "number")
                        break;
                    const last = turns.at(-1);
                    if (last !== undefined && turn <= last.turn)
                        break;
                    turns.push({
                        turn,
                        prompt: "",
                        reply: "",
                        startSeq: event.seq,
                    });
                    draft = "";
                    break;
                }
                case "user/message": {
                    const last = turns.at(-1);
                    if (last === undefined || last.prompt !== "")
                        break;
                    if (this.userMessageRole(event.data) !== "user")
                        break;
                    const prompt = this.turnMessageText(event.data, false).trim();
                    if (!prompt)
                        break;
                    // The prompt's own clock, not the turn's: this message is when the
                    // human spoke, which can be minutes before the turn closes.
                    turns[turns.length - 1] = {
                        ...last,
                        prompt,
                        ...(typeof event.time === "number" ? { promptTime: event.time } : {}),
                    };
                    break;
                }
                case "assistant/message": {
                    const reply = this.turnMessageText(event.data, true).trim();
                    if (!reply)
                        break;
                    draft = reply;
                    break;
                }
                case "turn/end": {
                    const last = turns.at(-1);
                    if (last === undefined) {
                        draft = "";
                        break;
                    }
                    // A closing event names its turn; ignore one that does not match the
                    // row we are folding (defensive: a malformed log must not move a
                    // completed turn's boundary onto the wrong row).
                    const closingTurn = event.data?.turn;
                    if (typeof closingTurn === "number" && closingTurn !== last.turn) {
                        draft = "";
                        break;
                    }
                    turns[turns.length - 1] = {
                        ...last,
                        ...(draft === "" ? {} : { reply: draft }),
                        ...(typeof event.seq === "number" ? { endSeq: event.seq } : {}),
                        // The reply's clock is the closing event, which is when the answer
                        // was committed — not the prompt's time, which `...last` carries.
                        ...(typeof event.time === "number" ? { replyTime: event.time } : {}),
                    };
                    draft = "";
                    break;
                }
                default:
                    break;
            }
        }
        return turns;
    }
    /**
     * Every turn of one session, oldest first, with full prompt/reply text and
     * the closing seq `/fork switch` cuts at.
     *
     * A turn whose `endSeq` is absent is still running (or was interrupted
     * before its closing event reached the log) — it is listed, but cannot be
     * forked from.
     */
    async readSessionTurns(sessionId) {
        if (!sessionId)
            return [];
        try {
            return this.turnEntries(await this.sessionLogRecords(sessionId));
        }
        catch {
            return [];
        }
    }
    /** Whether this deployment exposes the host's fork operation at all. */
    supportsFork() {
        return typeof this.get("sessionController")?.fork === "function";
    }
    /**
     * Fork one session at an inclusive event boundary through the Host session
     * controller — the exact call the GUI chat's 「分叉」 button makes, so the
     * child is a first-class session (own Agent, `parentSession` header, same
     * workspace membership) rather than a bridge-side imitation.
     *
     * Never throws: the host's error codes are mapped to {@link ForkOutcome} so
     * the caller can word the failure.
     */
    async forkSession(sessionId, atSeq) {
        const controller = this.get("sessionController");
        if (!controller || typeof controller.fork !== "function")
            return { kind: "unsupported" };
        try {
            const result = await controller.fork({ sessionId, atSeq });
            const childId = result?.sessionId;
            if (typeof childId !== "string" || childId.length === 0) {
                return { kind: "error", message: "宿主没有返回新会话 id" };
            }
            return { kind: "ok", sessionId: childId };
        }
        catch (err) {
            const code = err?.code;
            const message = err instanceof Error ? err.message : String(err);
            if (code === "session/not-found")
                return { kind: "not-found" };
            if (code === "session/fork-unavailable")
                return { kind: "unavailable", message };
            if (code === "session/migration-required")
                return { kind: "migration-required" };
            return { kind: "error", message };
        }
    }
    /**
     * Append one user-owned session title (the GUI's rename). Returns whether
     * the write landed; a failure is never fatal — the forked child is usable
     * with its inherited title, it just reads as a duplicate of its parent.
     */
    async renameSession(sessionId, title) {
        const controller = this.get("sessionController");
        if (!controller || typeof controller.rename !== "function")
            return false;
        try {
            await controller.rename({ sessionId, title });
            return true;
        }
        catch {
            return false;
        }
    }
    // ─── Models ───
    listProviders() {
        return this.get("llm")?.listProviders() ?? [];
    }
    async listModels(provider) {
        const llm = this.get("llm");
        if (!llm)
            return [];
        try {
            return await llm.listModels(provider);
        }
        catch {
            return [];
        }
    }
    /** Reasoning-effort capability of one exact model route, or undefined. */
    async resolveModelReasoning(provider, model) {
        const llm = this.get("llm");
        if (!llm)
            return undefined;
        try {
            const info = await llm.resolveModelInfo(provider, model);
            return info.reasoning;
        }
        catch {
            return undefined;
        }
    }
    defaultModelSelection() {
        return this.get("agentDefaultModel")?.currentSelection();
    }
    async saveDefaultModel(selection) {
        const service = this.get("agentDefaultModel");
        if (!service)
            return false;
        try {
            await service.saveSelection(selection);
            return true;
        }
        catch {
            return false;
        }
    }
    /**
     * The Session's host-owned model selection, folded from the
     * `modelSelection` projection (`next` = the durable selection the next
     * request should use, `lastUsed` = the selection consumed by the latest
     * request). This is the same pair the GUI picker reads, so `/status` and
     * `/reasoning status` stay truthful after either surface switches.
     * Returns `undefined` when the projection registry is not composed or
     * the Session has no recorded selection yet.
     */
    sessionModelSelection(session) {
        if (!session)
            return undefined;
        try {
            const snapshot = this.sessionProjections()?.snapshot(session);
            const selected = modelSelectionFromProjection(snapshot?.values?.["modelSelection"]);
            return selected?.provider && selected.model
                ? {
                    provider: selected.provider,
                    model: selected.model,
                    ...(selected.reasoningEffort ? { reasoningEffort: selected.reasoningEffort } : {}),
                }
                : undefined;
        }
        catch {
            return undefined;
        }
    }
    /**
     * Whether the deployment composes the `sessionController` Remote that owns
     * per-Session model selection (the GUI model picker's `selectModel`).
     *
     * This says the durable selection can be written through the controller. It
     * does NOT say the loop fixes the step selection before `agent/request`:
     * DSH 0.3 still fixes it on deployments that compose no controller. Use
     * {@link agentOwnsModelSelection} for the request-time gate.
     */
    hostOwnsModelSelection() {
        const controller = this.get("sessionController");
        return typeof controller?.selectModel === "function";
    }
    /**
     * Whether this Agent records and fixes its own step model selection
     * (DSH 0.2.2+): `agent.model.select` appends the durable `model/selection`
     * the loop reads at step preparation. Once that is present the loop
     * captures provider/model/reasoningEffort BEFORE the `agent/request`
     * waterfall and throws when a listener returns anything else — even on a
     * deployment that composes no `sessionController` (where
     * {@link hostOwnsModelSelection} is false). This, not the controller, is
     * the reliable gate for request-time rewrites.
     */
    agentOwnsModelSelection(agent) {
        return (typeof agent?.model?.select === "function");
    }
    /**
     * Record a Session's model selection through the Agent's own accessor
     * (`agent.model.select`) — the same durable `model/selection` event the
     * sessionController Remote would otherwise append. Used when the deployment
     * composes no sessionController but the loop still fixes the step from
     * that record (DSH 0.2.2+).
     */
    selectAgentModel(agent, selection) {
        const model = agent?.model;
        if (typeof model?.select !== "function")
            return { kind: "unsupported" };
        try {
            model.select({
                provider: selection.provider,
                model: selection.model,
                ...(selection.reasoningEffort !== undefined
                    ? { reasoningEffort: selection.reasoningEffort }
                    : {}),
            });
            return { kind: "recorded" };
        }
        catch (err) {
            return { kind: "error", message: err instanceof Error ? err.message : String(err) };
        }
    }
    /**
     * Route one model/effort switch through the Host session controller — the
     * same `session.selectModel` Remote the GUI picker submits. On success the
     * Host records `model/selection`, installs the selection for the next
     * prompt assembly, and updates the default, so the GUI and WeChat see the
     * same value immediately (and a later GUI switch simply replaces it).
     *
     * Older hosts or minimal profiles without that service report
     * `unsupported`; the caller keeps the legacy in-memory override path.
     * A controller rejection is reported as `error` rather than silently
     * falling back, matching the GUI's "unavailable model" behavior.
     */
    async selectSessionModel(sessionId, selection) {
        const controller = this.get("sessionController");
        if (!controller || typeof controller.selectModel !== "function") {
            return { kind: "unsupported" };
        }
        try {
            await controller.selectModel({
                sessionId,
                provider: selection.provider,
                model: selection.model,
                ...(selection.reasoningEffort !== undefined
                    ? { reasoningEffort: selection.reasoningEffort }
                    : {}),
            });
            return { kind: "host" };
        }
        catch (err) {
            return { kind: "error", message: err instanceof Error ? err.message : String(err) };
        }
    }
    // ─── Agent presets ───
    async listPresets() {
        const presets = this.get("agentPresets");
        if (!presets)
            return [];
        try {
            return await presets.list();
        }
        catch {
            return [];
        }
    }
    defaultPresetId() {
        const presets = this.get("agentPresets");
        try {
            return presets?.defaultId;
        }
        catch {
            return undefined;
        }
    }
    /**
     * Persist the deployment-wide default preset — the exact selection the GUI
     * settings page edits, so a change from WeChat shows up there and vice versa.
     * Returns false when no settings provider is mounted or the write is refused.
     *
     * DSH 0.2 exposes `agent-preset-registry.selectedDefault` as a live settings
     * field and removed `settings.get`; the ordinary `default` config is only the
     * deployment fallback, and older hosts use `agent-presets.default` instead.
     * The config-row id IS the settings namespace (`settings.update` resolves it
     * against the profile's loader entries and throws `No configurable plugin
     * entry` otherwise), so a describe-capable host must advertise the entry
     * before we write; the legacy pair stays as the older-host path.
     */
    async saveDefaultPreset(presetId) {
        const settings = this.get("settings");
        if (!settings)
            return false;
        try {
            const descriptors = settings.describe?.();
            const registry = descriptors?.find((row) => row.ns === "agent-preset-registry")
                ?? descriptors?.find((row) => row.ns.endsWith(":agent-preset-registry"));
            if (registry) {
                await settings.update(registry.ns, { selectedDefault: presetId });
            }
            else {
                const legacy = descriptors?.find((row) => row.ns === "agent-presets");
                // A describe-capable host must advertise the entry before we write.
                if (descriptors && !legacy)
                    return false;
                await settings.update((legacy?.ns ?? "agent-presets"), { default: presetId });
            }
            return true;
        }
        catch (err) {
            console.error(`[dsh-wechat] save default preset failed: ${String(err)}`);
            return false;
        }
    }
    async recomposeAgent(agentCtx, id) {
        const presets = this.get("agentPresets");
        if (!presets || !agentCtx)
            return false;
        try {
            await presets.recompose(agentCtx, id);
            return true;
        }
        catch {
            return false;
        }
    }
    /**
     * Whether a session is still "not started" — the one state in which DSH lets
     * its agent preset change.
     *
     * DSH 0.3 exposes `agentPresetSelectable`: a Session that records no preset
     * stays selectable whatever turns its log holds, while a turn that starts
     * under the recorded preset fixes it. Reading that projection mirrors
     * `agent-presets.select` exactly. The older `turnBoundary` check remains as
     * a fallback for 0.2.x hosts without the newer projection; the log fold
     * covers hosts that predate both projections.
     */
    sessionStarted(session) {
        if (!session)
            return false;
        const projections = this.sessionProjections();
        // Read the new state first. `stateOf` exposes the raw
        // 'unrecorded' | 'recorded' | 'started'; `snapshot`/`getProjections`
        // expose the wire boolean view. Support both so this also works on a
        // structural test seam that only provides snapshot values.
        let selectable;
        try {
            selectable = projections?.stateOf?.(session, "agentPresetSelectable");
        }
        catch {
            // fall through to snapshot values / the old projection
        }
        if (selectable === undefined) {
            try {
                const snap = projections?.getProjections?.(session, ["agentPresetSelectable"])
                    ?? projections?.snapshot(session, ["agentPresetSelectable"]);
                selectable = snap?.values?.["agentPresetSelectable"];
            }
            catch {
                // fall through to the turnBoundary projection / log fold
            }
        }
        if (typeof selectable === "string" || typeof selectable === "boolean") {
            let openTurn = false;
            try {
                const boundary = projections?.stateOf?.(session, "turnBoundary");
                openTurn = boundary?.openTurnStartSeq != null;
            }
            catch {
                // No turnBoundary projection: agentPresetSelectable is enough.
            }
            return openTurn || (typeof selectable === "string" ? selectable === "started" : !selectable);
        }
        try {
            const boundary = projections?.stateOf?.(session, "turnBoundary");
            if (boundary && typeof boundary === "object") {
                return boundary.openTurnStartSeq != null || (boundary.lastTurn ?? 0) > 0;
            }
        }
        catch {
            // fall through to the log fold
        }
        return sessionEvents(session).some((ev) => ev?.type === "turn/start" ||
            ev?.type === "user/message" ||
            ev?.type === "assistant/message");
    }
    /**
     * Switch the preset of a session that has not started yet — the host's own
     * `agentPresets.select`, which rebinds the live Agent AND appends the durable
     * `agent-preset/selected` event (so the switch survives a resume and shows up
     * in `/s list` / `/status`).
     *
     * This is deliberately NOT `saveDefaultPreset`: `/preset switch` is a
     * session-scoped action, and writing the deployment default instead would
     * change every future session of this DSH install on the strength of one
     * chat message.
     */
    async selectSessionPreset(agent, presetId) {
        const presets = this.get("agentPresets");
        if (!presets)
            return { kind: "unsupported" };
        try {
            if (typeof presets.select === "function") {
                await presets.select(agent, presetId);
                return { kind: "switched" };
            }
            // Host without `select`: rebind, then record the same durable event so a
            // later resume mounts this preset and the display paths agree.
            if (typeof presets.recompose !== "function")
                return { kind: "unsupported" };
            await presets.recompose(agent.ctx, presetId);
            agent.session?.append?.("agent-preset/selected", { agentPreset: presetId });
            return { kind: "switched" };
        }
        catch (err) {
            if (err?.code === "agent-preset/locked") {
                return { kind: "locked" };
            }
            return { kind: "error", message: err instanceof Error ? err.message : String(err) };
        }
    }
    // ─── Permission presets ───
    permissionPresets() {
        return this.get("permissionPresets");
    }
    /** The deployment default permission preset for new sessions (settings-first). */
    permissionDefault() {
        return this.permissionPresets()?.defaultPreset;
    }
    // ─── Agent Teams（智能体团队协作） ───
    /**
     * The `ctx.agentTeams` domain service (`@deepseek-ai/dsh-agent-team`), or
     * `undefined` when this profile does not compose it (or mounts a build
     * without `isEnabled` / `setEnabled`).
     */
    agentTeams() {
        const service = this.get("agentTeams");
        if (!service || typeof service.isEnabled !== "function" || typeof service.setEnabled !== "function") {
            return undefined;
        }
        return service;
    }
    /**
     * Resolve the live root Agent of the caller's subagent tree. Team mode is
     * shared by the whole tree and `setEnabled` throws `TEAM_LEAD_REQUIRED`
     * unless given that exact root object.
     */
    teamRootAgent(agent) {
        const subagents = this.get("subagents");
        if (subagents && typeof subagents.rootOf === "function") {
            try {
                const root = subagents.rootOf(agent);
                if (root)
                    return root;
            }
            catch {
                // Fall back to the bound agent; setEnabled surfaces lead-required.
            }
        }
        return agent;
    }
    /** Read the current Team switch and (best-effort) shared-task counts. */
    teamState(agent) {
        const root = this.teamRootAgent(agent);
        let taskTotal;
        let taskOpen;
        let failure;
        let viewEnabled;
        try {
            const projections = this.sessionProjections();
            const session = root.session;
            if (projections && session) {
                const snap = projections.getProjections?.(session, ["agentTeam"])
                    ?? projections.snapshot(session, ["agentTeam"]);
                const view = snap?.values?.["agentTeam"];
                if (view && typeof view === "object") {
                    const v = view;
                    if (typeof v.enabled === "boolean")
                        viewEnabled = v.enabled;
                    if (Array.isArray(v.tasks)) {
                        taskTotal = v.tasks.length;
                        taskOpen = v.tasks.filter((t) => !t || typeof t !== "object" || t.status !== "completed").length;
                    }
                    if (typeof v.failure === "string" && v.failure.trim())
                        failure = v.failure;
                }
            }
        }
        catch {
            // Task counts are decorative; `isEnabled` below is authoritative.
        }
        let enabled = viewEnabled ?? false;
        const service = this.agentTeams();
        if (service) {
            try {
                enabled = service.isEnabled(root) === true;
            }
            catch {
                // Keep the projection view (or false) when live read fails.
            }
        }
        return {
            enabled,
            ...(typeof root.id === "string" ? { rootSessionId: root.id } : {}),
            ...(taskTotal !== undefined ? { taskTotal } : {}),
            ...(taskOpen !== undefined ? { taskOpen } : {}),
            ...(failure !== undefined ? { failure } : {}),
        };
    }
    /**
     * Switch Team mode on the root Session through `ctx.agentTeams.setEnabled`
     * — the exact call the GUI model-menu switch makes. The host appends the
     * durable `team/mode` event and flushes it, so the choice survives resume
     * and shows up in the GUI immediately. Existing children and tasks are
     * deliberately left untouched (host semantics).
     */
    async setTeamMode(agent, enabled) {
        const service = this.agentTeams();
        if (!service)
            return { kind: "unsupported" };
        const root = this.teamRootAgent(agent);
        let before;
        try {
            before = service.isEnabled(root);
        }
        catch {
            before = undefined;
        }
        try {
            await service.setEnabled(root, enabled);
            let after = enabled;
            try {
                after = service.isEnabled(root) === true;
            }
            catch {
                // `setEnabled` resolved (flushed); trust the requested target.
            }
            return {
                kind: "ok",
                changed: before === undefined ? true : before !== after,
                state: this.teamState(root),
            };
        }
        catch (err) {
            if (err?.code === "TEAM_LEAD_REQUIRED") {
                return { kind: "lead-required" };
            }
            return { kind: "error", message: err instanceof Error ? err.message : String(err) };
        }
    }
    // ─── Commands ───
    /**
     * The global `commands` service (dsh-commands). Exposes `execute` to dispatch
     * slash commands through the same registry the GUI's command palette reads,
     * so the registered handler — including `command/run` ↔ `command/done`
     * lifecycle events — runs unchanged for WeChat users.
     */
    commands() {
        return this.get("commands");
    }
    // ─── Session projections ───
    /**
     * The `ctx.sessionProjections` registry (`@deepseek-ai/dsh-session-projection`).
     * Hosts the whole-value projections every domain plugin registers for a
     * session — plan mode (`key: 'plan'`), goal (`key: 'goal'`), and any
     * future mode any third-party plugin adds. The WeChat bridge uses
     * `snapshot(agent.session)` to read the whole map at once and render
     * it in `/status`. Returns `undefined` when the registry is not
     * composed (e.g. minimal headless profiles) — the caller treats that
     * as "no projections, omit the section" without any further signal.
     */
    sessionProjections() {
        return this.get("sessionProjections");
    }
    // ─── Background jobs ───
    /**
     * The `ctx.jobs` background job registry (the `job_list` family's backing
     * service). Returns `undefined` when the registry is not composed — a
     * minimal headless profile has no jobs at all — and the caller then omits
     * the `[后台任务]` block entirely rather than printing "未挂载".
     *
     * Reads are owner-fenced host-side: `list(caller)` yields the caller's jobs
     * plus unowned ones, so `/status` passing the bound session id is already
     * scoped to that session; other sessions' jobs are unreachable by design.
     */
    jobs() {
        return this.get("jobs");
    }
    /**
     * Persist the default permission preset into the DSH settings document
     * (`permission` namespace) — the exact document the GUI settings page's
     * Permission row edits, so a change from WeChat shows up there and vice
     * versa. New sessions pick it up natively (`pinInitialPermission`).
     * Returns false when no settings provider is mounted or the write is
     * refused.
     */
    async saveDefaultPermission(presetName) {
        const settings = this.get("settings");
        if (!settings)
            return false;
        try {
            await settings.update("permission", { defaultPreset: presetName });
            return true;
        }
        catch (err) {
            console.error(`[dsh-wechat] save default permission failed: ${String(err)}`);
            return false;
        }
    }
    // ─── Busy-Enter delivery behavior (ui-conversation.busyEnter) ───
    /**
     * The resolved busy-time delivery behavior — the same value the GUI's
     * General Settings 「繁忙时 Enter 键行为」 row shows. Falls back to
     * `"queue"` (the schema default) when no settings provider is mounted,
     * the namespace is unregistered, or the read throws.
     */
    busyEnter() {
        const settings = this.get("settings");
        try {
            // Read the resolved live value, not the sparse user override. In DSH
            // 0.2 settings.get was removed when settings moved into profile Config.
            const section = (typeof settings?.describe === "function"
                ? settings.describe().find((row) => row.ns === BUSY_ENTER_NAMESPACE)?.value
                : settings?.get?.(BUSY_ENTER_NAMESPACE));
            return section?.busyEnter === "steer" ? "steer" : "queue";
        }
        catch {
            return "queue";
        }
    }
    /**
     * Persist the busy-Enter behavior through the DSH settings service
     * (`ui-conversation` namespace) — the exact field the GUI settings page
     * edits, so a switch from WeChat shows up there and vice versa. Returns
     * false when no settings provider is mounted or the write is refused.
     */
    async saveBusyEnter(next) {
        const settings = this.get("settings");
        if (!settings)
            return false;
        try {
            await settings.update(BUSY_ENTER_NAMESPACE, { busyEnter: next });
            return true;
        }
        catch (err) {
            console.error(`[dsh-wechat] save busyEnter failed: ${String(err)}`);
            return false;
        }
    }
    // ─── References (`/at`) ───
    /**
     * The `ctx.sessionReferenceResolver` service (`@deepseek-ai/dsh-session-
     * reference`), or `undefined` when the host does not compose it.
     *
     * `/at s` needs two things from it: `listCandidates` for discovery and —
     * more importantly — the guarantee that the mention this bridge stages will
     * be accepted at `agent/pre-step`. The service is the ONLY consumer of
     * `dsh-session:` mentions, so its absence means a staged session mention
     * would be forwarded as literal text and never expanded: the caller must
     * refuse instead of silently degrading.
     */
    sessionReferenceResolver() {
        return this.get("sessionReferenceResolver");
    }
    /**
     * The `ctx.fileReferences` discovery seam
     * (`@deepseek-ai/dsh-file-reference`), or `undefined` when uncomposed.
     *
     * `/at f` does not NEED it (a path is valid prompt text on its own — the
     * provider's job is the model-facing prompt section, which is installed by
     * whoever mounts the provider). It is used only to suggest near-matches
     * when the typed path does not exist, so its absence degrades the hint,
     * never the command.
     */
    fileReferences() {
        return this.get("fileReferences");
    }
    // ─── Skills (`/skill`) ───
    /**
     * The `ctx.skills` registry, or `undefined` when the host composes no skill
     * support. Its absence is a hard "this host has no skills" — `/skill` says so
     * plainly instead of pretending the session has none.
     */
    skills() {
        return this.get("skills");
    }
    /**
     * The `ctx.sessionSkillCatalog` service, or `undefined` on hosts that do not
     * expose the skill Remote.
     */
    sessionSkillCatalog() {
        return this.get("sessionSkillCatalog");
    }
    /**
     * The skills visible to one session.
     *
     * Two paths, in order, because they answer slightly different questions:
     *
     *   1. `ctx.sessionSkillCatalog.list({sessionId})` — the exact view the GUI's
     *      `/` completion shows for that session (its cwd AND preset decide the
     *      layers), and it never activates a cold agent. Listing skills must not
     *      resume a session.
     *   2. `ctx.skills.list({cwd, scope})` — the same registry read directly,
     *      used when the catalog service is absent (older hosts) or when the
     *      session cannot be inspected.
     *
     * Never throws: a failing provider is logged and treated as "no skills", so
     * `/skill` still answers instead of raising.
     */
    async sessionSkills(sessionId, options = {}) {
        const catalog = this.get("sessionSkillCatalog");
        if (catalog && sessionId) {
            try {
                const value = await catalog.list({ sessionId }, options.signal ?? new AbortController().signal);
                if (Array.isArray(value?.skills))
                    return value.skills;
            }
            catch (err) {
                console.warn(`[dsh-wechat] sessionSkillCatalog.list failed: ${String(err)}`);
            }
        }
        const registry = this.skills();
        if (!registry)
            return [];
        try {
            return await registry.list({
                ...(options.cwd ? { cwd: options.cwd } : {}),
                ...(options.agent ? { scope: options.agent } : {}),
                ...(options.signal ? { signal: options.signal } : {}),
            });
        }
        catch (err) {
            console.warn(`[dsh-wechat] skills.list failed: ${String(err)}`);
            return [];
        }
    }
    // ─── Helpers for cross-session notification recipients ───
    /**
     * Find the full session record for `sessionId`, or undefined when not found
     * or when the session is filtered (archived / subagent). Mirrors listSessions filtering.
     */
    async findSessionRecord(sessionId) {
        const all = await this.listSessions();
        return all.find((r) => r.header.id === sessionId);
    }
    // ─── Context pressure (token meter) ───
    /** Approximate context occupancy for one session (the GUI's context meter source). */
    contextPressure(session) {
        const projections = this.get("sessionProjections");
        if (!projections)
            return undefined;
        try {
            const snapshot = projections.snapshot(session);
            const value = snapshot.values.contextPressure;
            if (!value || typeof value !== "object")
                return undefined;
            const p = value;
            if (p.projectedTokens === undefined && p.contextWindow === undefined)
                return undefined;
            return {
                ...(p.pressureTokens !== undefined ? { pressureTokens: p.pressureTokens } : {}),
                ...(p.projectedTokens !== undefined ? { projectedTokens: p.projectedTokens } : {}),
                ...(p.contextWindow !== undefined ? { contextWindow: p.contextWindow } : {}),
            };
        }
        catch {
            return undefined;
        }
    }
}
