/**
 * Teardown probe: what is still keeping the host process alive?
 *
 * The DSH desktop treats a plugin dispose as the end of its graceful window —
 * after the disposer resolves the host only sets `process.exitCode` and waits
 * for the event loop to drain, and SIGTERMs the process 10 s later. A single
 * ref'd handle left behind is therefore enough to fail an in-app update, and
 * "which handle" is invisible from the outside.
 *
 * This module dumps the live libuv handles at three points (plugin start,
 * dispose entry, dispose exit) into `<storageDir>/teardown.log`. For a
 * `Timeout` it prints the idle duration, which names the culprit directly
 * (10 s keepalive / 30 s dedupe / 35 s long poll / 120 s typing fallback).
 *
 * Cost when idle: three small appends per process lifetime. Bounded: the file
 * is truncated once it passes {@link MAX_BYTES}, so a long-lived install with
 * many restarts cannot grow it without limit.
 */
/**
 * Append one snapshot. `detail` is a short free-form line for plugin state
 * (monitor running, typing count, …) that a bare handle dump cannot show.
 *
 * Off by default: set `DSH_WECHAT_TEARDOWN_DEBUG=1` to enable it. A single
 * quit then names the exact handle that refused to go away, which is the one
 * fact an outside observer cannot get from a host that was SIGTERM'd.
 */
export declare function probeTeardown(storageDir: string, label: string, detail?: Record<string, unknown>): void;
