// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - tanstackStart, viteReact, tailwindcss, tsConfigPaths, cloudflare (build-only),
//     componentTagger (dev-only), VITE_* env injection, @ path alias, React/TanStack dedupe,
//     error logger plugins, and sandbox detection (port/host/strictPort).
// You can pass additional config via defineConfig({ vite: { ... } }) if needed.
import { defineConfig } from "@lovable.dev/vite-tanstack-config";
import { mcpPlugin } from "@lovable.dev/mcp-js/stacks/tanstack/vite";
import { resolve } from "node:path";

const mcp = mcpPlugin();

// mcp-js 0.20.1 compares Vite's slash-normalized root with native paths.
// Normalize only the config passed to this plugin on Windows so its existing
// containment checks work without changing Vite's root or disabling guards.
if (process.platform === "win32" && typeof mcp.configResolved === "function") {
  const configResolved = mcp.configResolved;
  mcp.configResolved = function (config) {
    return configResolved.call(this, { ...config, root: resolve(config.root) });
  };
}

export default defineConfig({
  tanstackStart: {
    router: {
      routeFileIgnorePattern: "\\.(test|spec)\\.",
    },
  },
  vite: {
    // Separate stable browser dependencies from the frequently changing route manifest.
    // Do not apply these chunks to Nitro's Worker build.
    environments: {
      client: {
        build: {
          rollupOptions: {
            output: {
              manualChunks(id) {
                const file = id.replaceAll("\\", "/");
                if (/\/node_modules\/(react|react-dom|scheduler)\//.test(file)) return "react";
                if (
                  /\/node_modules\/@tanstack\/(react-router|router-core|history|react-query|query-core)\//.test(
                    file,
                  )
                )
                  return "router-query";
                if (file.includes("/node_modules/@supabase/")) return "supabase";
                if (file.includes("/node_modules/zod/")) return "validation";
              },
            },
          },
        },
      },
    },
    server: {
      fs: {
        strict: true,
        // Preserve the installed Vite defaults, then deny only the synthetic
        // sample files. SSR imports still resolve; browser source/raw URLs must not.
        deny: [
          ".env",
          ".env.*",
          "*.{crt,pem}",
          "**/.git/**",
          "**/synthetic-audio-asset.server.ts",
          "**/synthetic-dialogue-asset.server.ts",
          "**/synthetic-audio-note-zira.wav",
        ],
      },
    },
    plugins: [
      mcp,
      {
        name: "daon-worker-image-boundary",
        apply: "build",
        enforce: "pre",
        resolveId(id) {
          // Nitro's unwasm plugin emits native Worker modules in the server output.
          if (id.startsWith("@jsquash/") && id.endsWith(".wasm?module"))
            return { id: resolve("node_modules", id), external: true };
          // Deployment uses cloudflare-module; keep native codecs out of that bundle.
          // Local Node development continues to use the complete sharp decoder.
          if (
            id === "@/server/avatar-image" ||
            /\/server\/avatar-image(?:\.ts)?(?:\?.*)?$/.test(id.replaceAll("\\", "/"))
          )
            return resolve("src/server/avatar-image-worker.ts");
        },
      },
    ],
  },
});
