import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const check = fileURLToPath(new URL("./check-architecture.mjs", import.meta.url));

function run(files, status) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "daon-graph-"));
  try {
    for (const [name, text] of Object.entries(files)) {
      const file = path.join(root, "src", name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    }
    const result = spawnSync(process.execPath, [check], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, status, result.stderr + result.stdout);
    return JSON.parse(result.stdout);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("detects a static cycle across a re-export and an alias", () => {
  const report = run(
    {
      "lib/a.ts": 'export { value } from "./b";',
      "lib/b/index.ts": 'import "@/lib/a"; export const value = 1;',
    },
    1,
  );
  assert.deepEqual(report.cycles, [["lib/a.ts", "lib/b/index.ts", "lib/a.ts"]]);
});
test("distinguishes type-only edges, lazy loading and server routes", () => {
  const report = run(
    {
      "lib/a.ts": 'import {type Model} from "./b"; export const lazy = () => import("./b");',
      "lib/b.ts": 'import "./a"; export type Model = string;',
      "routes/api/data.ts": 'client.from("bookings")',
      "routes/view.test.tsx": 'client.from("bookings")',
      "components/card.tsx": '// client.from("bookings")',
    },
    0,
  );
  assert.equal(report.typeDeclarations, 1);
  assert.equal(report.lazyImports, 1);
  assert.equal(report.staticEdges, 1);
});
test("reports UI database calls and dependencies going from lib back to the UI", () => {
  const report = run(
    {
      "components/card.tsx": 'client.from("bookings")',
      "lib/data.ts": 'import "@/components/card";',
    },
    1,
  );
  assert.deepEqual(report.directBookingAccess, ["components/card.tsx"]);
  assert.deepEqual(report.domainImportsUI, [["lib/data.ts", "components/card.tsx"]]);
});
test("a broken local path cannot silently hide a cycle", () => {
  const report = run({ "lib/b.ts": 'import "./absent";' }, 1);
  assert.deepEqual(report.unresolved, [["lib/b.ts", "./absent"]]);
});
