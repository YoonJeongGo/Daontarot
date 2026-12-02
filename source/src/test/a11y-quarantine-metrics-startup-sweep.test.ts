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
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const NODE_BIN = process.env.A11Y_TEST_NODE_BIN || "node";
const SCRIPT = path.resolve(process.cwd(), "scripts/a11y-changed.mjs");
const NOW = Date.parse("2026-08-02T00:00:00.000Z");
const DEAD_PID = 999_999;

let dir: string;
let metricsFile: string;
let fallbackFile: string;

function baseEnv(extra: Record<string, string> = {}) {
  return {
    ...process.env,
    A11Y_METRICS_QUARANTINE_METRICS_FILE: metricsFile,
    A11Y_METRICS_QUARANTINE_METRICS_FALLBACK_FILE: fallbackFile,
    A11Y_METRICS_NOW: String(NOW),
    A11Y_METRICS_WEBHOOK_URL: "",
    A11Y_METRICS_TMP_STALE_MS: "600000",
    ...extra,
  };
}

/** Startup-only cleanup pass, no metrics written. */
function sweepOnly(extra: Record<string, string> = {}) {
  return execFileSync(NODE_BIN, [SCRIPT, "--sweep-tmp"], {
    encoding: "utf8",
    env: baseEnv(extra),
  });
}

/** First-write path: flushing a batch publishes metrics. */
function flush(id = 0, extra: Record<string, string> = {}) {
  const batchFile = path.join(dir, `batch-${id}.ndjson`);
  writeFileSync(batchFile, "not json\n");
  return execFileSync(NODE_BIN, [SCRIPT, "--flush-metrics"], {
    encoding: "utf8",
    env: baseEnv({
      A11Y_METRICS_BATCH_FILE: batchFile,
      A11Y_METRICS_BATCH_QUARANTINE_FILE: path.join(dir, `q-${id}.ndjson`),
      A11Y_METRICS_HASH_INDEX_FILE: path.join(dir, `idx-${id}.json`),
      ...extra,
    }),
  });
}

const leftovers = (target: string) => {
  const d = path.dirname(target);
  return existsSync(d)
    ? readdirSync(d).filter((f) => f.startsWith(`${path.basename(target)}.tmp-`))
    : [];
};

function makeTmp(target: string, suffix: string, content: string | Buffer) {
  mkdirSync(path.dirname(target), { recursive: true });
  const p = `${target}.tmp-${suffix}`;
  writeFileSync(p, content);
  return p;
}

describe("quarantine 메트릭 — 앱 시작/첫 기록 시점의 초기 청소", () => {
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "a11y-startup-"));
    metricsFile = path.join(dir, "out", "qmetrics.json");
    fallbackFile = path.join(dir, "fallback", "qmetrics.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("--sweep-tmp 는 기록 없이 손상된 tmp 만 회수한다", () => {
    makeTmp(metricsFile, `${DEAD_PID}-truncated`, '{"scanned": 1, "fresh":');
    makeTmp(metricsFile, `${DEAD_PID}-empty`, "");
    makeTmp(metricsFile, `${DEAD_PID}-bin`, Buffer.from([0, 255, 127]));
    const out = sweepOnly();
    expect(out).toContain("--sweep-tmp");
    expect(leftovers(metricsFile)).toEqual([]);
    // 초기 청소는 메트릭 파일을 생성하지 않는다.
    expect(existsSync(metricsFile)).toBe(false);
  }, 60_000);

  it("초기 청소는 폴백 경로의 고아 tmp 도 함께 회수한다", () => {
    makeTmp(metricsFile, `${DEAD_PID}-a`, "{{{");
    makeTmp(fallbackFile, `${DEAD_PID}-b`, '{"partial"');
    sweepOnly();
    expect(leftovers(metricsFile)).toEqual([]);
    expect(leftovers(fallbackFile)).toEqual([]);
  }, 60_000);

  it("폴백이 off 면 주 경로만 청소하고 크래시하지 않는다", () => {
    makeTmp(metricsFile, `${DEAD_PID}-a`, "corrupt");
    sweepOnly({ A11Y_METRICS_QUARANTINE_METRICS_FALLBACK_FILE: "off" });
    expect(leftovers(metricsFile)).toEqual([]);
  }, 60_000);

  it("메트릭 파일 설정이 없으면 안내만 출력하고 정상 종료한다", () => {
    const out = execFileSync(NODE_BIN, [SCRIPT, "--sweep-tmp"], {
      encoding: "utf8",
      env: baseEnv({ A11Y_METRICS_QUARANTINE_METRICS_FILE: "off" }),
    });
    expect(out).toContain("--sweep-tmp: no metrics file configured");
  }, 60_000);

  it("첫 기록 시점(flush)에도 기록 전에 손상 tmp 가 회수된다", () => {
    for (let i = 0; i < 5; i++) makeTmp(metricsFile, `${DEAD_PID}-${i}`, '{"br');
    flush();
    expect(leftovers(metricsFile)).toEqual([]);
    const m = JSON.parse(readFileSync(metricsFile, "utf8"));
    expect(m).toMatchObject({ scanned: 1, fresh: 1 });
  }, 60_000);

  it("기록이 전부 실패해도 초기 청소로 고아 tmp 는 남지 않는다", () => {
    makeTmp(metricsFile, `${DEAD_PID}-orphan`, '{"partial"');
    makeTmp(fallbackFile, `${DEAD_PID}-orphan`, "corrupt");
    const out = flush(0, {
      A11Y_METRICS_WRITE_FAULT: "EPERM@fallback",
      A11Y_METRICS_WRITE_RETRIES: "0",
    });
    expect(out).toContain("quarantine metrics write");
    expect(existsSync(metricsFile)).toBe(false);
    expect(leftovers(metricsFile)).toEqual([]);
    expect(leftovers(fallbackFile)).toEqual([]);
  }, 60_000);

  it("살아있는 프로세스의 tmp 는 초기 청소에서도 보존된다", () => {
    const mine = makeTmp(metricsFile, `${process.pid}-inflight`, '{"partial":');
    sweepOnly();
    expect(leftovers(metricsFile)).toEqual([path.basename(mine)]);
    // 나이 기준을 넘기면 초기 청소에서 회수된다.
    sweepOnly({ A11Y_METRICS_TMP_STALE_MS: "0" });
    expect(leftovers(metricsFile)).toEqual([]);
  }, 60_000);

  it("반복 실행해도 무관한 파일은 보존되고 tmp 만 사라진다", () => {
    mkdirSync(path.dirname(metricsFile), { recursive: true });
    const keep = path.join(path.dirname(metricsFile), "keep.json");
    writeFileSync(keep, "keep");
    makeTmp(metricsFile, `${DEAD_PID}-x`, "corrupt");
    sweepOnly();
    sweepOnly();
    expect(readFileSync(keep, "utf8")).toBe("keep");
    expect(leftovers(metricsFile)).toEqual([]);
  }, 60_000);
});
