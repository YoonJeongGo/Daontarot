import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Explicit artifact identity verified from the downloaded official tarball:
// SHA-512 of the archive and name/version from its package/package.json.
// New URLs/versions require an independently verified entry; an installed
// package.json is never enough to establish the version of an omitted lock URL.
const VERIFIED_URL_PACKAGES = {
  xlsx: {
    url: "https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz",
    integrity:
      "sha512-oLDq3jw7AcLqKWH2AhCpVTZl8mf6X2YReP+Neh0SJUzV/BdZYjth94tG5toiMB1PPrYtxOCfaoUCkvtuH+3AJA==",
    version: "0.20.3",
  },
};

function parseLock(text) {
  // Bun's text lock is JSONC. Keep quoted strings intact while removing only
  // comments and trailing commas, then use JSON.parse for grammar validation.
  const uncommented = text.replace(
    /"(?:\\[\s\S]|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g,
    (token) => (token.startsWith('"') ? token : " "),
  );
  return JSON.parse(
    uncommented.replace(
      /"(?:\\[\s\S]|[^"\\])*"|,(\s*[}\]])/g,
      (token, closing) => closing ?? token,
    ),
  );
}

function dependencies(manifest) {
  return {
    ...manifest.dependencies,
    ...manifest.devDependencies,
    ...manifest.optionalDependencies,
  };
}

/** Bun 1.4.4 omits tarball URL packages from its registry audit. Query their
 * verified artifact version explicitly; never call an omitted package safe.
 * This checks version provenance, not every installed file for local tampering.
 * Unsupported artifacts or uncertain identity throw; the wrapper says INCOMPLETE.
 */
export async function auditUrlDependencies(cwd = process.cwd()) {
  const manifest = JSON.parse(readFileSync(resolve(cwd, "package.json"), "utf8"));
  const direct = Object.entries(dependencies(manifest)).filter(
    ([, spec]) => typeof spec === "string" && /^https?:\/\//i.test(spec),
  );
  const directNames = new Set(direct.map(([name]) => name));
  const lock = parseLock(readFileSync(resolve(cwd, "bun.lock"), "utf8"));
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    const match =
      Array.isArray(entry) && typeof entry[0] === "string"
        ? entry[0].match(/^(.+)@https?:\/\//i)
        : null;
    if (match && (key !== match[1] || !directNames.has(key))) {
      throw new Error("A transitive or aliased URL dependency requires explicit audit support");
    }
  }
  if (direct.length === 0) return { report: {}, packages: [] };
  if (lock.lockfileVersion !== 3 || !lock.workspaces?.[""] || !lock.packages) {
    throw new Error("Unsupported or incomplete Bun lock metadata for URL dependencies");
  }
  const lockedDirect = dependencies(lock.workspaces[""]);
  const payload = {};
  for (const [name, url] of direct) {
    if (!/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(name))
      throw new Error("Invalid URL dependency name");
    const trusted = Object.hasOwn(VERIFIED_URL_PACKAGES, name) ? VERIFIED_URL_PACKAGES[name] : null;
    if (!trusted || trusted.url !== url) {
      throw new Error("URL dependency artifact identity has not been independently verified");
    }
    const entry = lock.packages[name];
    if (
      lockedDirect[name] !== url ||
      !Array.isArray(entry) ||
      entry.length !== 3 ||
      entry[0] !== `${name}@${url}` ||
      entry[2] !== trusted.integrity
    ) {
      throw new Error("URL dependency manifest/lock URL or integrity mismatch");
    }
    const installed = JSON.parse(
      readFileSync(resolve(cwd, "node_modules", name, "package.json"), "utf8"),
    );
    if (installed.name !== name || installed.version !== trusted.version) {
      throw new Error(
        "Installed URL dependency name/version does not match the verified lock artifact",
      );
    }
    payload[name] = [trusted.version];
  }
  const response = await fetch("https://registry.npmjs.org/-/npm/v1/security/advisories/bulk", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`Supplemental registry HTTP ${response.status}`);
  const report = await response.json();
  if (
    !report ||
    typeof report !== "object" ||
    Array.isArray(report) ||
    Object.keys(report).some((name) => !directNames.has(name))
  ) {
    throw new Error("Invalid supplemental registry response");
  }
  return {
    report,
    packages: Object.entries(payload).map(([name, versions]) => `${name}@${versions[0]}`),
  };
}
