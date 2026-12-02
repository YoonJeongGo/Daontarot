import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

/** Node 바이너리 오버라이드: 버전 매트릭스 실행용 (A11Y_TEST_NODE_BIN). */
const NODE_BIN = process.env.A11Y_TEST_NODE_BIN || "node";
const SCRIPT = path.resolve(process.cwd(), "scripts/a11y-changed.mjs");
const RAW = "not json";

const rawHashOf = (raw: string) => createHash("sha256").update(raw, "utf8").digest("hex");
const entryKeyOf = (batchFile: string, lineNo: number, rawHash: string) =>
  createHash("sha256").update(`${batchFile}\u0000${lineNo}\u0000${rawHash}`, "utf8").digest("hex");

const DAY = 86_400_000;
const NOW = Date.parse("2026-08-01T00:00:00.000Z");

let dir: string;
let batchFile: string;
let quarantineFile: string;
let indexFile: string;
let metricsFile: string;

/** 다른 프로세스(=다른 시계)가 기록한 것처럼 인덱스를 심는다. */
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

function flush(opts: { retentionDays: string; policy?: string; now?: string }) {
  writeFileSync(batchFile, `${RAW}\n`);
  return execFileSync(NODE_BIN, [SCRIPT, "--flush-metrics"], {
    encoding: "utf8",
    env: {
      ...process.env,
      A11Y_METRICS_BATCH_FILE: batchFile,
      A11Y_METRICS_BATCH_QUARANTINE_FILE: quarantineFile,
      A11Y_METRICS_HASH_INDEX_FILE: indexFile,
      A11Y_METRICS_HASH_INDEX_RETENTION_DAYS: opts.retentionDays,
      A11Y_METRICS_HASH_INDEX_EXPIRY_POLICY: opts.policy ?? "requarantine",
      A11Y_METRICS_QUARANTINE_METRICS_FILE: metricsFile,
      A11Y_METRICS_NOW: opts.now ?? String(NOW),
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
  at: string;
};

const readMetrics = (): Metrics => JSON.parse(readFileSync(metricsFile, "utf8"));

/** 시계가 어긋나도 타이밍 값은 항상 유한하고 음수가 아니어야 한다. */
function expectSaneTimings(m: Metrics) {
  expect(Number.isFinite(m.durationMs)).toBe(true);
  expect(Number.isFinite(m.indexReadMs)).toBe(true);
  expect(m.durationMs).toBeGreaterThanOrEqual(0);
  expect(m.indexReadMs).toBeGreaterThanOrEqual(0);
  expect(m.durationMs).toBeLessThan(60_000);
  expect(m.indexReadMs).toBeLessThanOrEqual(m.durationMs + 5);
}

describe("clock drift 상황의 quarantine 타이밍/메트릭 일관성", () => {
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "a11y-drift-"));
    batchFile = path.join(dir, "batch.ndjson");
    quarantineFile = path.join(dir, "batch.invalid.ndjson");
    indexFile = path.join(dir, "hashindex.json");
    metricsFile = path.join(dir, "qmetrics.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("쓰기 프로세스 시계가 미래로 밀려도(ts > now) 만료로 오판하지 않는다", () => {
    seedIndex(new Date(NOW + 30 * DAY).toISOString());
    rmSync(quarantineFile, { force: true });

    const out = flush({ retentionDays: "5" });
    const m = readMetrics();

    expect(m.ttlExpired).toBe(0);
    expect(m.indexDropped).toBe(0);
    expect(m.duplicates).toBe(1);
    expect(m.fresh).toBe(0);
    expect(out).toContain("duplicates=1");
    expectSaneTimings(m);
  });

  it("읽기 프로세스 시계가 과거로 밀려도 판정과 타이밍이 안정적이다", () => {
    seedIndex(new Date(NOW - 1 * DAY).toISOString());
    rmSync(quarantineFile, { force: true });

    // now 가 기록 시점보다 10일 이전으로 어긋난 경우
    const m1 = (() => {
      flush({ retentionDays: "5", now: String(NOW - 10 * DAY) });
      return readMetrics();
    })();

    expect(m1.ttlExpired).toBe(0);
    expect(m1.duplicates).toBe(1);
    expectSaneTimings(m1);
  });

  it("ts 가 깨졌거나(NaN) 비정상 타입이어도 타이밍/카운터가 일관된다", () => {
    const rawHash = rawHashOf(RAW);
    writeFileSync(
      indexFile,
      JSON.stringify({
        version: 1,
        updatedAt: "not-a-date",
        records: [
          { rawHash, entryKey: entryKeyOf(batchFile, 1, rawHash), ts: "🕒" },
          { rawHash: rawHashOf("other"), entryKey: "k2", ts: 12345 },
        ],
      }),
    );
    rmSync(quarantineFile, { force: true });

    const m = readMetrics.bind(null);
    flush({ retentionDays: "5" });
    const metrics = m();

    // 파싱 불가 ts 는 만료로 취급하지 않고 보존한다.
    expect(metrics.indexDropped).toBe(0);
    expect(metrics.duplicates).toBe(1);
    expect(metrics.ttlExpired).toBe(0);
    expectSaneTimings(metrics);
  });

  it("A11Y_METRICS_NOW 가 비정상 값이면 실시간 시계로 폴백하고 측정이 유지된다", () => {
    seedIndex(new Date(Date.now() - 1 * DAY).toISOString());
    rmSync(quarantineFile, { force: true });

    flush({ retentionDays: "5", now: "clock-broken" });
    const metrics = readMetrics();

    expect(metrics.duplicates).toBe(1);
    expect(metrics.ttlExpired).toBe(0);
    expect(Date.parse(metrics.at)).not.toBeNaN();
    expectSaneTimings(metrics);
  });

  it("시계가 크게 앞뒤로 튀어도 연속 실행 간 durationMs 가 음수가 되지 않는다", () => {
    const clocks = [
      String(NOW),
      String(NOW + 365 * DAY),
      String(NOW - 365 * DAY),
      "0",
      String(NOW),
    ];
    for (const now of clocks) {
      rmSync(quarantineFile, { force: true });
      rmSync(indexFile, { force: true });
      rmSync(metricsFile, { force: true });
      flush({ retentionDays: "5", now });
      expect(existsSync(metricsFile)).toBe(true);
      const metrics = readMetrics();
      expect(metrics.fresh).toBe(1);
      expectSaneTimings(metrics);
    }
  });

  it("드리프트가 있어도 만료 임계 초과 기록은 정상적으로 재격리된다", () => {
    seedIndex(new Date(NOW - 10 * DAY).toISOString());
    rmSync(quarantineFile, { force: true });

    const out = flush({ retentionDays: "5" });
    const metrics = readMetrics();

    expect(metrics.indexDropped).toBe(1);
    expect(metrics.ttlExpired).toBe(1);
    expect(metrics.fresh).toBe(1);
    expect(out).toContain("ttlExpired=1");
    expectSaneTimings(metrics);
  });
});
