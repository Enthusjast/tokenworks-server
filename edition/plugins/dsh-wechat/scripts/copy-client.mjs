// Copy the authored client bundle (module-loader format) into lib/.
// The client is plain JS authored directly in the DSH client module format,
// so no bundling is required — only a copy.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
mkdirSync(join(root, "lib"), { recursive: true });
copyFileSync(join(root, "src", "client.js"), join(root, "lib", "client.js"));
console.log("client bundle copied → lib/client.js");
// session-log.cjs is loaded at runtime via `import("./session-log.cjs")`
// from lib/dsh/ops.js. tsc does not copy .cjs (include is ts/mjs only).
mkdirSync(join(root, "lib", "dsh"), { recursive: true });
copyFileSync(
  join(root, "src", "dsh", "session-log.cjs"),
  join(root, "lib", "dsh", "session-log.cjs"),
);
console.log("session-log helper copied → lib/dsh/session-log.cjs");

// TypeScript emits trailing spaces at these wrapped parameter/argument lists.
for (const file of ["bridge/skill-catalog.js", "utils/audit.d.ts", "utils/audit.js"]) {
  const artifact = join(root, "lib", file);
  writeFileSync(artifact, readFileSync(artifact, "utf8").replace(/[\t ]+$/gm, ""));
}
