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

const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();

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

function flush(retentionDays: string) {
  writeFileSync(batchFile, `${RAW}\n`);
  return execFileSync("node", [SCRIPT, "--flush-metrics"], {
    encoding: "utf8",
    env: {
      ...process.env,
      A11Y_METRICS_BATCH_FILE: batchFile,
      A11Y_METRICS_BATCH_QUARANTINE_FILE: quarantineFile,
      A11Y_METRICS_HASH_INDEX_FILE: indexFile,
      A11Y_METRICS_HASH_INDEX_RETENTION_DAYS: retentionDays,
      A11Y_METRICS_WEBHOOK_URL: "",
    },
  });
}

describe("a11y-changed hash index TTL dedupe", () => {
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "a11y-ttl-"));
    batchFile = path.join(dir, "batch.ndjson");
    quarantineFile = path.join(dir, "batch.invalid.ndjson");
    indexFile = path.join(dir, "hashindex.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("만료되지 않은 해시 기록은 중복으로 걸러낸다", () => {
    seedIndex(daysAgo(1));
    const out = flush("30");

    expect(out).toContain("skipped duplicate");
    expect(out).not.toContain("dropped 1 record(s)");
    expect(existsSync(quarantineFile)).toBe(false);
  });

  it("TTL이 지난 해시 기록은 만료되어 다시 격리된다", () => {
    seedIndex(daysAgo(10));
    const out = flush("5");

    expect(out).toContain("dropped 1 record(s) older than 5d");
    expect(out).not.toContain("skipped duplicate");
    expect(existsSync(quarantineFile)).toBe(true);
    expect(readFileSync(quarantineFile, "utf8")).toContain(rawHashOf(RAW));

    // 재격리 후 인덱스에는 새 타임스탬프의 기록만 남는다.
    const idx = JSON.parse(readFileSync(indexFile, "utf8"));
    expect(idx.records).toHaveLength(1);
    expect(Date.parse(idx.records[0].ts)).toBeGreaterThan(Date.now() - 60_000);
  });

  it("retention=0 이면 기록이 만료되지 않는다", () => {
    seedIndex(daysAgo(365));
    const out = flush("0");

    expect(out).toContain("skipped duplicate");
    expect(existsSync(quarantineFile)).toBe(false);
  });
});

describe("TTL 만료 항목 처리 정책", () => {
  const VALID = JSON.stringify({
    ts: new Date().toISOString(),
    outcome: "hit",
    isHit: true,
  });

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "a11y-policy-"));
    batchFile = path.join(dir, "batch.ndjson");
    quarantineFile = path.join(dir, "batch.invalid.ndjson");
    indexFile = path.join(dir, "hashindex.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function flushWith(raw: string, policy?: string) {
    writeFileSync(batchFile, `${raw}\n`);
    return execFileSync("node", [SCRIPT, "--flush-metrics"], {
      encoding: "utf8",
      env: {
        ...process.env,
        A11Y_METRICS_BATCH_FILE: batchFile,
        A11Y_METRICS_BATCH_QUARANTINE_FILE: quarantineFile,
        A11Y_METRICS_HASH_INDEX_FILE: indexFile,
        A11Y_METRICS_HASH_INDEX_RETENTION_DAYS: "5",
        ...(policy ? { A11Y_METRICS_HASH_INDEX_EXPIRY_POLICY: policy } : {}),
        A11Y_METRICS_WEBHOOK_URL: "",
      },
    });
  }

  function seedExpired(raw: string) {
    const rawHash = rawHashOf(raw);
    const ts = daysAgo(10);
    writeFileSync(
      indexFile,
      JSON.stringify({
        version: 1,
        updatedAt: ts,
        records: [{ rawHash, entryKey: entryKeyOf(batchFile, 1, rawHash), ts }],
      }),
    );
  }

  it("기본(requarantine) 정책은 만료 항목을 다시 격리한다", () => {
    seedExpired(RAW);
    const out = flushWith(RAW);
    expect(out).toContain("re-quarantined (requarantine policy)");
    expect(existsSync(quarantineFile)).toBe(true);
  });

  it("revalidate 정책은 재검증에 실패하면 여전히 격리한다", () => {
    seedExpired(RAW);
    const out = flushWith(RAW, "revalidate");
    expect(out).toContain("still-invalid (revalidate)");
    expect(existsSync(quarantineFile)).toBe(true);
  });
});

describe("TTL 만료 경계 판정", () => {
  const NOW = Date.parse("2026-07-30T00:00:00.000Z");
  const DAY = 86_400_000;
  const RETENTION_DAYS = 5;
  const CUTOFF = NOW - RETENTION_DAYS * DAY;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "a11y-boundary-"));
    batchFile = path.join(dir, "batch.ndjson");
    quarantineFile = path.join(dir, "batch.invalid.ndjson");
    indexFile = path.join(dir, "hashindex.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function seedAt(ms: number) {
    const rawHash = rawHashOf(RAW);
    const ts = new Date(ms).toISOString();
    writeFileSync(
      indexFile,
      JSON.stringify({
        version: 1,
        updatedAt: ts,
        records: [{ rawHash, entryKey: entryKeyOf(batchFile, 1, rawHash), ts }],
      }),
    );
  }

  function flushAtNow() {
    writeFileSync(batchFile, `${RAW}\n`);
    return execFileSync("node", [SCRIPT, "--flush-metrics"], {
      encoding: "utf8",
      env: {
        ...process.env,
        A11Y_METRICS_BATCH_FILE: batchFile,
        A11Y_METRICS_BATCH_QUARANTINE_FILE: quarantineFile,
        A11Y_METRICS_HASH_INDEX_FILE: indexFile,
        A11Y_METRICS_HASH_INDEX_RETENTION_DAYS: String(RETENTION_DAYS),
        A11Y_METRICS_NOW: String(NOW),
        A11Y_METRICS_WEBHOOK_URL: "",
      },
    });
  }

  it("정확히 만료 시점(ts === cutoff)은 아직 만료되지 않는다", () => {
    seedAt(CUTOFF);
    const out = flushAtNow();

    expect(out).toContain("skipped duplicate");
    expect(out).not.toContain("dropped 1 record(s)");
    expect(existsSync(quarantineFile)).toBe(false);
  });

  it("경계보다 1ms 이른 기록은 만료된다", () => {
    seedAt(CUTOFF - 1);
    const out = flushAtNow();

    expect(out).toContain(`dropped 1 record(s) older than ${RETENTION_DAYS}d`);
    expect(out).not.toContain("skipped duplicate");
    expect(existsSync(quarantineFile)).toBe(true);
  });

  it("경계보다 1ms 늦은 기록은 만료되지 않는다", () => {
    seedAt(CUTOFF + 1);
    const out = flushAtNow();

    expect(out).toContain("skipped duplicate");
    expect(out).not.toContain("dropped 1 record(s)");
    expect(existsSync(quarantineFile)).toBe(false);
  });

  it("근소 오차(±2초) 구간에서 기대대로 판정된다", () => {
    seedAt(CUTOFF + 2000);
    expect(flushAtNow()).toContain("skipped duplicate");

    rmSync(quarantineFile, { force: true });
    seedAt(CUTOFF - 2000);
    const out = flushAtNow();
    expect(out).toContain(`dropped 1 record(s) older than ${RETENTION_DAYS}d`);
    expect(existsSync(quarantineFile)).toBe(true);
  });

  it("잘못된 A11Y_METRICS_NOW 값은 실시간 시계로 폴백한다", () => {
    seedAt(Date.now() - 10 * DAY);
    writeFileSync(batchFile, `${RAW}\n`);
    const out = execFileSync("node", [SCRIPT, "--flush-metrics"], {
      encoding: "utf8",
      env: {
        ...process.env,
        A11Y_METRICS_BATCH_FILE: batchFile,
        A11Y_METRICS_BATCH_QUARANTINE_FILE: quarantineFile,
        A11Y_METRICS_HASH_INDEX_FILE: indexFile,
        A11Y_METRICS_HASH_INDEX_RETENTION_DAYS: String(RETENTION_DAYS),
        A11Y_METRICS_NOW: "not-a-date",
        A11Y_METRICS_WEBHOOK_URL: "",
      },
    });
    expect(out).toContain(`dropped 1 record(s) older than ${RETENTION_DAYS}d`);
  });
});

describe("동일 rawHash · 복수 entryKey TTL 판정", () => {
  const NOW = Date.parse("2026-07-30T00:00:00.000Z");
  const DAY = 86_400_000;
  const RETENTION_DAYS = 5;
  const VALID_RAW = JSON.stringify({
    source: "a11y-changed",
    ts: "2026-07-29T00:00:00.000Z",
    outcome: "hit",
    isHit: true,
  });

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "a11y-multikey-"));
    batchFile = path.join(dir, "batch.ndjson");
    quarantineFile = path.join(dir, "batch.invalid.ndjson");
    indexFile = path.join(dir, "hashindex.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** Seed several index records sharing one rawHash but distinct entryKeys. */
  function seedRecords(raw: string, specs: Array<{ lineNo: number; ageDays: number }>) {
    const rawHash = rawHashOf(raw);
    writeFileSync(
      indexFile,
      JSON.stringify({
        version: 1,
        updatedAt: new Date(NOW).toISOString(),
        records: specs.map((s) => ({
          rawHash,
          entryKey: entryKeyOf(batchFile, s.lineNo, rawHash),
          ts: new Date(NOW - s.ageDays * DAY).toISOString(),
        })),
      }),
    );
  }

  function flush(raw: string, policy?: string) {
    writeFileSync(batchFile, `${raw}\n`);
    return execFileSync("node", [SCRIPT, "--flush-metrics"], {
      encoding: "utf8",
      env: {
        ...process.env,
        A11Y_METRICS_BATCH_FILE: batchFile,
        A11Y_METRICS_BATCH_QUARANTINE_FILE: quarantineFile,
        A11Y_METRICS_HASH_INDEX_FILE: indexFile,
        A11Y_METRICS_HASH_INDEX_RETENTION_DAYS: String(RETENTION_DAYS),
        A11Y_METRICS_NOW: String(NOW),
        ...(policy ? { A11Y_METRICS_HASH_INDEX_EXPIRY_POLICY: policy } : {}),
        A11Y_METRICS_WEBHOOK_URL: "",
      },
    });
  }

  it("일부 entryKey만 만료되면 만료분만 삭제되고 rawHash는 여전히 중복 처리된다", () => {
    // lineNo 1 → 만료(10일), lineNo 2 → 유효(1일)
    seedRecords(RAW, [
      { lineNo: 1, ageDays: 10 },
      { lineNo: 2, ageDays: 1 },
    ]);
    const out = flush(RAW);

    expect(out).toContain(`dropped 1 record(s) older than ${RETENTION_DAYS}d`);
    expect(out).toContain("skipped duplicate");
    expect(out).not.toContain("re-quarantined");
    expect(existsSync(quarantineFile)).toBe(false);

    const idx = JSON.parse(readFileSync(indexFile, "utf8"));
    expect(idx.records).toHaveLength(1);
    expect(idx.records[0].entryKey).toBe(entryKeyOf(batchFile, 2, rawHashOf(RAW)));
  });

  it("모든 entryKey가 만료되면 전부 삭제되고 다시 격리된다", () => {
    seedRecords(RAW, [
      { lineNo: 1, ageDays: 10 },
      { lineNo: 2, ageDays: 7 },
      { lineNo: 3, ageDays: 6 },
    ]);
    const out = flush(RAW);

    expect(out).toContain(`dropped 3 record(s) older than ${RETENTION_DAYS}d`);
    expect(out).not.toContain("skipped duplicate");
    expect(out).toContain("ttl-expired → re-quarantined");
    expect(existsSync(quarantineFile)).toBe(true);
    expect(readFileSync(quarantineFile, "utf8")).toContain(rawHashOf(RAW));
  });

  it("모든 기록이 만료되고 revalidate 정책이면 재검증 후 여전히 무효한 라인만 격리된다", () => {
    seedRecords(RAW, [
      { lineNo: 2, ageDays: 12 },
      { lineNo: 3, ageDays: 9 },
    ]);
    // 인덱스 entryKey 는 lineNo 2·3 기준이라 실제 배치 라인(1)과 다르지만,
    // rawHash 만료만으로도 TTL 만료 경로가 적용된다.
    const out = flush(RAW, "revalidate");

    expect(out).toContain(`dropped 2 record(s) older than ${RETENTION_DAYS}d`);
    expect(out).toContain("ttl-expired → still-invalid (revalidate)");
    expect(existsSync(quarantineFile)).toBe(true);
  });

  it("만료·유효 기록이 섞이면 중복 판정이 우선해 TTL 처리가 일어나지 않는다", () => {
    seedRecords(RAW, [
      { lineNo: 2, ageDays: 12 },
      { lineNo: 3, ageDays: 2 },
    ]);
    const out = flush(RAW, "revalidate");

    expect(out).toContain(`dropped 1 record(s) older than ${RETENTION_DAYS}d`);
    expect(out).toContain("skipped duplicate");
    expect(out).not.toContain("ttl-expired");
    expect(existsSync(quarantineFile)).toBe(false);
  });

  it("TTL 만료로 재격리된 항목은 재처리에서 복구된다", () => {
    // 1) 모든 기록 만료 → 재격리
    seedRecords(RAW, [
      { lineNo: 1, ageDays: 10 },
      { lineNo: 2, ageDays: 8 },
    ]);
    expect(flush(RAW)).toContain("ttl-expired → re-quarantined");

    // 2) 격리 라인이 이후 유효 포맷으로 정정되었다고 가정하고 재처리
    const entry = JSON.parse(readFileSync(quarantineFile, "utf8").trim());
    writeFileSync(quarantineFile, JSON.stringify({ ...entry, raw: VALID_RAW }) + "\n");
    writeFileSync(batchFile, "");
    const out = execFileSync("node", [SCRIPT, "--reprocess-quarantine"], {
      encoding: "utf8",
      env: {
        ...process.env,
        A11Y_METRICS_BATCH_FILE: batchFile,
        A11Y_METRICS_BATCH_QUARANTINE_FILE: quarantineFile,
        A11Y_METRICS_HASH_INDEX_FILE: indexFile,
        A11Y_METRICS_HASH_INDEX_RETENTION_DAYS: String(RETENTION_DAYS),
        A11Y_METRICS_NOW: String(NOW),
        A11Y_METRICS_WEBHOOK_URL: "",
      },
    });

    expect(out).toContain("recovered");
    expect(readFileSync(batchFile, "utf8")).toContain('"source":"a11y-changed"');
  });
});

describe("TTL 판정 × 만료 정책 설정 매트릭스", () => {
  const NOW = Date.parse("2026-07-30T00:00:00.000Z");
  const DAY = 86_400_000;
  const RETENTION_DAYS = 5;

  type Mix = "allExpired" | "partialExpired" | "allFresh";

  /** entryKey 별로 서로 다른 타임스탬프를 갖는 인덱스 시드. */
  const MIXES: Record<Mix, Array<{ lineNo: number; ageDays: number }>> = {
    // 세 기록 모두 TTL(5일) 초과
    allExpired: [
      { lineNo: 1, ageDays: 10 },
      { lineNo: 2, ageDays: 8 },
      { lineNo: 3, ageDays: 6 },
    ],
    // 두 건 만료 + 한 건 유효 → rawHash 는 살아남음
    partialExpired: [
      { lineNo: 1, ageDays: 10 },
      { lineNo: 2, ageDays: 8 },
      { lineNo: 3, ageDays: 1 },
    ],
    // 모두 유효
    allFresh: [
      { lineNo: 1, ageDays: 4 },
      { lineNo: 2, ageDays: 2 },
      { lineNo: 3, ageDays: 0 },
    ],
  };

  const EXPECTED_DROPPED: Record<Mix, number> = {
    allExpired: 3,
    partialExpired: 2,
    allFresh: 0,
  };

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "a11y-matrix-"));
    batchFile = path.join(dir, "batch.ndjson");
    quarantineFile = path.join(dir, "batch.invalid.ndjson");
    indexFile = path.join(dir, "hashindex.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function seed(mix: Mix) {
    const rawHash = rawHashOf(RAW);
    writeFileSync(
      indexFile,
      JSON.stringify({
        version: 1,
        updatedAt: new Date(NOW).toISOString(),
        records: MIXES[mix].map((s) => ({
          rawHash,
          entryKey: entryKeyOf(batchFile, s.lineNo, rawHash),
          ts: new Date(NOW - s.ageDays * DAY).toISOString(),
        })),
      }),
    );
  }

  function run({ env, flag }: { env?: string; flag?: string }) {
    writeFileSync(batchFile, `${RAW}\n`);
    return execFileSync(
      "node",
      [SCRIPT, "--flush-metrics", ...(flag ? [`--hash-index-expiry-policy=${flag}`] : [])],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          A11Y_METRICS_BATCH_FILE: batchFile,
          A11Y_METRICS_BATCH_QUARANTINE_FILE: quarantineFile,
          A11Y_METRICS_HASH_INDEX_FILE: indexFile,
          A11Y_METRICS_HASH_INDEX_RETENTION_DAYS: String(RETENTION_DAYS),
          A11Y_METRICS_NOW: String(NOW),
          A11Y_METRICS_WEBHOOK_URL: "",
          ...(env !== undefined ? { A11Y_METRICS_HASH_INDEX_EXPIRY_POLICY: env } : {}),
        },
      },
    );
  }

  type Case = {
    name: string;
    mix: Mix;
    env?: string;
    flag?: string;
    /** 만료 라인에 적용되기를 기대하는 정책 (없으면 만료 경로 미진입) */
    effective: "requarantine" | "revalidate" | null;
  };

  const CASES: Case[] = [
    // 설정 없음 → 기본 requarantine
    { name: "기본값(설정 없음) + 전부 만료", mix: "allExpired", effective: "requarantine" },
    // env 설정
    {
      name: "env=requarantine + 전부 만료",
      mix: "allExpired",
      env: "requarantine",
      effective: "requarantine",
    },
    {
      name: "env=revalidate + 전부 만료",
      mix: "allExpired",
      env: "revalidate",
      effective: "revalidate",
    },
    // CLI 플래그 설정
    {
      name: "flag=revalidate + 전부 만료",
      mix: "allExpired",
      flag: "revalidate",
      effective: "revalidate",
    },
    {
      name: "flag=requarantine + 전부 만료",
      mix: "allExpired",
      flag: "requarantine",
      effective: "requarantine",
    },
    // 플래그가 env 를 이긴다
    {
      name: "flag=revalidate 가 env=requarantine 을 덮어쓴다",
      mix: "allExpired",
      env: "requarantine",
      flag: "revalidate",
      effective: "revalidate",
    },
    {
      name: "flag=requarantine 이 env=revalidate 를 덮어쓴다",
      mix: "allExpired",
      env: "revalidate",
      flag: "requarantine",
      effective: "requarantine",
    },
    // 알 수 없는 값 / 대소문자·공백 정규화
    {
      name: "알 수 없는 env 값은 기본값으로 폴백",
      mix: "allExpired",
      env: "bogus",
      effective: "requarantine",
    },
    {
      name: "대문자·공백 env 값도 revalidate 로 인식",
      mix: "allExpired",
      env: "  ReValidate  ",
      effective: "revalidate",
    },
    {
      name: "알 수 없는 flag 값은 기본값으로 폴백",
      mix: "allExpired",
      flag: "nope",
      effective: "requarantine",
    },
    // 일부만 만료 → 정책과 무관하게 rawHash 중복으로 차단
    {
      name: "일부만 만료 + env=revalidate",
      mix: "partialExpired",
      env: "revalidate",
      effective: null,
    },
    {
      name: "일부만 만료 + flag=requarantine",
      mix: "partialExpired",
      flag: "requarantine",
      effective: null,
    },
    // 전부 유효 → 만료 자체가 없음
    { name: "전부 유효 + env=revalidate", mix: "allFresh", env: "revalidate", effective: null },
    { name: "전부 유효 + 설정 없음", mix: "allFresh", effective: null },
  ];

  it.each(CASES)("$name", ({ mix, env, flag, effective }) => {
    seed(mix);
    const out = run({ env, flag });

    const dropped = EXPECTED_DROPPED[mix];
    if (dropped > 0) {
      expect(out).toContain(`dropped ${dropped} record(s) older than ${RETENTION_DAYS}d`);
    } else {
      expect(out).not.toContain("record(s) older than");
    }

    if (effective === "requarantine") {
      expect(out).toContain("ttl-expired → re-quarantined (requarantine policy)");
      expect(out).not.toContain("(revalidate)");
      expect(out).not.toContain("skipped duplicate");
      expect(existsSync(quarantineFile)).toBe(true);
    } else if (effective === "revalidate") {
      // RAW 는 재검증에도 실패하므로 still-invalid 로 분류된 뒤 격리된다.
      expect(out).toContain("ttl-expired → still-invalid (revalidate)");
      expect(out).not.toContain("re-quarantined");
      expect(out).not.toContain("skipped duplicate");
      expect(existsSync(quarantineFile)).toBe(true);
    } else {
      // 만료 경로 미진입: 살아있는 rawHash 로 중복 차단되거나 만료 자체가 없음
      expect(out).not.toContain("ttl-expired");
      expect(out).toContain("skipped duplicate");
      expect(existsSync(quarantineFile)).toBe(false);
    }
  });
});

describe("대량 entryKey 성능", () => {
  const NOW = Date.parse("2026-07-30T00:00:00.000Z");
  const DAY = 86_400_000;
  const RETENTION_DAYS = 5;
  /** 인덱스 레코드 수 (절반은 만료, 절반은 유효) */
  const RECORD_COUNT = 50_000;
  /** 재처리 성능 측정용 격리 라인 수 */
  const QUARANTINE_LINES = 5_000;
  /** 단일 실행 허용 시간 (CI 여유 포함) */
  const BUDGET_MS = 20_000;

  const validPayload = (i: number) => ({
    source: "a11y-changed",
    ts: new Date(NOW - i * 1000).toISOString(),
    outcome: "hit-exact",
    isHit: true,
  });

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "a11y-perf-"));
    batchFile = path.join(dir, "batch.ndjson");
    quarantineFile = path.join(dir, "batch.invalid.ndjson");
    indexFile = path.join(dir, "hashindex.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function seedLargeIndex(extra: Array<Record<string, unknown>> = []) {
    const records = new Array(RECORD_COUNT);
    for (let i = 0; i < RECORD_COUNT; i += 1) {
      const rawHash = rawHashOf(`filler-${i}`);
      records[i] = {
        rawHash,
        entryKey: entryKeyOf(batchFile, i + 1, rawHash),
        // 짝수는 만료(10일), 홀수는 유효(1일)
        ts: new Date(NOW - (i % 2 === 0 ? 10 : 1) * DAY).toISOString(),
      };
    }
    writeFileSync(
      indexFile,
      JSON.stringify({
        version: 1,
        updatedAt: new Date(NOW).toISOString(),
        records: [...records, ...extra],
      }),
    );
  }

  function runFlush(policy?: string) {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      A11Y_METRICS_BATCH_FILE: batchFile,
      A11Y_METRICS_BATCH_QUARANTINE_FILE: quarantineFile,
      A11Y_METRICS_HASH_INDEX_FILE: indexFile,
      A11Y_METRICS_HASH_INDEX_RETENTION_DAYS: String(RETENTION_DAYS),
      A11Y_METRICS_NOW: String(NOW),
      A11Y_METRICS_WEBHOOK_URL: "",
      ...(policy ? { A11Y_METRICS_HASH_INDEX_EXPIRY_POLICY: policy } : {}),
    };
    const started = Date.now();
    const out = execFileSync("node", [SCRIPT, "--flush-metrics"], {
      encoding: "utf8",
      env,
      maxBuffer: 64 * 1024 * 1024,
    });
    return { out, ms: Date.now() - started };
  }

  it("5만 건 인덱스에서도 TTL 판정과 재격리가 예산 내에 끝난다", () => {
    // 배치 라인의 해시는 만료된 기록으로 시드 → 재격리 경로 진입
    const rawHash = rawHashOf(RAW);
    seedLargeIndex([
      {
        rawHash,
        entryKey: entryKeyOf(batchFile, 1, rawHash),
        ts: new Date(NOW - 10 * DAY).toISOString(),
      },
    ]);
    writeFileSync(batchFile, `${RAW}\n`);

    const { out, ms } = runFlush();

    // 만료 판정 정확도: 짝수 25,000건 + 시드한 1건
    expect(out).toContain(
      `dropped ${RECORD_COUNT / 2 + 1} record(s) older than ${RETENTION_DAYS}d`,
    );
    expect(out).toContain("ttl-expired → re-quarantined");
    expect(existsSync(quarantineFile)).toBe(true);

    // 유효 기록만 남아야 한다 (+ 새로 격리된 1건)
    const idx = JSON.parse(readFileSync(indexFile, "utf8"));
    expect(idx.records.length).toBeLessThanOrEqual(RECORD_COUNT / 2 + 1);
    expect(idx.records.length).toBeGreaterThanOrEqual(RECORD_COUNT / 2);

    console.log(`[perf] flush(${RECORD_COUNT} records) = ${ms}ms`);
    expect(ms).toBeLessThan(BUDGET_MS);
  }, 120_000);

  it("5만 건 인덱스 + 유효 배치의 중복 판정도 예산 내에 끝난다", () => {
    // 살아있는(유효) 기록과 해시가 겹치는 라인 → 중복 스킵 경로
    const rawHash = rawHashOf(RAW);
    seedLargeIndex([
      {
        rawHash,
        entryKey: entryKeyOf(batchFile, 1, rawHash),
        ts: new Date(NOW - 1 * DAY).toISOString(),
      },
    ]);
    writeFileSync(batchFile, `${RAW}\n`);

    const { out, ms } = runFlush("revalidate");

    expect(out).toContain("skipped duplicate");
    expect(out).not.toContain("ttl-expired");
    expect(existsSync(quarantineFile)).toBe(false);

    console.log(`[perf] flush dedupe(${RECORD_COUNT} records) = ${ms}ms`);
    expect(ms).toBeLessThan(BUDGET_MS);
  }, 120_000);

  it("격리 파일 5천 건 재처리(recovered)도 예산 내에 끝난다", () => {
    seedLargeIndex();
    const lines = new Array(QUARANTINE_LINES);
    for (let i = 0; i < QUARANTINE_LINES; i += 1) {
      const raw = JSON.stringify(validPayload(i));
      lines[i] = JSON.stringify({
        ts: new Date(NOW).toISOString(),
        batchFile,
        lineNo: i + 1,
        reasons: ["seeded"],
        attempts: 1,
        rawHash: rawHashOf(raw),
        raw,
      });
    }
    writeFileSync(quarantineFile, lines.join("\n") + "\n");
    writeFileSync(batchFile, "");

    const started = Date.now();
    const out = execFileSync("node", [SCRIPT, "--reprocess-quarantine"], {
      encoding: "utf8",
      env: {
        ...process.env,
        A11Y_METRICS_BATCH_FILE: batchFile,
        A11Y_METRICS_BATCH_QUARANTINE_FILE: quarantineFile,
        A11Y_METRICS_HASH_INDEX_FILE: indexFile,
        A11Y_METRICS_HASH_INDEX_RETENTION_DAYS: String(RETENTION_DAYS),
        A11Y_METRICS_NOW: String(NOW),
        A11Y_METRICS_WEBHOOK_URL: "",
      },
      maxBuffer: 64 * 1024 * 1024,
    });
    const ms = Date.now() - started;

    expect(out).toContain(`${QUARANTINE_LINES} line(s) recovered`);
    const recovered = readFileSync(batchFile, "utf8").trim().split("\n");
    expect(recovered).toHaveLength(QUARANTINE_LINES);

    console.log(`[perf] reprocess(${QUARANTINE_LINES} lines) = ${ms}ms`);
    expect(ms).toBeLessThan(BUDGET_MS);
  }, 120_000);
});

describe("캐시 워밍업 이후 TTL 회귀 검증", () => {
  const NOW = Date.parse("2026-07-30T00:00:00.000Z");
  const DAY = 86_400_000;
  const RETENTION_DAYS = 5;
  const CUTOFF = NOW - RETENTION_DAYS * DAY;
  /** 워밍업으로 인덱스에 미리 쌓아둘 레코드 수 */
  const WARM_RECORDS = 20_000;
  const BUDGET_MS = 20_000;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "a11y-warm-"));
    batchFile = path.join(dir, "batch.ndjson");
    quarantineFile = path.join(dir, "batch.invalid.ndjson");
    indexFile = path.join(dir, "hashindex.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function runFlush(now: number, extraEnv: NodeJS.ProcessEnv = {}) {
    const started = Date.now();
    const out = execFileSync("node", [SCRIPT, "--flush-metrics"], {
      encoding: "utf8",
      env: {
        ...process.env,
        A11Y_METRICS_BATCH_FILE: batchFile,
        A11Y_METRICS_BATCH_QUARANTINE_FILE: quarantineFile,
        A11Y_METRICS_HASH_INDEX_FILE: indexFile,
        A11Y_METRICS_HASH_INDEX_RETENTION_DAYS: String(RETENTION_DAYS),
        A11Y_METRICS_NOW: String(now),
        A11Y_METRICS_WEBHOOK_URL: "",
        ...extraEnv,
      },
      maxBuffer: 64 * 1024 * 1024,
    });
    return { out, ms: Date.now() - started };
  }

  /** 워밍업: 인덱스가 비어있는 상태에서 한 번 플러시해 캐시를 생성한다. */
  function warmUp(raw = RAW, now = NOW) {
    writeFileSync(batchFile, `${raw}\n`);
    const { out } = runFlush(now);
    expect(out).toContain("quarantined");
    expect(existsSync(indexFile)).toBe(true);
    return out;
  }

  it("워밍업으로 캐시가 채워진 뒤에도 동일 라인은 중복으로 스킵된다", () => {
    warmUp();

    writeFileSync(batchFile, `${RAW}\n`);
    const { out } = runFlush(NOW);

    expect(out).toContain("skipped duplicate");
    expect(out).not.toContain("ttl-expired");
    // 워밍업에서 만든 격리 라인이 중복으로 늘어나지 않아야 한다
    const lines = readFileSync(quarantineFile, "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
  });

  it("워밍업 후 정확히 cutoff 시점(ts === cutoff)은 여전히 만료되지 않는다", () => {
    warmUp();
    // 워밍업이 남긴 기록의 ts 를 정확히 cutoff 로 되돌린다
    const idx = JSON.parse(readFileSync(indexFile, "utf8"));
    idx.records = idx.records.map((r: Record<string, unknown>) => ({
      ...r,
      ts: new Date(CUTOFF).toISOString(),
    }));
    writeFileSync(indexFile, JSON.stringify(idx));

    writeFileSync(batchFile, `${RAW}\n`);
    const { out } = runFlush(NOW);

    expect(out).toContain("skipped duplicate");
    expect(out).not.toContain("ttl-expired");
  });

  it("워밍업 후 cutoff보다 1ms 이른 기록은 만료되어 재격리된다", () => {
    warmUp();
    const idx = JSON.parse(readFileSync(indexFile, "utf8"));
    idx.records = idx.records.map((r: Record<string, unknown>) => ({
      ...r,
      ts: new Date(CUTOFF - 1).toISOString(),
    }));
    writeFileSync(indexFile, JSON.stringify(idx));
    // 격리 파일이 로테이션된 상황 → 중복 판정은 오직 해시 인덱스에만 의존
    rmSync(quarantineFile, { force: true });

    writeFileSync(batchFile, `${RAW}\n`);
    const { out } = runFlush(NOW);

    expect(out).toContain("dropped 1 record(s) older than");
    expect(out).toContain("ttl-expired → re-quarantined");
  });

  it("워밍업 후 만료되어도 격리 파일이 남아 있으면 중복으로 유지된다", () => {
    warmUp();
    const idx = JSON.parse(readFileSync(indexFile, "utf8"));
    idx.records = idx.records.map((r: Record<string, unknown>) => ({
      ...r,
      ts: new Date(CUTOFF - 1).toISOString(),
    }));
    writeFileSync(indexFile, JSON.stringify(idx));

    writeFileSync(batchFile, `${RAW}\n`);
    const { out } = runFlush(NOW);

    expect(out).toContain("dropped 1 record(s) older than");
    expect(out).toContain("skipped duplicate");
    const lines = readFileSync(quarantineFile, "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
  });

  it("워밍업 → 만료 → 재워밍업을 반복해도 판정이 안정적으로 수렴한다", () => {
    warmUp();
    // 1) 아직 유효 → 중복 스킵
    writeFileSync(batchFile, `${RAW}\n`);
    expect(runFlush(NOW).out).toContain("skipped duplicate");

    // 2) 격리 파일 로테이션 + TTL 경과 → 재격리 후 인덱스가 새 타임스탬프로 갱신
    rmSync(quarantineFile, { force: true });
    writeFileSync(batchFile, `${RAW}\n`);
    const second = runFlush(NOW + (RETENTION_DAYS + 1) * DAY);
    expect(second.out).toContain("ttl-expired → re-quarantined");

    // 3) 갱신된 기록 기준으로 다시 중복 판정 (재격리 누적 없음)
    writeFileSync(batchFile, `${RAW}\n`);
    const third = runFlush(NOW + (RETENTION_DAYS + 1) * DAY);
    expect(third.out).toContain("skipped duplicate");
    expect(third.out).not.toContain("ttl-expired");
  });

  it("대량 인덱스를 워밍업한 뒤 재실행해도 예산 내에 끝나고 만료 판정이 유지된다", () => {
    // 워밍업 캐시: 절반 만료(10일) / 절반 유효(1일)
    const records = new Array(WARM_RECORDS);
    for (let i = 0; i < WARM_RECORDS; i += 1) {
      const rawHash = rawHashOf(`warm-${i}`);
      records[i] = {
        rawHash,
        entryKey: entryKeyOf(batchFile, i + 1, rawHash),
        ts: new Date(NOW - (i % 2 === 0 ? 10 : 1) * DAY).toISOString(),
      };
    }
    writeFileSync(
      indexFile,
      JSON.stringify({
        version: 1,
        updatedAt: new Date(NOW).toISOString(),
        records,
      }),
    );

    // 1차(워밍업) 실행: 만료분 정리
    writeFileSync(batchFile, `${RAW}\n`);
    const first = runFlush(NOW);
    expect(first.out).toContain(
      `dropped ${WARM_RECORDS / 2} record(s) older than ${RETENTION_DAYS}d`,
    );
    expect(first.ms).toBeLessThan(BUDGET_MS);

    // 2차(워밍 상태) 실행: 더 이상 만료분이 없고 중복만 스킵
    writeFileSync(batchFile, `${RAW}\n`);
    const second = runFlush(NOW);
    expect(second.out).toContain("skipped duplicate");
    expect(second.out).not.toContain("ttl-expired");
    expect(second.ms).toBeLessThan(BUDGET_MS);

    const idx = JSON.parse(readFileSync(indexFile, "utf8"));
    // 유효 기록 + 워밍업 격리 1건만 남는다
    expect(idx.records.length).toBe(WARM_RECORDS / 2 + 1);

    console.log(`[perf] warm-up=${first.ms}ms, warmed=${second.ms}ms`);
  }, 120_000);
});
