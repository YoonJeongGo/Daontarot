import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const SCRIPT = path.resolve(process.cwd(), "scripts/a11y-changed.mjs");
const RAW = "not json";
const NOW = Date.parse("2026-08-01T00:00:00.000Z");

let dir: string;
let batchFile: string;
let quarantineFile: string;
let indexFile: string;

function flush(metricsFile: string | undefined, overrides: NodeJS.ProcessEnv = {}) {
  writeFileSync(batchFile, `${RAW}\n`);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    A11Y_METRICS_BATCH_FILE: batchFile,
    A11Y_METRICS_BATCH_QUARANTINE_FILE: quarantineFile,
    A11Y_METRICS_HASH_INDEX_FILE: indexFile,
    A11Y_METRICS_HASH_INDEX_RETENTION_DAYS: "5",
    A11Y_METRICS_NOW: String(NOW),
    A11Y_METRICS_WEBHOOK_URL: "",
    A11Y_METRICS_QUARANTINE_METRICS_FALLBACK_FILE: path.join(dir, "fallback.json"),
    ...overrides,
  };
  if (metricsFile === undefined) delete env.A11Y_METRICS_QUARANTINE_METRICS_FILE;
  else env.A11Y_METRICS_QUARANTINE_METRICS_FILE = metricsFile;
  return execFileSync("node", [SCRIPT, "--flush-metrics"], { encoding: "utf8", env });
}

const expectHealthyLog = (out: string) => {
  expect(out).toContain("[a11y-changed] quarantine metrics:");
  expect(out).toContain("scanned=1");
  expect(out).toContain("fresh=1");
  expect(out).toMatch(/durationMs=\d+/);
};

describe("quarantine 메트릭 파일 에러 처리", () => {
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "a11y-qmetrics-err-"));
    batchFile = path.join(dir, "batch.ndjson");
    quarantineFile = path.join(dir, "batch.invalid.ndjson");
    indexFile = path.join(dir, "hashindex.json");
  });
  afterEach(() => {
    try {
      chmodSync(path.join(dir, "ro"), 0o755);
    } catch {
      /* ignore */
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it("off 설정에서도 로그/카운터는 정상 기록되고 파일은 생성되지 않는다", () => {
    const out = flush("off");
    expectHealthyLog(out);
    expect(out).not.toContain("quarantine metrics write failed");
    expect(existsSync(`${quarantineFile}.qmetrics.json`)).toBe(false);
  });

  it("공백/대소문자 혼용 off 값도 비활성으로 처리된다", () => {
    for (const value of ["  off  ", "OFF", "None", "false", "0"]) {
      rmSync(indexFile, { force: true });
      rmSync(quarantineFile, { force: true });
      const out = flush(value);
      expectHealthyLog(out);
      expect(existsSync(`${quarantineFile}.qmetrics.json`)).toBe(false);
    }
  });

  it("빈 문자열이면 기본 경로로 폴백해 기록한다", () => {
    const out = flush("");
    expectHealthyLog(out);
    expect(existsSync(`${quarantineFile}.qmetrics.json`)).toBe(true);
  });

  it("경로가 디렉터리면 쓰기 실패를 로깅하고 계속 진행한다", () => {
    const asDir = path.join(dir, "metrics-dir");
    mkdirSync(asDir, { recursive: true });
    const out = flush(asDir);
    expectHealthyLog(out);
    expect(out).toContain("[a11y-changed] quarantine metrics write failed:");
  });

  it("쓰기 권한이 없는 디렉터리에서도 크래시하지 않는다", () => {
    const ro = path.join(dir, "ro");
    mkdirSync(ro, { recursive: true });
    chmodSync(ro, 0o500);
    // Windows chmod does not revoke directory write access, and root bypasses
    // POSIX permissions. Exercise the same failure path deterministically there.
    const out = flush(
      path.join(ro, "qmetrics.json"),
      process.platform === "win32" || process.getuid?.() === 0
        ? { A11Y_METRICS_WRITE_FAULT: "EACCES" }
        : {},
    );
    expectHealthyLog(out);
    expect(out).toContain("[a11y-changed] quarantine metrics write failed:");
    expect(existsSync(path.join(ro, "qmetrics.json"))).toBe(false);
  });

  it("존재하지 않는 중첩 경로는 디렉터리를 생성해 기록한다", () => {
    const nested = path.join(dir, "a", "b", "c", "qmetrics.json");
    const out = flush(nested);
    expectHealthyLog(out);
    expect(existsSync(nested)).toBe(true);
  });
});
