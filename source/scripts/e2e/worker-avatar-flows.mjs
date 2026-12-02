import fs from "node:fs";
import path from "node:path";
import { app, createHarness, dependencies, readPrivateJson, digest } from "./isolated-harness.mjs";

export async function runWorkerAvatars(h) {
  const { Miniflare, convertV4MiniflareOptions } = dependencies("miniflare");
  const sharp = dependencies("sharp");
  const account = readPrivateJson(h.config.accountsFile),
    media = readPrivateJson(h.config.mediaKeyFile);
  h.ensure(
    media.projectId === h.target.projectId &&
      media.apiUrl === h.target.apiUrl &&
      h.config.mediaApproval === true,
    "LOCAL_MEDIA_KEY_SCOPE",
  );
  const output = path.join(app, ".output/server");
  const config = JSON.parse(fs.readFileSync(path.join(output, "wrangler.json")));
  const nitro = JSON.parse(fs.readFileSync(path.join(app, ".output/nitro.json")));
  h.ensure(nitro.preset === "cloudflare-module", "ACTUAL_WORKER_BUILD_REQUIRED");
  const files = fs
    .readdirSync(output, { recursive: true })
    .filter((f) => /\.(?:mjs|js|wasm)$/.test(f))
    .sort((a, b) => (a === "index.mjs" ? -1 : b === "index.mjs" ? 1 : a.localeCompare(b)));
  const modules = files.map((f) => ({
    type: f.endsWith(".wasm") ? "CompiledWasm" : "ESModule",
    path: path.join(output, f),
    contents: fs.readFileSync(path.join(output, f), f.endsWith(".wasm") ? undefined : "utf8"),
  }));
  h.ensure(
    modules.filter((m) => m.type === "CompiledWasm").length === 3 &&
      !fs.existsSync(path.join(output, "_libs/sharp.mjs")),
    "THREE_WASM_NO_NATIVE_CODEC",
  );
  const fnFile = fs
    .readdirSync(path.join(output, "_ssr"))
    .find((f) => f.startsWith("avatar.functions-"));
  const fn = fs.readFileSync(path.join(output, "_ssr", fnFile), "utf8");
  const fnId = fn.match(/id: "([a-f0-9]{64})",\s*name: "uploadAvatarFn"/)?.[1];
  h.ensure(fnId, "BUILT_UPLOAD_HANDLER_REQUIRED");
  const workerOrigin = "http://127.0.0.1:55581";
  h.proof.workerAvatars = {
    runtime: "actual-built-cloudflare-module-in-local-workerd",
    buildDate: nitro.date,
    entrySha256: digest(fs.readFileSync(path.join(output, "index.mjs"))),
    wasmModules: 3,
    nativeSharp: false,
    externalCalls: 0,
    results: [],
  };
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      name: "daon-local-built-media",
      modules,
      modulesRoot: output,
      host: "127.0.0.1",
      port: 55581,
      compatibilityDate: config.compatibility_date,
      compatibilityFlags: config.compatibility_flags,
      bindings: {
        SUPABASE_URL: h.target.apiUrl,
        SUPABASE_PUBLISHABLE_KEY: account.publishableKey,
        DAON_MEDIA_ATTESTATION_KEY: media.keyHex,
      },
      serviceBindings: {
        ASSETS: () =>
          new Response("Static assets not used in server-handler probe", { status: 404 }),
      },
      outboundService: async (request) => {
        const u = new URL(request.url);
        if (u.origin !== h.target.apiUrl) {
          h.proof.workerAvatars.externalCalls++;
          return new Response("External disabled", { status: 403 });
        }
        h.proof.localApiRequests++;
        return fetch(u, {
          method: request.method,
          headers: request.headers,
          body: ["GET", "HEAD"].includes(request.method) ? undefined : await request.arrayBuffer(),
          redirect: "error",
        });
      },
    }),
  );
  try {
    await mf.ready;
    const uid = h.actorId("customer_a");
    const profile = async () =>
      (await h.handle.sql`SELECT avatar_url FROM public.profiles WHERE user_id=${uid}`)[0]
        .avatar_url;
    for (const format of ["png", "jpeg", "webp"])
      await h.step("built_worker_to_actual_storage_" + format, "customer_a", async () => {
        await h.fresh("customer_a", "built-worker-upload");
        const before = await profile();
        const bytes = await sharp({
          create: {
            width: 60,
            height: 40,
            channels: 4,
            background: { r: 50, g: 80, b: 150, alpha: 0.5 },
          },
        })
          [format]()
          .withMetadata({ orientation: format === "jpeg" ? 6 : 1 })
          .toBuffer();
        const form = new FormData();
        form.set("requestId", crypto.randomUUID());
        form.set("avatar", new Blob([bytes], { type: "image/" + format }), "synthetic." + format);
        const response = await fetch(workerOrigin + "/_serverFn/" + fnId, {
          method: "POST",
          headers: {
            authorization: "Bearer " + h.sessions.get("customer_a").token,
            "x-tsr-serverFn": "true",
            origin: workerOrigin,
          },
          body: form,
          redirect: "error",
        });
        const body = await response.text();
        h.proof.applicationRequests++;
        h.ensure(response.status !== 401, "AUTH401_IS_NOT_PERMISSION_EVIDENCE");
        const after = await profile();
        if (after === before)
          fs.writeFileSync(
            path.join(
              h.config.outputDirectory,
              "worker-upload-" + h.runId + "-" + format + ".local-secret.log",
            ),
            body,
            { mode: 0o600 },
          );
        h.ensure(
          response.ok && after !== before && after.startsWith(uid + "/avatar-"),
          "BUILT_WORKER_UPLOAD_NOT_SAVED",
        );
        const grant = (
          await h.handle
            .sql`SELECT sha256,byte_size,consumed_at,verified_at FROM private.media_upload_grants WHERE bucket_id='avatars' AND object_path=${after}`
        )[0];
        h.ensure(grant?.consumed_at && grant?.verified_at, "WORKER_ATTESTATION_NOT_CONFIRMED");
        const stored = await fetch(
          h.target.apiUrl + "/storage/v1/object/authenticated/avatars/" + after,
          {
            headers: {
              apikey: account.publishableKey,
              authorization: "Bearer " + h.sessions.get("customer_a").token,
            },
            redirect: "error",
          },
        );
        h.proof.localApiRequests++;
        h.ensure(stored.ok, "WORKER_STORED_READ_FAILED");
        const outputBytes = Buffer.from(await stored.arrayBuffer());
        const metadata = await sharp(outputBytes).metadata();
        h.ensure(
          digest(outputBytes) === grant.sha256 && Number(grant.byte_size) === outputBytes.length,
          "WORKER_BYTE_HASH_MISMATCH",
        );
        h.ensure(
          metadata.format === "png" && !metadata.exif && !metadata.icc && !metadata.xmp,
          "WORKER_METADATA_NOT_STRIPPED",
        );
        h.ensure(
          metadata.width === (format === "jpeg" ? 40 : 60) &&
            metadata.height === (format === "jpeg" ? 60 : 40),
          "WORKER_ORIENTATION_MISMATCH",
        );
        const page = await h.visit("customer_a", "/mypage");
        await h.expect
          .poll(() =>
            page
              .getByRole("img", { name: "프로필", exact: true })
              .evaluate((img) => img.complete && img.naturalWidth > 0),
          )
          .toBe(true);
        h.proof.workerAvatars.results.push({
          format,
          storedFormat: metadata.format,
          bytes: outputBytes.length,
          sha256: grant.sha256,
          displayed: true,
        });
      });
    await h.step("built_worker_avatar_relogin_persists", "customer_a", async () => {
      h.ensure(h.proof.workerAvatars.results.length === 3, "WORKER_NORMAL_PREREQUISITE");
      const before = await profile();
      await h.sessions.get("customer_a").context.close();
      await h.login("customer_a");
      const page = await h.visit("customer_a", "/mypage");
      await h.expect
        .poll(() =>
          page
            .getByRole("img", { name: "프로필", exact: true })
            .evaluate((img) => img.complete && img.naturalWidth > 0),
        )
        .toBe(true);
      h.ensure((await profile()) === before, "WORKER_RELOGIN_CHANGED_PROFILE");
    });
  } finally {
    await mf.dispose();
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    h = await createHarness({
      configPath: process.argv[2],
      label: "worker-avatars",
      minimumSql: 126,
    });
    await h.ready();
    await runWorkerAvatars(h);
  } finally {
    if (h) {
      const r = await h.finish();
      process.exitCode = r.status === "PASS" ? 0 : 1;
    }
  }
}
