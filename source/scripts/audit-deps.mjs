#!/usr/bin/env node
/** Audit the active bun.lock with Bun's native registry advisory client.
 * AUDIT_LEVEL=high, AUDIT_ALLOWLIST=package/advisory-id/GHSA-id (comma-separated).
 * Audit errors fail by default. AUDIT_SOFT_FAIL=true is for prebuild only and
 * always prints INCOMPLETE/FAIL; a successful build is not a security pass.
 * BUN_EXECUTABLE can select a native Windows exe or another installed Bun.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { auditUrlDependencies } from "./audit-url-deps.mjs";

const levels = ["info", "low", "moderate", "high", "critical"];
const threshold = (process.env.AUDIT_LEVEL ?? "high").toLowerCase();
const thresholdIndex = levels.indexOf(threshold);
if (thresholdIndex < 0) {
  console.error(`Invalid AUDIT_LEVEL "${threshold}". Use ${levels.join(", ")}`);
  process.exit(2);
}
const softFail = process.env.AUDIT_SOFT_FAIL === "true";
const allowlist = new Set(
  (process.env.AUDIT_ALLOWLIST ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean),
);
function incomplete(reason) {
  console.error(
    `Dependency audit INCOMPLETE: ${reason}${softFail ? " (explicit prebuild soft-fail)" : ""}`,
  );
  process.exit(softFail ? 0 : 1);
}
if (!existsSync("bun.lock")) incomplete("bun.lock is missing; run from the source directory");
const bunPath =
  process.env.BUN_EXECUTABLE ||
  (process.versions.bun ? process.execPath : null) ||
  (/(^|[\\/])bun(?:\.exe)?$/i.test(process.env.npm_execpath ?? "")
    ? process.env.npm_execpath
    : null) ||
  "bun";
const result = spawnSync(bunPath, ["audit", "--json", `--audit-level=${threshold}`], {
  encoding: "utf8",
  maxBuffer: 32 * 1024 * 1024,
  shell: false,
});
if (result.error) incomplete("Bun could not run; check BUN_EXECUTABLE or the Bun installation");
if (result.signal || result.status === null || ![0, 1].includes(result.status))
  incomplete(`Bun terminated abnormally (exit ${result.status ?? "none"})`);
let report;
try {
  report = JSON.parse(result.stdout ?? "");
} catch {
  incomplete(`Bun returned invalid JSON (exit ${result.status})`);
}
if (!report || typeof report !== "object" || Array.isArray(report))
  incomplete("Unexpected advisory response");
let supplemental;
try {
  supplemental = await auditUrlDependencies();
  for (const [name, advisories] of Object.entries(supplemental.report)) {
    if (!Array.isArray(advisories)) throw new Error("Invalid supplemental registry advisories");
    const native = report[name] ?? [];
    if (!Array.isArray(native)) throw new Error("Invalid native registry advisories");
    report[name] = [
      ...native,
      ...advisories.filter((item) => !native.some((existing) => existing.id === item.id)),
    ];
  }
} catch {
  incomplete(
    "URL dependency coverage could not be verified; install the frozen lock and check registry connectivity",
  );
}
const findings = [];
const counts = Object.fromEntries(levels.map((severity) => [severity, 0]));
for (const [name, advisories] of Object.entries(report)) {
  if (!Array.isArray(advisories)) incomplete("Unexpected advisory response");
  for (const advisory of advisories) {
    if (
      !advisory ||
      typeof advisory !== "object" ||
      !levels.includes(advisory.severity) ||
      typeof advisory.title !== "string" ||
      typeof advisory.vulnerable_versions !== "string"
    ) {
      incomplete("Malformed advisory in registry response");
    }
    counts[advisory.severity] += 1;
    const advisoryId = String(advisory.id ?? "");
    const ghsa = typeof advisory.url === "string" ? advisory.url.split("/").at(-1) : "";
    const ignored =
      allowlist.has(name) || allowlist.has(advisoryId) || (!!ghsa && allowlist.has(ghsa));
    if (levels.indexOf(advisory.severity) >= thresholdIndex)
      findings.push({ name, ...advisory, ignored });
  }
}
const advisoryCount = Object.values(counts).reduce((total, count) => total + count, 0);
if (result.status !== 0 && advisoryCount === 0) incomplete("Bun failed without an advisory report");
if (/\bskip(?:ped|ping)\b/i.test(result.stderr ?? ""))
  incomplete("Bun skipped part of the dependency registry audit");
console.log(
  `Dependency audit of bun.lock (threshold ${threshold}): ${levels.map((severity) => `${severity}=${counts[severity]}`).join(", ")}`,
);
if (supplemental.packages.length)
  console.log(`Supplemental URL dependency audit: ${supplemental.packages.join(", ")}`);
for (const finding of findings.filter((item) => item.ignored))
  console.log(`[allowlisted] ${finding.name} ${finding.id} (${finding.severity})`);
const blocking = findings.filter((item) => !item.ignored);
if (blocking.length === 0) {
  console.log(`Dependency audit PASS: no unallowlisted ${threshold}+ advisory findings`);
  process.exit(0);
}
console.error(
  `Dependency audit FAIL: ${blocking.length} blocking advisories in ${new Set(blocking.map((item) => item.name)).size} packages${softFail ? " (explicit prebuild soft-fail)" : ""}`,
);
for (const finding of blocking)
  console.error(
    `- ${finding.name} [${finding.severity}] ${finding.title} (${finding.vulnerable_versions}) ${finding.url ?? ""}`,
  );
process.exit(softFail ? 0 : 1);
