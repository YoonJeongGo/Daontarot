import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const execFileAsync = promisify(execFile);
const NODE_BIN = process.env.A11Y_TEST_NODE_BIN || "node";
const SCRIPT = path.resolve(process.cwd(), "scripts/a11y-changed.mjs");
const RAW = "not json";
const NOW = Date.parse("2026-08-01T00:00:00.000Z");

let dir: string;
let metricsFile: string;

const envFor = (id: number) => ({
  ...process.env,
  A11Y_METRICS_BATCH_FILE: path.join(dir, `batch-${id}.ndjson`),
  A11Y_METRICS_BATCH_QUARANTINE_FILE: path.join(dir, `q-${id}.ndjson`),
  A11Y_METRICS_HASH_INDEX_FILE: path.join(dir, `idx-${id}.json`),
  A11Y_METRICS_HASH_INDEX_RETENTION_DAYS: "5",
  A11Y_METRICS_QUARANTINE_METRICS_FILE: metricsFile,
  A11Y_METRICS_NOW: String(NOW),
  A11Y_METRICS_WEBHOOK_URL: "",
  // Age-based sweep is disabled by default in these tests; the pid-liveness
  // check is what must reclaim files from SIGKILLed writers.
  A11Y_METRICS_TMP_STALE_MS: "600000",
});

const seedBatch = (id: number) => writeFileSync(path.join(dir, `batch-${id}.ndjson`), `${RAW}\n`);

const runFlush = (id: number) => {
  seedBatch(id);
  return execFileAsync(NODE_BIN, [SCRIPT, "--flush-metrics"], {
    encoding: "utf8",
    env: envFor(id),
  });
};

/** Start a flush and SIGKILL it almost immediately (mid-run). */
const runFlushAndKill = (id: number, delayMs: number) => {
  seedBatch(id);
  const child = spawn(NODE_BIN, [SCRIPT, "--flush-metrics"], {
    env: envFor(id),
    stdio: "ignore",
  });
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => child.kill("SIGKILL"), delayMs);
    child.on("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
};

const tmpLeftovers = () =>
  readdirSync(path.dirname(metricsFile)).filter((f) =>
    f.startsWith(`${path.basename(metricsFile)}.tmp-`),
  );

const readMetrics = () => {
  const text = readFileSync(metricsFile, "utf8");
  expect(text.endsWith("\n")).toBe(true);
  expect(text.trimEnd().split("\n")).toHaveLength(1);
  return JSON.parse(text);
};

/** A temp file abandoned by a process that no longer exists. */
const orphanTmp = (pid: number) => {
  const p = `${metricsFile}.tmp-${pid}-orphan`;
  mkdirSync(path.dirname(metricsFile), { recursive: true });
  writeFileSync(p, '{"partial":');
  return p;
};

describe("quarantine 메트릭 — 프로세스 강제 종료 내성", () => {
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "a11y-qkill-"));
    metricsFile = path.join(dir, "shared", "qmetrics.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("죽은 프로세스가 남긴 tmp 파일은 다음 flush에서 정리된다", async () => {
    // 존재하지 않는 pid 로 만든 고아 tmp 파일들.
    orphanTmp(999_999);
    orphanTmp(999_998);
    expect(tmpLeftovers()).toHaveLength(2);

    await runFlush(0);

    expect(tmpLeftovers()).toEqual([]);
    expect(readMetrics()).toMatchObject({ scanned: 1, fresh: 1 });
  }, 60_000);

  it("살아있는 프로세스의 tmp 파일은 (아직 오래되지 않았다면) 지우지 않는다", async () => {
    const mine = orphanTmp(process.pid); // 이 테스트 프로세스는 살아있다
    await runFlush(0);
    expect(tmpLeftovers()).toEqual([path.basename(mine)]);
    readMetrics();
    rmSync(mine, { force: true });
  }, 60_000);

  it("동시 실행 중 일부를 SIGKILL 해도 tmp 잔존 없이 유효한 메트릭 하나만 남는다", async () => {
    const survivors = [0, 1, 2, 3].map((i) => runFlush(i));
    const killed = [10, 11, 12, 13].map((i, n) => runFlushAndKill(i, 5 + n * 3));
    await Promise.all([...survivors, ...killed]);

    // 살아남은 writer 가 마지막에 한 번 더 정리 + 발행.
    await runFlush(99);

    expect(tmpLeftovers()).toEqual([]);
    expect(readMetrics()).toMatchObject({
      policy: "requarantine",
      scanned: 1,
      fresh: 1,
      duplicates: 0,
    });
  }, 90_000);

  it("반복적인 강제 종료 라운드 후에도 파일이 깨지지 않는다", async () => {
    for (let round = 0; round < 3; round++) {
      await Promise.all([
        runFlush(round),
        runFlushAndKill(100 + round, 4),
        runFlushAndKill(200 + round, 8),
      ]);
      const m = readMetrics();
      expect(Number.isFinite(m.durationMs)).toBe(true);
      expect(m.durationMs).toBeGreaterThanOrEqual(0);
    }
    await runFlush(50);
    expect(tmpLeftovers()).toEqual([]);
  }, 90_000);

  it("오래된 tmp 파일은 pid 가 살아 있어도 age 기준으로 회수된다", async () => {
    const mine = orphanTmp(process.pid);
    seedBatch(0);
    await execFileAsync(NODE_BIN, [SCRIPT, "--flush-metrics"], {
      encoding: "utf8",
      env: { ...envFor(0), A11Y_METRICS_TMP_STALE_MS: "0" },
    });
    expect(tmpLeftovers()).toEqual([]);
    expect(readFileSync(metricsFile, "utf8").endsWith("\n")).toBe(true);
    void mine;
  }, 60_000);
});
