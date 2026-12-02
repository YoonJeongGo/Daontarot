import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  chmodSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const NODE_BIN = process.env.A11Y_TEST_NODE_BIN || "node";
const SCRIPT = path.resolve(process.cwd(), "scripts/a11y-changed.mjs");
const RAW = "not json";
const NOW = Date.parse("2026-08-02T00:00:00.000Z");
// chmod cannot deny directory writes on Windows or for a POSIX root process.
const injectPermissionDenial = process.platform === "win32" || process.getuid?.() === 0;

let dir: string;
let batchFile: string;
let quarantineFile: string;
let indexFile: string;
let metricsFile: string;
let fallbackFile: string;

function flush(env: Record<string, string> = {}) {
  writeFileSync(batchFile, `${RAW}\n`);
  return execFileSync(NODE_BIN, [SCRIPT, "--flush-metrics"], {
    encoding: "utf8",
    env: {
      ...process.env,
      A11Y_METRICS_BATCH_FILE: batchFile,
      A11Y_METRICS_BATCH_QUARANTINE_FILE: quarantineFile,
      A11Y_METRICS_HASH_INDEX_FILE: indexFile,
      A11Y_METRICS_HASH_INDEX_RETENTION_DAYS: "5",
      A11Y_METRICS_QUARANTINE_METRICS_FILE: metricsFile,
      A11Y_METRICS_QUARANTINE_METRICS_FALLBACK_FILE: fallbackFile,
      A11Y_METRICS_WRITE_RETRY_DELAY_MS: "1",
      A11Y_METRICS_NOW: String(NOW),
      A11Y_METRICS_WEBHOOK_URL: "",
      ...env,
    },
  });
}

const tmpLeftovers = (file: string) =>
  existsSync(path.dirname(file))
    ? readdirSync(path.dirname(file)).filter((f) => f.startsWith(`${path.basename(file)}.tmp-`))
    : [];

describe("quarantine 메트릭 — ENOSPC/EPERM/EROFS 안전 실패 및 재시도/폴백", () => {
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "a11y-qmetrics-enospc-"));
    batchFile = path.join(dir, "batch.ndjson");
    quarantineFile = path.join(dir, "batch.invalid.ndjson");
    indexFile = path.join(dir, "hashindex.json");
    metricsFile = path.join(dir, "out", "qmetrics.json");
    fallbackFile = path.join(dir, "fallback", "qmetrics.json");
  });
  afterEach(() => {
    try {
      chmodSync(path.join(dir, "ro"), 0o755);
    } catch {
      /* ignore */
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it("ENOSPC 는 재시도되고 여유가 생기면 성공한다", () => {
    const out = flush({
      A11Y_METRICS_WRITE_FAULT: "ENOSPC:2",
      A11Y_METRICS_WRITE_RETRIES: "3",
    });
    expect(out).toContain("attempt 1/4 failed (ENOSPC, retryable)");
    expect(out).toContain("attempt 2/4 failed (ENOSPC, retryable)");
    expect(out).toContain("write succeeded on attempt 3");
    expect(JSON.parse(readFileSync(metricsFile, "utf8"))).toMatchObject({
      scanned: 1,
      fresh: 1,
    });
    expect(existsSync(fallbackFile)).toBe(false);
    expect(tmpLeftovers(metricsFile)).toEqual([]);
  });

  it("ENOSPC 가 계속되면 재시도 소진 후 폴백 경로에 기록한다", () => {
    const out = flush({
      A11Y_METRICS_WRITE_FAULT: "ENOSPC",
      A11Y_METRICS_WRITE_RETRIES: "2",
    });
    expect(out).toContain("attempt 3/3 failed (ENOSPC");
    expect(out).toContain("quarantine metrics write failed:");
    expect(out).toContain(`quarantine metrics fallback write: ${fallbackFile}`);
    expect(existsSync(metricsFile)).toBe(false);
    expect(JSON.parse(readFileSync(fallbackFile, "utf8"))).toMatchObject({
      scanned: 1,
    });
    expect(tmpLeftovers(fallbackFile)).toEqual([]);
  });

  it("주 경로와 폴백이 모두 ENOSPC 여도 크래시 없이 경고만 남긴다", () => {
    const out = flush({
      A11Y_METRICS_WRITE_FAULT: "ENOSPC@fallback",
      A11Y_METRICS_WRITE_RETRIES: "1",
    });
    expect(out).toContain("[a11y-changed] quarantine metrics:");
    expect(out).toContain("quarantine metrics fallback write failed: ");
    expect(existsSync(metricsFile)).toBe(false);
    expect(existsSync(fallbackFile)).toBe(false);
  });

  it("EPERM/EROFS 는 재시도 없이 즉시 실패 처리된다", () => {
    for (const code of ["EPERM", "EROFS", "EACCES"]) {
      rmSync(indexFile, { force: true });
      rmSync(fallbackFile, { force: true });
      const out = flush({
        A11Y_METRICS_WRITE_FAULT: `${code}:9`,
        A11Y_METRICS_WRITE_RETRIES: "3",
      });
      expect(out).toContain(`attempt 1/4 failed (${code}, fatal)`);
      expect(out).not.toContain("attempt 2/4");
      // 폴백은 여전히 시도된다.
      expect(out).toContain("quarantine metrics fallback write: ");
      expect(existsSync(fallbackFile)).toBe(true);
    }
  });

  it("읽기 전용 디렉터리의 권한 오류 시 폴백으로 안전하게 기록한다", () => {
    const ro = path.join(dir, "ro");
    mkdirSync(ro, { recursive: true });
    chmodSync(ro, 0o500);
    metricsFile = path.join(ro, "qmetrics.json");
    const out = flush(injectPermissionDenial ? { A11Y_METRICS_WRITE_FAULT: "EACCES" } : {});
    expect(out).toContain("quarantine metrics write failed:");
    expect(existsSync(metricsFile)).toBe(false);
    expect(JSON.parse(readFileSync(fallbackFile, "utf8"))).toMatchObject({
      scanned: 1,
    });
    expect(tmpLeftovers(metricsFile)).toEqual([]);
  });

  it("폴백 경로 자체가 권한 없는 곳이면 두 번 경고 후 정상 종료한다", () => {
    const ro = path.join(dir, "ro");
    mkdirSync(ro, { recursive: true });
    chmodSync(ro, 0o500);
    metricsFile = path.join(ro, "qmetrics.json");
    fallbackFile = path.join(ro, "fallback.json");
    const out = flush(
      injectPermissionDenial ? { A11Y_METRICS_WRITE_FAULT: "EACCES@fallback" } : {},
    );
    expect(out).toContain("quarantine metrics write failed:");
    expect(out).toContain("quarantine metrics fallback write failed:");
    expect(out).toContain("scanned=1");
    expect(existsSync(metricsFile)).toBe(false);
    expect(existsSync(fallbackFile)).toBe(false);
  });

  it("폴백을 off 로 끄면 주 경로 실패만 경고하고 폴백 파일은 만들지 않는다", () => {
    const out = flush({
      A11Y_METRICS_WRITE_FAULT: "ENOSPC",
      A11Y_METRICS_WRITE_RETRIES: "0",
      A11Y_METRICS_QUARANTINE_METRICS_FALLBACK_FILE: "off",
    });
    expect(out).toContain("attempt 1/1 failed (ENOSPC");
    expect(out).toContain("quarantine metrics write failed:");
    expect(out).not.toContain("fallback write");
    expect(existsSync(fallbackFile)).toBe(false);
  });

  it("쓰기 실패는 종료 코드를 오염시키지 않고 로그 라인은 유지된다", () => {
    const out = flush({ A11Y_METRICS_WRITE_FAULT: "ENOSPC@fallback" });
    expect(out).toContain("[a11y-changed] quarantine metrics:");
    expect(out).toMatch(/durationMs=\d+/);
  });
});
