// Read-only report. No package installation, build, or network access.
import { readdirSync, existsSync, statSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const root = join(import.meta.dirname, "..");
const generated = new Set([
  ".git",
  ".local",
  "node_modules",
  ".output",
  ".wrangler",
  ".tanstack",
  ".nitro",
  ".cache",
  ".vite",
  "dist",
  "coverage",
  "test-results",
  "playwright-report",
]);
function* walk(dir, sourceOnly = false) {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, item.name);
    if (item.isDirectory() && !(sourceOnly && generated.has(item.name))) {
      yield* walk(path, sourceOnly);
    }
    if (item.isFile()) yield { path, bytes: statSync(path).size };
  }
}
const mb = (bytes) => (bytes / 1_000_000).toFixed(2) + " MB";
console.log("일반 파일 크기 합계입니다. 하드 링크나 압축에 따라 실제 디스크 사용량은 다릅니다.");
function report(label, folder) {
  const dir = join(root, folder);
  if (!existsSync(dir)) return;
  let bytes = 0;
  for (const file of walk(dir, folder === ".")) bytes += file.bytes;
  console.log(label, mb(bytes));
}

report("소스 전체 (설치·빌드 제외)", ".");
report("  └ 개발 참고 자료", "docs/reference");
report("설치 패키지", "node_modules");
report("빌드 전체", ".output");
report("  ├ 브라우저", ".output/public");
report("  └ 서버", ".output/server");

const assets = join(root, ".output/public/assets");
if (existsSync(assets)) {
  console.log("가장 큰 JS 5개 (원본 / gzip 추정, 화면마다 필요한 파일이 다릅니다)");
  const scripts = [...walk(assets)].filter((file) => file.path.endsWith(".js"));
  for (const { path, bytes } of scripts.sort((a, b) => b.bytes - a.bytes).slice(0, 5)) {
    console.log(
      mb(bytes),
      "/",
      mb(gzipSync(readFileSync(path)).length),
      path.slice(assets.length + 1),
    );
  }
}
