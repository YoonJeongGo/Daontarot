// @vitest-environment node
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { auditUrlDependencies } from "../../scripts/audit-url-deps.mjs";
const directories: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});
const URL = "https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz";
const INTEGRITY =
  "sha512-oLDq3jw7AcLqKWH2AhCpVTZl8mf6X2YReP+Neh0SJUzV/BdZYjth94tG5toiMB1PPrYtxOCfaoUCkvtuH+3AJA==";
function lockFixture() {
  return {
    lockfileVersion: 3,
    workspaces: { "": { dependencies: { xlsx: URL } } },
    packages: { xlsx: [`xlsx@${URL}`, {}, INTEGRITY] },
  };
}
function fixture(version = "0.20.3") {
  const directory = mkdtempSync(join(tmpdir(), "url-audit-"));
  directories.push(directory);
  mkdirSync(join(directory, "node_modules/xlsx"), { recursive: true });
  writeFileSync(join(directory, "package.json"), JSON.stringify({ dependencies: { xlsx: URL } }));
  writeFileSync(join(directory, "bun.lock"), JSON.stringify(lockFixture()));
  writeFileSync(
    join(directory, "node_modules/xlsx/package.json"),
    JSON.stringify({ name: "xlsx", version }),
  );
  return directory;
}
describe("tarball URL audit coverage", () => {
  it("rejects an old vulnerable lock paired with a newer installed version before registry lookup", async () => {
    const directory = fixture("0.20.3");
    const url = "https://registry.npmjs.org/xlsx/-/xlsx-0.18.5.tgz";
    writeFileSync(join(directory, "package.json"), JSON.stringify({ dependencies: { xlsx: url } }));
    writeFileSync(
      join(directory, "bun.lock"),
      JSON.stringify({
        lockfileVersion: 3,
        workspaces: { "": { dependencies: { xlsx: url } } },
        packages: { xlsx: [`xlsx@${url}`, {}, "sha512-old"] },
      }),
    );
    const fetch = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetch);
    await expect(auditUrlDependencies(directory)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    const preload = join(directory, "fake-native-audit.cjs");
    writeFileSync(
      preload,
      `require('node:child_process').spawnSync=()=>({status:0,stdout:'{}',stderr:''});global.fetch=async()=>({ok:true,json:async()=>({})});`,
    );
    const cli = spawnSync(
      process.execPath,
      ["--require", preload, resolve("scripts/audit-deps.mjs")],
      {
        cwd: directory,
        encoding: "utf8",
        env: { ...process.env, AUDIT_SOFT_FAIL: "false", AUDIT_LEVEL: "high", AUDIT_ALLOWLIST: "" },
      },
    );
    expect(cli.status).toBe(1);
    expect(cli.stderr).toContain("INCOMPLETE");
    expect(cli.stdout).not.toContain("audit PASS");
  });
  it("queries the verified artifact version and preserves new registry findings", async () => {
    const finding = {
      xlsx: [
        {
          id: 123,
          severity: "high",
          title: "synthetic future advisory",
          vulnerable_versions: "<0.21",
        },
      ],
    };
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(finding)));
    vi.stubGlobal("fetch", fetch);
    const result = await auditUrlDependencies(fixture());
    expect(result.report).toEqual(finding);
    expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({ xlsx: ["0.20.3"] });
    expect(fetch.mock.calls[0]![0]).toBe(
      "https://registry.npmjs.org/-/npm/v1/security/advisories/bulk",
    );
  });
  it("accepts an explicitly audited fixed version", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}")));
    expect(await auditUrlDependencies(fixture("0.20.3"))).toEqual({
      report: {},
      packages: ["xlsx@0.20.3"],
    });
  });
  it("fails closed when registry coverage cannot be checked", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("unavailable", { status: 503 })));
    await expect(auditUrlDependencies(fixture())).rejects.toThrow("HTTP 503");
  });
  it("refuses to silently omit nested URL dependencies", async () => {
    const directory = fixture();
    writeFileSync(
      join(directory, "bun.lock"),
      '{"packages":{"parent/xlsx":["xlsx@https://example.invalid/xlsx.tgz",{},"sha512-test"]}}',
    );
    await expect(auditUrlDependencies(directory)).rejects.toThrow("transitive");
  });
  it.each(["url", "integrity", "workspace", "missing entry", "unknown lock version"])(
    "fails before network on a %s lock mismatch",
    async (field) => {
      const directory = fixture();
      const lock = lockFixture();
      if (field === "url") lock.packages.xlsx[0] = "xlsx@https://example.invalid/old.tgz";
      if (field === "integrity") lock.packages.xlsx[2] = "sha512-wrong";
      if (field === "workspace")
        lock.workspaces[""].dependencies.xlsx = "https://example.invalid/old.tgz";
      if (field === "missing entry") lock.packages = { xlsx: [] };
      if (field === "unknown lock version") lock.lockfileVersion = 99;
      writeFileSync(join(directory, "bun.lock"), JSON.stringify(lock));
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      await expect(auditUrlDependencies(directory)).rejects.toThrow();
      expect(fetch).not.toHaveBeenCalled();
    },
  );
  it.each(["0.18.5", "0.20.4", "invalid"])(
    "rejects installed version %s that is not the frozen artifact version",
    async (version) => {
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      await expect(auditUrlDependencies(fixture(version))).rejects.toThrow("does not match");
      expect(fetch).not.toHaveBeenCalled();
    },
  );
  it("handles Bun JSONC comments/trailing commas without changing quoted URL-like text", async () => {
    const directory = fixture();
    const text = JSON.stringify({ ...lockFixture(), description: 'literal /* comment */ // ",}"' });
    writeFileSync(
      join(directory, "bun.lock"),
      "// Bun lock fixture\n" + text.slice(0, -1) + ", /* final comma */ }",
    );
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}")));
    expect((await auditUrlDependencies(directory)).packages).toEqual(["xlsx@0.20.3"]);
  });
  it("verifies the active lock and installed metadata against the registered artifact with registry IO mocked", async () => {
    const before = readFileSync("bun.lock", "utf8");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}")));
    expect((await auditUrlDependencies()).packages).toEqual(["xlsx@0.20.3"]);
    expect(readFileSync("bun.lock", "utf8")).toBe(before);
  });
});
