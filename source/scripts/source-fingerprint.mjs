import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

// Content evidence for executable source/config/tests. Documentation, installed
// dependencies, runtime outputs and real dotenv files are deliberately excluded.
export function sourceFingerprint(root = path.resolve(import.meta.dirname, "..")) {
  const excluded = new Set([
    "node_modules",
    ".git",
    ".local",
    ".output",
    ".tanstack",
    ".wrangler",
    ".nitro",
    ".vinxi",
    "dist",
    "coverage",
    "test-results",
    "playwright-report",
    ".cache",
    "docs",
  ]);
  const digest = (value) => crypto.createHash("sha256").update(value).digest("hex");
  function walk(dir, prefix = "") {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .flatMap((entry) => {
        if (entry.isSymbolicLink() || excluded.has(entry.name)) return [];
        const relative = path.posix.join(prefix, entry.name);
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return walk(full, relative);
        if (
          !entry.isFile() ||
          relative.endsWith(".md") ||
          relative === "src/routeTree.gen.ts" ||
          (entry.name.startsWith(".env") && entry.name !== ".env.example")
        )
          return [];
        const bytes = fs.readFileSync(full);
        return [{ path: relative, bytes: bytes.length, sha256: digest(bytes) }];
      })
      .sort((a, b) => a.path.localeCompare(b.path));
  }
  return digest(JSON.stringify(walk(root)));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(sourceFingerprint());
}
