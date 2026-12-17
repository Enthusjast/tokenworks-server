/**
 * Issue #14 (TokenWorks): `/s stop` sent while a task ran was neither a
 * session subcommand nor `/stop`. It went into the running session and, with
 * a question card pending, could be taken as the answer. Since 0.14 upstream
 * covers this with `isMistypedLocalCommand`: the line bypasses pending cards
 * and `handleMessage` answers with `commandUsageHint` instead of forwarding.
 */
import { describe, expect, it } from "vitest";
import { commandUsageHint, isBypassSlashCommand, isMistypedLocalCommand } from "../src/bridge/slash.js";

describe("mistyped local commands (issue #14)", () => {
  it("flags a known command name with an unknown subcommand", () => {
    for (const text of ["/s stop", "/session delete 3", "/preset delete", "/S list everything", "/rq 不需要"]) {
      expect(isMistypedLocalCommand(text), text).toBe(true);
      expect(isBypassSlashCommand(text), text).toBe(true);
      expect(commandUsageHint(text), text).toContain("没看懂");
    }
  });

  it("leaves valid local commands alone", () => {
    for (const text of ["/s list", "/s switch 2", "/session new", "/stop", "/help", "/status", "/next", "/silent on", "/preset list", "/model list", "/rq", "/rp"]) {
      expect(isMistypedLocalCommand(text), text).toBe(false);
    }
  });

  it("leaves native commands and plain text alone", () => {
    for (const text of ["/plan 写一个计划", "/compact", "停止", "s stop", "https://example.com/s stop"]) {
      expect(isMistypedLocalCommand(text), text).toBe(false);
    }
  });
});
