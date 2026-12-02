// Portable, local workerd codec verification. No Auth, SQL, provider or remote bindings.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
const source = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(source, "package.json"));
const { build } = require("esbuild");
const { Miniflare, convertV4MiniflareOptions } = require("miniflare");
const sharp = require("sharp");
const out = process.argv[2];
if (!out || !path.isAbsolute(out) || fs.existsSync(out))
  throw Error("NEW_ABSOLUTE_EVIDENCE_DIRECTORY_REQUIRED");
fs.mkdirSync(out, { recursive: true });
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const imports = new Map();
let mf;
const receipt = {
  startedAt: new Date().toISOString(),
  runtime: "local-workerd",
  purpose: "actual-source-codec-with-native-Wasm-modules",
  externalCalls: 0,
  results: [],
};
try {
  const worker = path.join(out, "worker.mjs");
  const result = await build({
    stdin: {
      contents: `import {prepareAvatarImage} from ${JSON.stringify(path.join(source, "src/server/avatar-image-worker.ts").replaceAll("\\", "/"))};export default {async fetch(req){try{const output=await prepareAvatarImage(new Uint8Array(await req.arrayBuffer()),req.headers.get('content-type'));return new Response(output.bytes,{headers:{'content-type':output.contentType}})}catch(e){return Response.json({error:e.message},{status:422})}}};`,
      resolveDir: source,
      loader: "ts",
    },
    bundle: true,
    platform: "browser",
    format: "esm",
    outfile: worker,
    alias: { "@": path.join(source, "src") },
    logLevel: "silent",
    metafile: true,
    plugins: [
      {
        name: "native-wasm-modules",
        setup(b) {
          b.onResolve({ filter: /\.wasm\?module$/ }, (args) => {
            const name = "./codec-" + imports.size + ".wasm";
            imports.set(name, require.resolve(args.path.replace("?module", "")));
            return { path: name, external: true };
          });
        },
      },
    ],
  });
  receipt.sourceInputs = Object.keys(result.metafile.inputs)
    .filter((name) => !name.includes("node_modules") && name !== "<stdin>")
    .map((name) => ({
      file: path.relative(source, path.resolve(name)),
      sha256: sha(fs.readFileSync(path.resolve(name))),
    }));
  const modules = [
    { type: "ESModule", path: worker, contents: fs.readFileSync(worker, "utf8") },
    ...[...imports].map(([name, file]) => ({
      type: "CompiledWasm",
      path: path.join(out, name),
      contents: fs.readFileSync(file),
    })),
  ];
  receipt.wasmModules = [...imports.values()].map((file) => ({
    name: path.basename(file),
    sha256: sha(fs.readFileSync(file)),
  }));
  mf = new Miniflare(
    convertV4MiniflareOptions({
      modules,
      modulesRoot: out,
      host: "127.0.0.1",
      port: 55580,
      compatibilityDate: "2025-09-24",
      compatibilityFlags: ["nodejs_compat"],
      outboundService: () => {
        receipt.externalCalls++;
        return new Response("External disabled", { status: 403 });
      },
    }),
  );
  await mf.ready;
  const create = (width = 120, height = 80) =>
    sharp({
      create: { width, height, channels: 4, background: { r: 130, g: 40, b: 80, alpha: 0.4 } },
    });
  const cases = [];
  for (const format of ["png", "jpeg", "webp"]) {
    const bytes = await create()
      [format]()
      .withMetadata({ orientation: format === "jpeg" ? 6 : 1 })
      .toBuffer();
    cases.push({
      name: "normal-" + format,
      bytes,
      mime: "image/" + format,
      ok: true,
      width: format === "jpeg" ? 80 : 120,
      height: format === "jpeg" ? 120 : 80,
      alpha: format !== "jpeg",
    });
    cases.push({
      name: "truncated-" + format,
      bytes: bytes.subarray(0, bytes.length - 10),
      mime: "image/" + format,
      ok: false,
    });
  }
  const png = await create().png().toBuffer();
  cases.push(
    { name: "mime-mismatch", bytes: png, mime: "image/jpeg", ok: false },
    { name: "svg-disguised", bytes: Buffer.from("<svg/>"), mime: "image/png", ok: false },
    { name: "empty", bytes: Buffer.alloc(0), mime: "image/png", ok: false },
    { name: "bytes-over-limit", bytes: Buffer.alloc(5242881), mime: "image/png", ok: false },
  );
  cases.push({
    name: "dimension-over-limit",
    bytes: await create(8193, 1).png().toBuffer(),
    mime: "image/png",
    ok: false,
  });
  cases.push({
    name: "pixel-over-limit",
    bytes: await create(4096, 4096).png().toBuffer(),
    mime: "image/png",
    ok: false,
  });
  cases.push({
    name: "animated-webp",
    bytes: await sharp(Buffer.from([255, 0, 0, 0, 0, 255]), {
      raw: { width: 1, height: 2, channels: 3, pageHeight: 1 },
    })
      .webp({ loop: 0, delay: [100, 100] })
      .toBuffer(),
    mime: "image/webp",
    ok: false,
  });
  cases.push({
    name: "corrupt-with-valid-signature",
    bytes: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlY8AAAAASUVORK5CYII=",
      "base64",
    ),
    mime: "image/png",
    ok: false,
  });
  cases.push({
    name: "maximum-pixel-photo",
    bytes: await create(4000, 4000).jpeg().toBuffer(),
    mime: "image/jpeg",
    ok: true,
    width: 1024,
    height: 1024,
  });
  cases.push({
    name: "normal-after-rejections",
    bytes: png,
    mime: "image/png",
    ok: true,
    width: 120,
    height: 80,
    alpha: true,
  });
  for (const test of cases) {
    const start = performance.now();
    const response = await fetch("http://127.0.0.1:55580/image", {
      method: "POST",
      headers: { "content-type": test.mime },
      body: test.bytes,
      signal: AbortSignal.timeout(20000),
    });
    const bytes = Buffer.from(await response.arrayBuffer());
    let decoded;
    let pass = response.status === (test.ok ? 200 : 422);
    if (response.ok) {
      const m = await sharp(bytes).metadata();
      decoded = {
        width: m.width,
        height: m.height,
        format: m.format,
        hasAlpha: m.hasAlpha,
        metadataRemoved: !m.exif && !m.icc && !m.xmp && !m.orientation,
      };
      pass &&=
        decoded.width === test.width &&
        decoded.height === test.height &&
        decoded.format === "png" &&
        decoded.metadataRemoved &&
        (!test.alpha || decoded.hasAlpha);
    }
    receipt.results.push({
      name: test.name,
      pass,
      status: response.status,
      elapsedMs: Math.round(performance.now() - start),
      inputBytes: test.bytes.length,
      outputBytes: bytes.length,
      outputSha256: sha(bytes),
      decoded,
      error: response.ok ? undefined : JSON.parse(bytes.toString()),
    });
  }
  receipt.status =
    receipt.results.every((result) => result.pass) && receipt.externalCalls === 0 ? "PASS" : "FAIL";
} catch (e) {
  receipt.status = "FAIL";
  receipt.error = String(e.stack);
} finally {
  if (mf) await mf.dispose();
  receipt.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(out, "receipt.json"), JSON.stringify(receipt, null, 2));
  console.log(
    JSON.stringify({ ...receipt, sourceInputs: receipt.sourceInputs?.length, output: out }),
  );
  process.exitCode = receipt.status === "PASS" ? 0 : 1;
}
