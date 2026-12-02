import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const execFileAsync = promisify(execFile);
/** Node 바이너리 오버라이드: 버전 매트릭스 실행용 (A11Y_TEST_NODE_BIN). */
const NODE_BIN = process.env.A11Y_TEST_NODE_BIN || "node";
const SCRIPT = path.resolve(process.cwd(), "scripts/a11y-changed.mjs");
const RAW = "not json";
const NOW = Date.parse("2026-08-01T00:00:00.000Z");

let dir: string;
let metricsFile: string;

const runFlush = (id: number) => {
  const batchFile = path.join(dir, `batch-${id}.ndjson`);
  writeFileSync(batchFile, `${RAW}\n`);
  return execFileAsync(NODE_BIN, [SCRIPT, "--flush-metrics"], {
    encoding: "utf8",
    env: {
      ...process.env,
      A11Y_METRICS_BATCH_FILE: batchFile,
      A11Y_METRICS_BATCH_QUARANTINE_FILE: path.join(dir, `q-${id}.ndjson`),
      A11Y_METRICS_HASH_INDEX_FILE: path.join(dir, `idx-${id}.json`),
      A11Y_METRICS_HASH_INDEX_RETENTION_DAYS: "5",
      // Every worker targets the SAME metrics file on purpose.
      A11Y_METRICS_QUARANTINE_METRICS_FILE: metricsFile,
      A11Y_METRICS_NOW: String(NOW),
      A11Y_METRICS_WEBHOOK_URL: "",
    },
  });
};

const readMetrics = () => {
  const text = readFileSync(metricsFile, "utf8");
  // Must be exactly one complete JSON document + trailing newline —
  // never two interleaved/torn payloads.
  expect(text.endsWith("\n")).toBe(true);
  expect(text.trimEnd().split("\n")).toHaveLength(1);
  return JSON.parse(text);
};

describe("quarantine 메트릭 파일 동시 기록", () => {
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "a11y-qconc-"));
    metricsFile = path.join(dir, "shared", "qmetrics.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("동시에 8개 프로세스가 써도 파일이 깨지지 않고 유효한 JSON 하나만 남는다", async () => {
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => runFlush(i)));
    for (const r of results) {
      expect(r.stdout).toContain("[a11y-changed] quarantine metrics:");
    }

    const m = readMetrics();
    expect(m).toMatchObject({
      policy: "requarantine",
      scanned: 1,
      fresh: 1,
      duplicates: 0,
      ttlExpired: 0,
    });
    expect(typeof m.at).toBe("string");
    expect(Number.isFinite(m.durationMs)).toBe(true);
  }, 60_000);

  it("반복 동시 실행 후에도 임시 파일이 남지 않는다", async () => {
    for (let round = 0; round < 3; round++) {
      await Promise.all(Array.from({ length: 4 }, (_, i) => runFlush(i)));
      readMetrics();
    }
    const leftovers = readdirSync(path.dirname(metricsFile)).filter((f) => f.includes(".tmp-"));
    expect(leftovers).toEqual([]);
  }, 60_000);

  it("연속 덮어쓰기에서도 마지막 기록이 온전히 읽힌다", async () => {
    await Promise.all(Array.from({ length: 6 }, (_, i) => runFlush(i)));
    const first = readMetrics();
    await runFlush(99);
    const second = readMetrics();
    expect(second.scanned).toBe(first.scanned);
    expect(Object.keys(second).sort()).toEqual(Object.keys(first).sort());
  }, 60_000);
});
