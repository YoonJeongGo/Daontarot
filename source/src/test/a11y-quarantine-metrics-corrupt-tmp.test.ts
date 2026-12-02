import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  existsSync,
  statSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const NODE_BIN = process.env.A11Y_TEST_NODE_BIN || "node";
const SCRIPT = path.resolve(process.cwd(), "scripts/a11y-changed.mjs");
const RAW = "not json";
const NOW = Date.parse("2026-08-02T00:00:00.000Z");
const DEAD_PID = 999_999;

let dir: string;
let metricsFile: string;

function flush(id = 0, env: Record<string, string> = {}) {
  const batchFile = path.join(dir, `batch-${id}.ndjson`);
  writeFileSync(batchFile, `${RAW}\n`);
  return execFileSync(NODE_BIN, [SCRIPT, "--flush-metrics"], {
    encoding: "utf8",
    env: {
      ...process.env,
      A11Y_METRICS_BATCH_FILE: batchFile,
      A11Y_METRICS_BATCH_QUARANTINE_FILE: path.join(dir, `q-${id}.ndjson`),
      A11Y_METRICS_HASH_INDEX_FILE: path.join(dir, `idx-${id}.json`),
      A11Y_METRICS_HASH_INDEX_RETENTION_DAYS: "5",
      A11Y_METRICS_QUARANTINE_METRICS_FILE: metricsFile,
      A11Y_METRICS_NOW: String(NOW),
      A11Y_METRICS_WEBHOOK_URL: "",
      A11Y_METRICS_TMP_STALE_MS: "600000",
      ...env,
    },
  });
}

const tmpDirOf = () => path.dirname(metricsFile);
const tmpLeftovers = () =>
  existsSync(tmpDirOf())
    ? readdirSync(tmpDirOf()).filter((f) => f.startsWith(`${path.basename(metricsFile)}.tmp-`))
    : [];

/** Create a partially-written temp file as a killed writer would leave it. */
function makeTmp(suffix: string, content: string | Buffer) {
  mkdirSync(tmpDirOf(), { recursive: true });
  const p = `${metricsFile}.tmp-${suffix}`;
  writeFileSync(p, content);
  return p;
}

const readMetrics = () => {
  const text = readFileSync(metricsFile, "utf8");
  expect(text.endsWith("\n")).toBe(true);
  expect(text.trimEnd().split("\n")).toHaveLength(1);
  return JSON.parse(text);
};

describe("quarantine 메트릭 — 부분 기록/손상된 .tmp 파일 복구", () => {
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "a11y-qcorrupt-"));
    metricsFile = path.join(dir, "out", "qmetrics.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("잘린 JSON tmp 파일은 절대 최종 산출물로 승격되지 않는다", () => {
    makeTmp(`${DEAD_PID}-truncated`, '{"scanned": 1, "fresh":');
    flush();
    const m = readMetrics();
    expect(m).toMatchObject({ scanned: 1, fresh: 1, policy: "requarantine" });
    expect(tmpLeftovers()).toEqual([]);
  }, 60_000);

  it("빈(0바이트) tmp 파일과 바이너리 쓰레기 tmp 파일 모두 정리된다", () => {
    makeTmp(`${DEAD_PID}-empty`, "");
    makeTmp(`${DEAD_PID}-binary`, Buffer.from([0x00, 0xff, 0x00, 0xfe, 0x7f]));
    makeTmp(`${DEAD_PID}-halfline`, '{"scanned":1}\n{"scan');
    expect(tmpLeftovers()).toHaveLength(3);
    flush();
    expect(tmpLeftovers()).toEqual([]);
    expect(readMetrics().scanned).toBe(1);
  }, 60_000);

  it("pid 를 알 수 없는(손상된 이름) tmp 파일도 회수된다", () => {
    makeTmp("garbage-name", "{{{ not json");
    makeTmp("-", "");
    flush();
    expect(tmpLeftovers()).toEqual([]);
    expect(readMetrics().scanned).toBe(1);
  }, 60_000);

  it("이미 손상된 최종 메트릭 파일은 유효한 내용으로 원자적 교체된다", () => {
    mkdirSync(tmpDirOf(), { recursive: true });
    writeFileSync(metricsFile, '{"scanned": 99, "trunc');
    makeTmp(`${DEAD_PID}-a`, '{"partial"');
    flush();
    const m = readMetrics();
    expect(m.scanned).toBe(1);
    expect(m.at).toBe(new Date(NOW).toISOString());
    expect(tmpLeftovers()).toEqual([]);
  }, 60_000);

  it("살아있는 pid 의 손상된 tmp 는 보존되지만 출력에는 영향이 없다", () => {
    const mine = makeTmp(`${process.pid}-inflight`, '{"partial":');
    flush();
    expect(tmpLeftovers()).toEqual([path.basename(mine)]);
    expect(readMetrics()).toMatchObject({ scanned: 1, fresh: 1 });
    // 오래된 것으로 간주되면(age 기준) 다음 실행에서 회수된다.
    flush(1, { A11Y_METRICS_TMP_STALE_MS: "0" });
    expect(tmpLeftovers()).toEqual([]);
    expect(readMetrics().scanned).toBe(1);
  }, 60_000);

  it("오래된 손상 tmp 파일은 mtime 기준으로도 회수된다", () => {
    const old = makeTmp(`${process.pid}-stale`, "corrupt");
    const past = (NOW - 3_600_000) / 1000;
    utimesSync(old, past, past);
    flush(0, { A11Y_METRICS_TMP_STALE_MS: "1000" });
    expect(tmpLeftovers()).toEqual([]);
    expect(readMetrics().scanned).toBe(1);
  }, 60_000);

  it("tmp 이름을 가진 디렉터리가 있어도 크래시 없이 유효한 메트릭을 남긴다", () => {
    mkdirSync(`${metricsFile}.tmp-${DEAD_PID}-dir`, { recursive: true });
    writeFileSync(`${metricsFile}.tmp-${DEAD_PID}-dir/inner`, "x");
    const out = flush();
    expect(out).toContain("[a11y-changed] quarantine metrics:");
    expect(readMetrics().scanned).toBe(1);
  }, 60_000);

  it("다른 타깃의 tmp 파일과 무관한 파일은 건드리지 않는다", () => {
    mkdirSync(tmpDirOf(), { recursive: true });
    const other = path.join(tmpDirOf(), `other.json.tmp-${DEAD_PID}-x`);
    const unrelated = path.join(tmpDirOf(), "keep-me.json");
    writeFileSync(other, "corrupt");
    writeFileSync(unrelated, "keep");
    flush();
    expect(existsSync(other)).toBe(true);
    expect(readFileSync(unrelated, "utf8")).toBe("keep");
    expect(tmpLeftovers()).toEqual([]);
  }, 60_000);

  it("손상 tmp 가 다수 쌓여도 반복 실행 후 유효 파일 하나만 남는다", () => {
    for (let i = 0; i < 25; i++) makeTmp(`${DEAD_PID}-${i}`, '{"broken');
    expect(tmpLeftovers()).toHaveLength(25);
    flush(0);
    flush(1);
    expect(tmpLeftovers()).toEqual([]);
    const m = readMetrics();
    expect(Number.isFinite(m.durationMs)).toBe(true);
    expect(statSync(metricsFile).size).toBeGreaterThan(0);
  }, 90_000);
});
