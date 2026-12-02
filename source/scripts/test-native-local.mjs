import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { sourceFingerprint } from "./source-fingerprint.mjs";
const source = path.resolve(import.meta.dirname, ".."),
  root = path.dirname(source),
  logs = path.join(root, ".local/logs");
const sensitive =
  /(SUPABASE|LOVABLE|KAKAO|TOSS|RESEND|PAYMENT|WEBHOOK|DATABASE|^DB_|^PG(?:HOST|PORT|USER|PASSWORD|DATABASE|SERVICE|PASSFILE))/i;
for (const file of fs.readdirSync(source).filter((f) => f === ".env" || f.startsWith(".env."))) {
  for (const line of fs.readFileSync(path.join(source, file), "utf8").split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*)$/.exec(line);
    if (
      m &&
      sensitive.test(m[1]) &&
      !/^(?:#.*|"\s*"\s*(?:#.*)?|'\s*'\s*(?:#.*)?)?$/.test(m[2].trim())
    )
      throw Error(`Nonempty service setting: ${file} ${m[1]} (value not printed)`);
  }
}
const inputs = process.argv.slice(2);
if (inputs.some((v) => !/^src\/test\/native\/[\w.-]+\.native\.ts$/.test(v)))
  throw Error("Only native fixture test paths accepted");
const skip = new Set([
  "node_modules",
  ".git",
  ".output",
  ".tanstack",
  ".wrangler",
  ".nitro",
  ".vinxi",
  "dist",
  "coverage",
  "test-results",
  "playwright-report",
  ".cache",
  ".local",
  "docs",
]);
function digest(dir, relative = "") {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => {
      if (
        skip.has(e.name) ||
        e.isSymbolicLink() ||
        e.name.startsWith(".env") ||
        e.name.endsWith(".md") ||
        e.name === "routeTree.gen.ts"
      )
        return [];
      const rel = path.posix.join(relative, e.name),
        abs = path.join(dir, e.name);
      return e.isDirectory()
        ? digest(abs, rel)
        : [
            {
              path: rel,
              sha256: crypto.createHash("sha256").update(fs.readFileSync(abs)).digest("hex"),
            },
          ];
    })
    .sort((a, b) => a.path.localeCompare(b.path));
}
const stamp = new Date().toISOString().replace(/[:.]/g, "-"),
  base = path.join(logs, `test-native-${stamp}`);
fs.mkdirSync(logs, { recursive: true });
const before = digest(source),
  startedAt = new Date().toISOString();
const sourceHashBefore = sourceFingerprint(source);
const env = { ...process.env };
for (const k of Object.keys(env)) if (sensitive.test(k)) delete env[k];
env.TEMP = env.TMP = env.TMPDIR = path.join(root, ".local/tmp");
fs.mkdirSync(env.TEMP, { recursive: true });
const args = [
  path.join(source, "node_modules/vitest/vitest.mjs"),
  "run",
  "--config",
  "vitest.native.config.ts",
  "--reporter=default",
  "--reporter=json",
  "--outputFile",
  base + ".json",
  ...inputs,
];
const log = fs.createWriteStream(base + ".log");
const child = spawn(process.execPath, args, { cwd: source, env, windowsHide: true });
for (const stream of [child.stdout, child.stderr])
  stream.on("data", (b) => {
    process.stdout.write(b);
    log.write(b);
  });
child.on("error", (e) => {
  console.error(e.message);
  process.exitCode = 1;
});
child.on("close", (exitCode) => {
  const after = digest(source);
  log.end();
  fs.writeFileSync(
    base + ".run.json",
    JSON.stringify(
      {
        startedAt,
        sourceHashBefore,
        sourceHashAfter: sourceFingerprint(source),
        finishedAt: new Date().toISOString(),
        executable: process.execPath,
        arguments: args,
        exitCode,
        layer:
          "Native PostgreSQL 17 loopback / synthetic subset / independent connections; not Supabase",
        before,
        after,
        codeUnchanged: JSON.stringify(before) === JSON.stringify(after),
      },
      null,
      2,
    ),
  );
  console.log("Evidence: " + base + ".run.json");
  process.exitCode = exitCode ?? 1;
});
