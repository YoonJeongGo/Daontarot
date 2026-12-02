import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const SCRIPT = path.resolve(process.cwd(), "scripts/a11y-changed.mjs");
const NODE_BIN = process.env.A11Y_TEST_NODE_BIN || process.execPath;
let dir: string;
let gitAttempt: string;
let probe: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "a11y-no-git-"));
  gitAttempt = path.join(dir, "git-attempted");
  probe = path.join(dir, "probe.cjs");
  // Record even caught Git calls: successful maintenance must not merely hide
  // missing-repository errors, it must never ask Git for selection metadata.
  writeFileSync(
    probe,
    `
    const cp = require("node:child_process");
    const fs = require("node:fs");
    const original = cp.execFileSync;
    cp.execFileSync = function (command, ...args) {
      if (command === "git") {
        fs.writeFileSync(${JSON.stringify(gitAttempt)}, "called");
        throw new Error("Git is unavailable in this source-only handoff");
      }
      return original.call(this, command, ...args);
    };
    require("node:module").syncBuiltinESMExports();
  `,
  );
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run(flags: string[], observeGit = true, overrides: NodeJS.ProcessEnv = {}) {
  return spawnSync(NODE_BIN, [...(observeGit ? ["--require", probe] : []), SCRIPT, ...flags], {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CEILING_DIRECTORIES: path.dirname(dir),
      A11Y_CACHE_DIR: path.join(dir, "cache"),
      A11Y_METRICS_BATCH_FILE: path.join(dir, "batch.ndjson"),
      A11Y_METRICS_BATCH_QUARANTINE_FILE: path.join(dir, "quarantine.ndjson"),
      A11Y_METRICS_HASH_INDEX_FILE: path.join(dir, "index.json"),
      A11Y_METRICS_QUARANTINE_METRICS_FILE: path.join(dir, "metrics.json"),
      A11Y_METRICS_QUARANTINE_METRICS_FALLBACK_FILE: "off",
      A11Y_METRICS_WEBHOOK_URL: "",
      ...overrides,
    },
  });
}

describe("a11y command Git requirements", () => {
  it.each([
    ["--flush-metrics"],
    ["--sweep-tmp"],
    ["--reprocess-quarantine"],
    ["--prune-quarantine"],
    ["--prune-hash-index"],
    ["--reprocess-quarantine", "--flush-metrics"],
  ])("maintenance %s runs without ever reading Git", (...flags) => {
    const result = run(flags);
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(existsSync(gitAttempt)).toBe(false);
    expect(result.stdout).not.toContain("selected suites:");
    expect(existsSync(path.join(dir, "cache", "_metrics.json"))).toBe(false);
  });

  it("changed-suite selection fails clearly in a source-only directory", () => {
    const result = run([], false);
    expect(existsSync(path.join(dir, ".git"))).toBe(false);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("cannot select changed suites");
    expect(result.stderr).toContain("Run from a Git checkout with valid HEAD/base history");
    expect(result.stdout).not.toContain("no relevant changes");
    expect(existsSync(path.join(dir, "cache"))).toBe(false);
  });

  it("a bad base ref fails instead of reporting no relevant changes", () => {
    writeFileSync(
      probe,
      `
      const cp = require("node:child_process");
      cp.execFileSync = function (command, args) {
        if (command !== "git") throw new Error("Unexpected subprocess");
        if (args[0] === "diff") throw new Error("Invalid base ref: missing-ref");
        if (args.includes("--is-inside-work-tree")) return "true";
        if (args.includes("--abbrev-ref")) return "main";
        return "0123456789012345678901234567890123456789";
      };
      require("node:module").syncBuiltinESMExports();
    `,
    );
    const result = run([], true, { A11Y_BASE_REF: "missing-ref" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("cannot select changed suites: Invalid base ref");
    expect(result.stdout).not.toContain("no relevant changes");
    expect(existsSync(path.join(dir, "cache"))).toBe(false);
  });
});
