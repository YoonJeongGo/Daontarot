// @vitest-environment node
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
function run(
  report: unknown,
  options: { status?: number; error?: string; env?: Record<string, string>; raw?: string } = {},
) {
  const directory = mkdtempSync(join(tmpdir(), "daon-audit-test-"));
  directories.push(directory);
  const preload = join(directory, "fake-audit.cjs");
  const observed = join(directory, "observed.json");
  writeFileSync(join(directory, "bun.lock"), "{}");
  writeFileSync(join(directory, "package.json"), '{"private":true}');
  writeFileSync(
    preload,
    `const cp=require('node:child_process');const fs=require('node:fs');
    cp.spawnSync=(command,args,options)=>{fs.writeFileSync(process.env.AUDIT_TEST_OBSERVED,JSON.stringify({command,args,shell:options.shell??false}));
    const fixture=JSON.parse(process.env.AUDIT_TEST_FIXTURE); if(fixture.error)fixture.error=new Error(fixture.error);return fixture;};`,
  );
  const env = {
    ...process.env,
    AUDIT_LEVEL: "high",
    AUDIT_ALLOWLIST: "",
    AUDIT_SOFT_FAIL: "false",
    AUDIT_FAIL_ON_ERROR: "true",
    BUN_EXECUTABLE: "bun",
    AUDIT_TEST_OBSERVED: observed,
    AUDIT_TEST_FIXTURE: JSON.stringify({
      status: options.status ?? 0,
      stdout: options.raw ?? JSON.stringify(report),
      stderr: "",
      error: options.error,
    }),
    ...options.env,
  };
  const result = spawnSync(
    process.execPath,
    ["--require", preload, resolve("scripts/audit-deps.mjs")],
    { cwd: directory, encoding: "utf8", env },
  );
  let call: { command: string; args: string[]; shell: boolean } | null = null;
  try {
    call = JSON.parse(readFileSync(observed, "utf8"));
  } catch {
    /* Invalid flags fail before invoking the audit. */
  }
  return { ...result, call };
}
const high = {
  demo: [
    {
      id: 123,
      title: "Synthetic high finding",
      severity: "high",
      url: "https://github.com/advisories/GHSA-test-only",
      vulnerable_versions: "<2",
    },
  ],
};

describe("Bun lockfile audit process contract", () => {
  it("runs the actual Bun binary without a shell and accepts an empty successful report", () => {
    const result = run({});
    expect(result.status).toBe(0);
    expect(result.call).toEqual({
      command: "bun",
      args: ["audit", "--json", "--audit-level=high"],
      shell: false,
    });
  });
  it("preserves high-severity failures from Bun's package-to-advisories JSON", () => {
    const result = run(high, { status: 1 });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Synthetic high finding");
  });
  it("uses the explicit native Windows executable path without cmd.exe quoting", () => {
    const result = run({}, { env: { BUN_EXECUTABLE: "C:\\Program Files\\Bun\\bun.exe" } });
    expect(result.call?.command).toBe("C:\\Program Files\\Bun\\bun.exe");
    expect(result.call?.shell).toBe(false);
  });
  it("finds Bun from its npm_execpath when invoked through bun run", () => {
    const result = run({}, { env: { BUN_EXECUTABLE: "", npm_execpath: "C:\\Tools\\bun.exe" } });
    expect(result.call?.command).toBe("C:\\Tools\\bun.exe");
  });
  it("fails when the audit process cannot run", () => {
    expect(run({}, { error: "ENOENT synthetic" }).status).toBe(1);
    expect(
      run({}, { error: "ENOENT synthetic", env: { AUDIT_FAIL_ON_ERROR: "false" } }).status,
    ).toBe(1);
  });
  it.each([
    "not JSON",
    '{"error":"registry unavailable"}',
    '{"demo":{"severity":"high"}}',
    '{"demo":[{"severity":"unknown"}]}',
  ])("does not turn an invalid audit report into success: %s", (raw) => {
    expect(run({}, { raw, status: 1 }).status).toBe(1);
  });
  it("rejects nonzero exit with an empty report", () => {
    expect(run({}, { status: 1 }).status).toBe(1);
  });
  it("filters by threshold without silently dropping high findings", () => {
    expect(run(high, { env: { AUDIT_LEVEL: "critical" } }).status).toBe(0);
    expect(run(high, { status: 1, env: { AUDIT_LEVEL: "moderate" } }).status).toBe(1);
  });
  it.each(["demo", "123", "GHSA-test-only"])(
    "supports an explicit package/advisory allowlist entry %s",
    (entry) => {
      const result = run(high, { status: 1, env: { AUDIT_ALLOWLIST: entry } });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("allowlisted");
    },
  );
  it("soft-fail is explicit and still reports findings and audit failure", () => {
    expect(run(high, { status: 1, env: { AUDIT_SOFT_FAIL: "true" } }).status).toBe(0);
    const unavailable = run({}, { error: "synthetic offline", env: { AUDIT_SOFT_FAIL: "true" } });
    expect(unavailable.status).toBe(0);
    expect(unavailable.stderr).toContain("INCOMPLETE");
  });
  it("rejects invalid severity before spawning", () => {
    const result = run({}, { env: { AUDIT_LEVEL: "anything" } });
    expect(result.status).toBe(2);
    expect(result.call).toBeNull();
  });
});
