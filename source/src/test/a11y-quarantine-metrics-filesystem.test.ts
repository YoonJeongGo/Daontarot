import { describe, it, expect, beforeAll, afterEach } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  statSync,
  existsSync,
  accessSync,
  constants,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const execFileAsync = promisify(execFile);
const NODE_BIN = process.env.A11Y_TEST_NODE_BIN || "node";
const SCRIPT = path.resolve(process.cwd(), "scripts/a11y-changed.mjs");
const RAW = "not json";
const NOW = Date.parse("2026-08-01T00:00:00.000Z");

/** Candidate roots that usually live on *different* filesystems/mounts. */
const ROOTS: Array<{ label: string; base: string }> = [];
const cleanup: string[] = [];

function usable(base: string) {
  try {
    accessSync(base, constants.W_OK);
    return existsSync(base);
  } catch {
    return false;
  }
}

beforeAll(() => {
  const candidates: Array<[string, string]> = [
    ["os-tmpdir", tmpdir()],
    ["dev-shm", "/dev/shm"],
    ["var-tmp", "/var/tmp"],
    ["repo-node_modules-cache", path.resolve(process.cwd(), "node_modules/.cache")],
  ];
  const seenDevices = new Set<number>();
  for (const [label, base] of candidates) {
    if (!usable(base)) continue;
    try {
      mkdirSync(base, { recursive: true });
      const dev = statSync(base).dev;
      if (seenDevices.has(dev)) continue;
      seenDevices.add(dev);
      ROOTS.push({ label, base });
    } catch {
      /* not usable in this sandbox */
    }
  }
});

function makeDir(base: string, prefix: string) {
  const d = mkdtempSync(path.join(base, prefix));
  cleanup.push(d);
  return d;
}

afterEach(() => {
  while (cleanup.length) rmSync(cleanup.pop()!, { recursive: true, force: true });
});

const runFlush = (opts: {
  inputDir: string;
  metricsFile: string;
  id?: number;
  env?: Record<string, string>;
}) => {
  const id = opts.id ?? 0;
  const batchFile = path.join(opts.inputDir, `batch-${id}.ndjson`);
  writeFileSync(batchFile, `${RAW}\n`);
  return execFileAsync(NODE_BIN, [SCRIPT, "--flush-metrics"], {
    encoding: "utf8",
    env: {
      ...process.env,
      A11Y_METRICS_BATCH_FILE: batchFile,
      A11Y_METRICS_BATCH_QUARANTINE_FILE: path.join(opts.inputDir, `q-${id}.ndjson`),
      A11Y_METRICS_HASH_INDEX_FILE: path.join(opts.inputDir, `idx-${id}.json`),
      A11Y_METRICS_HASH_INDEX_RETENTION_DAYS: "5",
      A11Y_METRICS_QUARANTINE_METRICS_FILE: opts.metricsFile,
      A11Y_METRICS_NOW: String(NOW),
      A11Y_METRICS_WEBHOOK_URL: "",
      ...opts.env,
    },
  });
};

const readMetrics = (metricsFile: string) => {
  const text = readFileSync(metricsFile, "utf8");
  expect(text.endsWith("\n")).toBe(true);
  expect(text.trimEnd().split("\n")).toHaveLength(1);
  return JSON.parse(text);
};

const tmpLeftovers = (metricsFile: string) =>
  readdirSync(path.dirname(metricsFile)).filter((f) =>
    f.startsWith(`${path.basename(metricsFile)}.tmp-`),
  );

describe("quarantine 메트릭 — 파일시스템/마운트 배치", () => {
  it("최소 두 개 이상의 서로 다른 디바이스를 확보한다(단일 마운트면 경고만)", () => {
    expect(ROOTS.length).toBeGreaterThanOrEqual(1);
    if (ROOTS.length < 2) {
      console.warn(
        `[fs-matrix] only one writable filesystem available (${ROOTS[0]?.label}); ` +
          "cross-mount assertions degrade to same-mount checks.",
      );
    }
  });

  it("각 마운트에 배치해도 원자적 rename 으로 온전한 메트릭 하나만 남는다", async () => {
    for (const root of ROOTS) {
      const dir = makeDir(root.base, "a11y-fs-");
      const metricsFile = path.join(dir, "shared", "qmetrics.json");
      const r = await runFlush({ inputDir: dir, metricsFile });
      expect(r.stdout).toContain("[a11y-changed] quarantine metrics:");
      expect(readMetrics(metricsFile)).toMatchObject({ scanned: 1, fresh: 1 });
      expect(tmpLeftovers(metricsFile)).toEqual([]);
    }
  }, 90_000);

  it("입력 파일과 메트릭 파일이 서로 다른 마운트에 있어도 동작한다", async () => {
    if (ROOTS.length < 2) return;
    const [a, b] = ROOTS;
    const inputDir = makeDir(a.base, "a11y-fs-in-");
    const outDir = makeDir(b.base, "a11y-fs-out-");
    const metricsFile = path.join(outDir, "nested", "qmetrics.json");

    await runFlush({ inputDir, metricsFile });

    // 서로 다른 디바이스임을 실제로 확인.
    expect(statSync(inputDir).dev).not.toBe(statSync(path.dirname(metricsFile)).dev);
    expect(readMetrics(metricsFile)).toMatchObject({ scanned: 1, fresh: 1 });
    expect(tmpLeftovers(metricsFile)).toEqual([]);
  }, 60_000);

  it("tmp 파일은 항상 타깃과 같은 디바이스에 생성된다 (rename EXDEV 방지)", async () => {
    for (const root of ROOTS) {
      const dir = makeDir(root.base, "a11y-fs-dev-");
      const metricsFile = path.join(dir, "shared", "qmetrics.json");
      // TMPDIR 을 다른 마운트로 강제해도 tmp 는 타깃 디렉터리 옆에 만들어져야 한다.
      const other = ROOTS.find((r) => r.base !== root.base) ?? root;
      const foreignTmp = makeDir(other.base, "a11y-fs-tmpdir-");
      await runFlush({
        inputDir: dir,
        metricsFile,
        env: { TMPDIR: foreignTmp, TMP: foreignTmp, TEMP: foreignTmp },
      });
      expect(readdirSync(foreignTmp).filter((f) => f.includes("qmetrics"))).toEqual([]);
      // 같은 디렉터리에 만든 형제 파일과 동일한 디바이스여야 rename(2) 이 EXDEV 없이 성립한다.
      const sibling = path.join(path.dirname(metricsFile), "sibling.probe");
      writeFileSync(sibling, "x");
      expect(statSync(metricsFile).dev).toBe(statSync(sibling).dev);
      rmSync(sibling, { force: true });
      expect(tmpLeftovers(metricsFile)).toEqual([]);
    }
  }, 90_000);

  it("타깃 디렉터리가 다른 마운트를 가리키는 심볼릭 링크여도 원자성이 유지된다", async () => {
    if (ROOTS.length < 2) return;
    const [a, b] = ROOTS;
    const linkParent = makeDir(a.base, "a11y-fs-link-");
    const realDir = makeDir(b.base, "a11y-fs-real-");
    const linkDir = path.join(linkParent, "metrics-link");
    symlinkSync(realDir, linkDir);

    const metricsFile = path.join(linkDir, "qmetrics.json");
    const inputDir = makeDir(a.base, "a11y-fs-link-in-");

    await Promise.all([0, 1, 2, 3].map((id) => runFlush({ inputDir, metricsFile, id })));

    expect(readMetrics(metricsFile)).toMatchObject({ scanned: 1, fresh: 1 });
    // 실제 파일은 링크가 가리키는 마운트에 기록된다.
    expect(readMetrics(path.join(realDir, "qmetrics.json"))).toMatchObject({
      scanned: 1,
    });
    expect(tmpLeftovers(metricsFile)).toEqual([]);
    expect(readdirSync(realDir).filter((f) => f.includes(".tmp-"))).toEqual([]);
  }, 90_000);

  it("마운트마다 동시 8개 writer 를 실행해도 파일이 깨지지 않는다", async () => {
    for (const root of ROOTS) {
      const dir = makeDir(root.base, "a11y-fs-conc-");
      const metricsFile = path.join(dir, "shared", "qmetrics.json");
      await Promise.all(
        Array.from({ length: 8 }, (_, i) => runFlush({ inputDir: dir, metricsFile, id: i })),
      );
      const m = readMetrics(metricsFile);
      expect(m).toMatchObject({ policy: "requarantine", scanned: 1, duplicates: 0 });
      expect(Number.isFinite(m.durationMs)).toBe(true);
      expect(tmpLeftovers(metricsFile)).toEqual([]);
    }
  }, 120_000);

  it("읽기 전용 마운트/권한 없는 경로에서는 크래시 없이 경고만 남긴다", async () => {
    const dir = makeDir(ROOTS[0].base, "a11y-fs-ro-");
    const roDir = path.join(dir, "readonly");
    mkdirSync(roDir, { recursive: true, mode: 0o500 });
    const metricsFile = path.join(roDir, "qmetrics.json");
    const r = await runFlush({
      inputDir: dir,
      metricsFile,
      env: {
        A11Y_METRICS_QUARANTINE_METRICS_FALLBACK_FILE: path.join(dir, "fallback.json"),
        // Windows ignores POSIX directory write bits, and root bypasses them.
        ...(process.platform === "win32" || process.getuid?.() === 0
          ? { A11Y_METRICS_WRITE_FAULT: "EACCES" }
          : {}),
      },
    });
    expect(r.stdout).toContain("quarantine metrics write failed");
    expect(existsSync(metricsFile)).toBe(false);
  }, 60_000);
});
