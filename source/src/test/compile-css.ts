import fs from "node:fs";
import path from "node:path";
import { compile } from "tailwindcss";

/**
 * 테스트에서 실제 `src/styles.css` 를 Tailwind v4 로 컴파일한다.
 * (하드코딩한 CSS 사본이 아니라 앱이 실제로 쓰는 토큰/유틸리티를 검증하기 위함)
 */
export async function compileAppCss(candidates: string[]): Promise<string> {
  const root = process.cwd();

  const resolveCss = (id: string, base: string): string => {
    if (id.startsWith(".") || id.startsWith("/")) return path.resolve(base, id);
    if (id === "tailwindcss") return path.join(root, "node_modules/tailwindcss/index.css");
    if (id.startsWith("tailwindcss/")) return path.join(root, "node_modules", id);
    // 패키지 이름 → package.json 의 exports["."].style 진입점
    const pkgPath = path.join(root, "node_modules", id, "package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
      exports?: Record<string, { style?: string }>;
      main?: string;
    };
    const entry = pkg.exports?.["."]?.style ?? pkg.main;
    if (!entry) throw new Error(`No CSS entry for package: ${id}`);
    return path.join(root, "node_modules", id, entry);
  };

  const input = fs.readFileSync(path.join(root, "src/styles.css"), "utf8");
  const compiler = await compile(input, {
    base: path.join(root, "src"),
    loadStylesheet: async (id: string, base: string) => {
      const p = resolveCss(id, base);
      return { path: p, base: path.dirname(p), content: fs.readFileSync(p, "utf8") };
    },
  });

  return compiler.build(candidates);
}
