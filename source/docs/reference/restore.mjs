// Optional 2026-11-30 reference snapshot. Never runs during install, build or app startup.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";

const checkOnly = process.argv[2] === "--check";
if (process.argv.length > 3 || (process.argv[2] && !checkOnly)) {
  throw new Error("Usage: node restore.mjs [--check]");
}

const manifest = JSON.parse(readFileSync(new URL("manifest.json", import.meta.url), "utf8"));
const pending = [];
for (const [name, { bytes, sha256 }] of Object.entries(manifest)) {
  if (!/^[A-Z0-9_-]+\.json$/.test(name)) throw new Error("Invalid archive name");
  const target = join(import.meta.dirname, name);
  const data = brotliDecompressSync(readFileSync(target + ".br"), { maxOutputLength: bytes });
  if (data.length !== bytes || createHash("sha256").update(data).digest("hex") !== sha256) {
    throw new Error("Archive checksum failed: " + name);
  }
  console.log("Verified", name, bytes);
  if (checkOnly) continue;
  const entry = lstatSync(target, { throwIfNoEntry: false });
  if (!entry) pending.push({ target, data });
  else if (!entry.isFile() || entry.size !== bytes || !data.equals(readFileSync(target))) {
    throw new Error("Existing file differs. Back it up and move it first: " + target);
  }
}

// Validate the whole snapshot first. Exclusive creation also protects concurrent edits.
for (const { target, data } of pending) writeFileSync(target, data, { flag: "wx" });
if (!checkOnly) console.log("Ready. Files restored:", pending.length);
