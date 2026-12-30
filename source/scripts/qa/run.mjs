// All browser tests run in a temporary build, separated from deployable output and real settings.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
const root = fileURLToPath(new URL("../../", import.meta.url));
const output = path.join(root, "test-results", "qa-" + Date.now());
fs.mkdirSync(output, { recursive: true });
const cwd = path.join(output, "fixture");
fs.mkdirSync(cwd);
const copy = [
  "package.json",
  "bun.lock",
  "vite.config.ts",
  "nitro.config.ts",
  "wrangler.jsonc",
  "tsconfig.json",
  "vitest.config.ts",
  "src",
  "scripts",
  "public",
  "supabase",
  "drizzle",
];
const env = { ...process.env };
for (const key of Object.keys(env))
  if (/^(?:VITE_|SUPABASE_|TOSS_|DATABASE_|CLOUDFLARE_|KAKAO_|CASES$|WIDTHS$)/.test(key))
    delete env[key];
Object.assign(env, {
  VITE_SUPABASE_URL: "https://qa.invalid",
  VITE_SUPABASE_PUBLISHABLE_KEY: "local-test-fixture",
  WRANGLER_SEND_METRICS: "false",
  DAON_PAIRED_REPORT: path.join(output, "paired.json"),
  TEACHER_REPORT: path.join(output, "teacher.json"),
  INQUIRY_REPORT: path.join(output, "inquiry.json"),
  DAON_BROWSER_REPORT: path.join(output, "browser.json"),
  DAON_PAIR_BROWSER_REPORT: path.join(output, "dual.json"),
  DAON_SHOTS: output,
});
function run(...args) {
  const child = spawnSync(process.execPath, args, { cwd, env, stdio: "inherit" });
  if (child.status !== 0)
    throw child.error ?? Error("검증 중단 · " + args[0] + " · " + child.status);
}
try {
  for (const file of copy)
    fs.cpSync(path.join(root, file), path.join(cwd, file), {
      recursive: true,
      filter: (src) => !/^([.]env|[.]dev[.]vars|node_modules$)/.test(path.basename(src)),
    });
  fs.symlinkSync(path.join(root, "node_modules"), path.join(cwd, "node_modules"), "junction");
  const uiOnly = process.argv.includes("--ui-only");
  if (!uiOnly) {
    run(
      "node_modules/vitest/vitest.mjs",
      "run",
      "--maxWorkers=1",
      "src/test/db/paired-journeys.test.ts",
      "src/test/db/retired-services.test.ts",
      "src/components/teacher-journey.test.tsx",
      "src/components/inquiry-journeys.test.tsx",
      "src/components/room-call.test.tsx",
    );
  }
  run("--max-old-space-size=4800", "node_modules/vite/bin/vite.js", "build");
  if (uiOnly) {
    run("scripts/qa/ui-check.mjs");
  } else {
    run("scripts/qa/browser-matrix.mjs");
    run("scripts/qa/paired-browser.mjs");
    run("scripts/qa/pwa-check.mjs");
    const result = ["paired", "teacher", "inquiry", "browser"].flatMap((k) =>
      JSON.parse(fs.readFileSync(path.join(output, k + ".json"), "utf8")),
    );
    assert.equal(result.length, 1500);
    assert.equal(new Set(result.map((x) => x.id)).size, 1500);
    assert.equal(new Set(result.map((x) => x.scenario)).size, 1500);
    assert.ok(result.every((x) => x.passed && x.expected && x.actual));
    console.log("PASS 1500 / 1500", output);
  }
} finally {
  const modules = path.join(cwd, "node_modules");
  if (fs.lstatSync(modules, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(modules);
  fs.rmSync(cwd, { recursive: true, force: true });
}
