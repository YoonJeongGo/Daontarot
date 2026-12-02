import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const BASH =
  process.env.SECURITY_VERIFY_BASH_BIN ||
  (process.platform === "win32"
    ? path.join(process.env.ProgramFiles || "C:\\Program Files", "Git", "bin", "bash.exe")
    : "/bin/bash");
const HELPER = path.resolve("scripts/security-verify-retry.sh");
const WORKFLOW = path.resolve(".github/workflows/security-verify.yml");
const shellPath = (value: string) => value.replaceAll("\\", "/");
let dir: string;
let fakeCheck: string;
let log: string;
let output: string;
let counter: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "security-retry-"));
  fakeCheck = path.join(dir, "fake-check.sh");
  log = path.join(dir, "verify.log");
  output = path.join(dir, "github.outputs");
  counter = path.join(dir, "attempts");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function runFake(failures: number, extraEnv: NodeJS.ProcessEnv = {}, teeFailure = false) {
  // Only this generated script is ever passed to the helper. No real verifier,
  // psql process, SQL statement, or database credentials are used by these tests.
  writeFileSync(
    fakeCheck,
    `
count=0
if [ -f "$MOCK_COUNTER" ]; then count=$(cat "$MOCK_COUNTER"); fi
count=$((count + 1))
echo "$count" > "$MOCK_COUNTER"
echo "fake check $count stdout"
echo "fake check $count stderr" >&2
if [ "$count" -le "${failures}" ]; then exit 7; fi
exit 0
`,
  );
  let args = [shellPath(HELPER), shellPath(BASH), shellPath(fakeCheck)];
  if (teeFailure) {
    const wrapper = path.join(dir, "failing-tee.sh");
    writeFileSync(wrapper, 'tee() { cat; return 13; }\nsource "$1" "${@:2}"\n');
    args = [shellPath(wrapper), ...args];
  }
  const result = spawnSync(BASH, args, {
    encoding: "utf8",
    timeout: 10_000,
    env: {
      ...process.env,
      // A local mock is the only command. Remove any ambient shell startup hook.
      BASH_ENV: "",
      ENV: "",
      SUPABASE_DB_URL: "",
      MAX_ATTEMPTS: "3",
      RETRY_DELAY_SECONDS: "0",
      VERIFY_OUTPUT_LOG: shellPath(log),
      GITHUB_OUTPUT: shellPath(output),
      MOCK_COUNTER: shellPath(counter),
      ...extraEnv,
    },
  });
  expect(result.error, result.stderr).toBeUndefined();
  return result;
}

describe("security verification retry exit status", () => {
  it("a successful fake check exits zero after one attempt", () => {
    const result = runFake(0);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(counter, "utf8").trim()).toBe("1");
    expect(readFileSync(output, "utf8")).toBe("attempts=1\nstatus=succeeded\n");
    expect(readFileSync(log, "utf8")).toContain("fake check 1 stderr");
  });

  it("an always-failing fake check preserves exit 7 through tee and all retries", () => {
    const result = runFake(99);
    expect(result.status, result.stderr).toBe(7);
    expect(readFileSync(counter, "utf8").trim()).toBe("3");
    expect(readFileSync(output, "utf8")).toBe("attempts=3\nstatus=failed\n");
    for (let i = 1; i <= 3; i++) {
      expect(result.stdout).toContain(`Attempt ${i} failed (exit 7).`);
      expect(readFileSync(log, "utf8")).toContain(`fake check ${i} stderr`);
    }
    expect(result.stdout).not.toContain("verification succeeded");
  });

  it("a later successful retry is recorded as recovered", () => {
    const result = runFake(2);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(counter, "utf8").trim()).toBe("3");
    expect(readFileSync(output, "utf8")).toBe("attempts=3\nstatus=recovered\n");
    expect(result.stdout).toContain("Attempt 2 failed (exit 7).");
  });

  it("a tee failure also produces a failed result even when the check succeeds", () => {
    const result = runFake(0, {}, true);
    expect(result.status, result.stderr).toBe(13);
    expect(readFileSync(counter, "utf8").trim()).toBe("3");
    expect(readFileSync(output, "utf8")).toBe("attempts=3\nstatus=failed\n");
  });

  it("invalid retry limits fail before invoking the check", () => {
    const result = runFake(0, { MAX_ATTEMPTS: "0" });
    expect(result.status, result.stderr).toBe(2);
    expect(result.stderr).toContain("MAX_ATTEMPTS must be a positive integer");
    expect(existsSync(counter)).toBe(false);
  });

  it("the workflow uses the tested helper and watches both migration histories and RPC checks", () => {
    const workflow = readFileSync(WORKFLOW, "utf8");
    expect(workflow).toContain("run: bash scripts/security-verify-retry.sh");
    for (const watched of [
      "supabase/migrations/**",
      "drizzle/migrations/**",
      "scripts/verify-admin-rpc-permissions.sql",
      "scripts/security-verify-retry.sh",
    ]) {
      expect(workflow).toContain(`- '${watched}'`);
    }
  });
});
