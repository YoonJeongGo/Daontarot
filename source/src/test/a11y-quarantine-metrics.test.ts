import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

const SCRIPT = path.resolve(process.cwd(), "scripts/a11y-changed.mjs");
const RAW = "not json";

const rawHashOf = (raw: string) => createHash("sha256").update(raw, "utf8").digest("hex");
const entryKeyOf = (batchFile: string, lineNo: number | string, rawHash: string) =>
  createHash("sha256").update(`${batchFile}\u0000${lineNo}\u0000${rawHash}`, "utf8").digest("hex");

let dir: string;
let batchFile: string;
let quarantineFile: string;
let indexFile: string;
let metricsFile: string;

const DAY = 86_400_000;
const NOW = Date.parse("2026-07-30T00:00:00.000Z");
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString();

function seedIndex(ts: string) {
  const rawHash = rawHashOf(RAW);
  writeFileSync(
    indexFile,
    JSON.stringify({
      version: 1,
      updatedAt: ts,
      records: [{ rawHash, entryKey: entryKeyOf(batchFile, 1, rawHash), ts }],
    }),
  );
}

function flush(opts: { retentionDays: string; policy?: string; now?: number }) {
  writeFileSync(batchFile, `${RAW}\n`);
  return execFileSync("node", [SCRIPT, "--flush-metrics"], {
    encoding: "utf8",
    env: {
      ...process.env,
      A11Y_METRICS_BATCH_FILE: batchFile,
      A11Y_METRICS_BATCH_QUARANTINE_FILE: quarantineFile,
      A11Y_METRICS_HASH_INDEX_FILE: indexFile,
      A11Y_METRICS_HASH_INDEX_RETENTION_DAYS: opts.retentionDays,
      A11Y_METRICS_HASH_INDEX_EXPIRY_POLICY: opts.policy ?? "requarantine",
      A11Y_METRICS_QUARANTINE_METRICS_FILE: metricsFile,
      A11Y_METRICS_NOW: String(opts.now ?? NOW),
      A11Y_METRICS_WEBHOOK_URL: "",
    },
  });
}

type Metrics = {
  policy: string;
  scanned: number;
  fresh: number;
  duplicates: number;
  ttlExpired: number;
  recovered: number;
  stillInvalid: number;
  indexDropped: number;
  indexRecords: number;
  indexReadMs: number;
  durationMs: number;
};

const readMetrics = (): Metrics => JSON.parse(readFileSync(metricsFile, "utf8"));

function expectTimings(m: Metrics) {
  expect(Number.isFinite(m.durationMs)).toBe(true);
  expect(m.durationMs).toBeGreaterThanOrEqual(0);
  expect(m.durationMs).toBeLessThan(10_000);
  expect(Number.isFinite(m.indexReadMs)).toBe(true);
  expect(m.indexReadMs).toBeGreaterThanOrEqual(0);
  expect(m.indexReadMs).toBeLessThanOrEqual(m.durationMs + 5);
}

describe("quarantine 로깅/메트릭 (캐시 워밍업 후 TTL 경계)", () => {
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "a11y-qmetrics-"));
    batchFile = path.join(dir, "batch.ndjson");
    quarantineFile = path.join(dir, "batch.invalid.ndjson");
    indexFile = path.join(dir, "hashindex.json");
    metricsFile = path.join(dir, "qmetrics.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("워밍업(최초 격리) 시 fresh 카운터와 타이밍이 기록된다", () => {
    const out = flush({ retentionDays: "5" });

    expect(out).toContain("[a11y-changed] quarantine metrics:");
    expect(out).toContain("fresh=1");
    expect(out).toContain("duplicates=0");
    expect(existsSync(metricsFile)).toBe(true);

    const m = readMetrics();
    expect(m).toMatchObject({
      policy: "requarantine",
      scanned: 1,
      fresh: 1,
      duplicates: 0,
      ttlExpired: 0,
      recovered: 0,
      stillInvalid: 0,
      indexDropped: 0,
    });
    expectTimings(m);
  });

  it("워밍업 후 미만료 재실행은 duplicates 카운터만 증가한다", () => {
    flush({ retentionDays: "5" });
    // 격리 NDJSON 로테이션 시뮬레이션: 해시 인덱스만 남긴다.
    rmSync(quarantineFile, { force: true });

    const out = flush({ retentionDays: "5", now: NOW + DAY });
    expect(out).toContain("skipped duplicate");

    const m = readMetrics();
    expect(m).toMatchObject({
      scanned: 1,
      fresh: 0,
      duplicates: 1,
      ttlExpired: 0,
      indexDropped: 0,
    });
    expect(m.indexRecords).toBe(1);
    expectTimings(m);
  });

  it("TTL 경계 직전(cutoff+1ms)은 만료로 집계되지 않는다", () => {
    seedIndex(at(5 * DAY - 1));
    const out = flush({ retentionDays: "5" });

    expect(out).toContain("skipped duplicate");
    const m = readMetrics();
    expect(m).toMatchObject({ duplicates: 1, ttlExpired: 0, indexDropped: 0, fresh: 0 });
    expectTimings(m);
  });

  it("정확한 만료 시점(ts === cutoff)도 만료로 집계되지 않는다", () => {
    seedIndex(at(5 * DAY));
    flush({ retentionDays: "5" });

    const m = readMetrics();
    expect(m).toMatchObject({ duplicates: 1, ttlExpired: 0, indexDropped: 0 });
  });

  it("TTL 경계 직후(cutoff-1ms)는 indexDropped/ttlExpired/fresh가 함께 기록된다", () => {
    seedIndex(at(5 * DAY + 1));
    const out = flush({ retentionDays: "5" });

    expect(out).toContain("dropped 1 record(s) older than 5d");
    expect(out).toContain("re-quarantined (requarantine policy)");
    expect(out).toContain("ttlExpired=1");

    const m = readMetrics();
    expect(m).toMatchObject({
      policy: "requarantine",
      scanned: 1,
      fresh: 1,
      duplicates: 0,
      ttlExpired: 1,
      recovered: 0,
      indexDropped: 1,
      indexRecords: 0,
    });
    expectTimings(m);
  });

  it("revalidate 정책에서 만료 후 여전히 무효면 stillInvalid가 집계된다", () => {
    seedIndex(at(10 * DAY));
    const out = flush({ retentionDays: "5", policy: "revalidate" });

    expect(out).toContain("still-invalid (revalidate)");
    const m = readMetrics();
    expect(m).toMatchObject({
      policy: "revalidate",
      ttlExpired: 1,
      stillInvalid: 1,
      recovered: 0,
      fresh: 1,
      indexDropped: 1,
    });
    expectTimings(m);
  });

  it("메트릭 파일 기록을 off로 끌 수 있고 로그 라인은 유지된다", () => {
    writeFileSync(batchFile, `${RAW}\n`);
    const out = execFileSync("node", [SCRIPT, "--flush-metrics"], {
      encoding: "utf8",
      env: {
        ...process.env,
        A11Y_METRICS_BATCH_FILE: batchFile,
        A11Y_METRICS_BATCH_QUARANTINE_FILE: quarantineFile,
        A11Y_METRICS_HASH_INDEX_FILE: indexFile,
        A11Y_METRICS_HASH_INDEX_RETENTION_DAYS: "5",
        A11Y_METRICS_QUARANTINE_METRICS_FILE: "off",
        A11Y_METRICS_NOW: String(NOW),
        A11Y_METRICS_WEBHOOK_URL: "",
      },
    });

    expect(out).toContain("[a11y-changed] quarantine metrics:");
    expect(existsSync(metricsFile)).toBe(false);
  });
});
