import { createHarness, dependencies, readPrivateJson } from "./isolated-harness.mjs";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export async function runAvatars(h) {
  const { step, ensure, expect, visit } = h;
  const sharp = dependencies("sharp");
  const account = readPrivateJson(h.config.accountsFile);
  const role = "customer_a";
  const uid = h.actorId(role);
  const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
  const profile = async () =>
    (await h.handle.sql`SELECT avatar_url FROM public.profiles WHERE user_id=${uid}`)[0]
      ?.avatar_url;
  const originalPath = await profile();
  const created = [];
  h.proof.avatar = { originalPreserved: true, normalFormats: [], createdCount: 0 };
  async function storage(actor, route, body, method = "POST", extra = {}) {
    await h.fresh(actor, "avatar-storage");
    const res = await fetch(h.target.apiUrl + "/storage/v1/" + route, {
      method,
      headers: {
        apikey: account.publishableKey,
        authorization: "Bearer " + h.sessions.get(actor).token,
        ...extra,
      },
      body,
      redirect: "error",
    });
    h.proof.localApiRequests++;
    ensure(res.status !== 401, "AUTH401_IS_NOT_PERMISSION_EVIDENCE");
    return res;
  }
  for (const format of ["png", "jpeg", "webp"])
    await step("normal_avatar_upload_display_" + format, role, async () => {
      const page = await visit(role, "/mypage");
      await expect(
        page.getByRole("button", { name: "프로필 사진 변경", exact: true }),
      ).toBeEnabled();
      const bytes = await sharp({
        create: {
          width: 80,
          height: 60,
          channels: 4,
          background: { r: 35, g: 100, b: 180, alpha: 0.45 },
        },
      })
        [format]()
        .withMetadata({ orientation: format === "jpeg" ? 6 : 1 })
        .toBuffer();
      const previous = await profile();
      const capture = page.waitForRequest(
        (request) =>
          request.method() === "POST" &&
          new URL(request.url()).pathname.startsWith("/_server") &&
          request.postDataBuffer()?.includes(Buffer.from('name="avatar"')),
      );
      await page.locator("input[type=file]").setInputFiles({
        name: "synthetic-avatar." + format,
        mimeType: "image/" + format,
        buffer: bytes,
      });
      await expect.poll(profile, { timeout: 20000 }).not.toBe(previous);
      const uploadRequest = await capture;
      const saved = await profile();
      ensure(saved.startsWith(uid + "/avatar-"), "OWN_PATH_REQUIRED");
      created.push(saved);
      await expect(page.getByRole("img", { name: "프로필", exact: true })).toBeVisible();
      await expect
        .poll(() =>
          page
            .getByRole("img", { name: "프로필", exact: true })
            .evaluate((img) => img.complete && img.naturalWidth > 0),
        )
        .toBe(true);
      const response = await storage(
        role,
        "object/authenticated/avatars/" + saved,
        undefined,
        "GET",
      );
      ensure(response.ok, "STORED_BYTES_READ");
      const stored = Buffer.from(await response.arrayBuffer());
      const m = await sharp(stored).metadata();
      ensure(!m.exif && !m.icc && !m.xmp && !m.orientation, "METADATA_NOT_REMOVED");
      ensure(
        m.width === (format === "jpeg" ? 60 : 80) && m.height === (format === "jpeg" ? 80 : 60),
        "ORIENTATION_OR_DIMENSIONS",
      );
      const [grant] = await h.handle
        .sql`SELECT sha256,byte_size,consumed_at,verified_at FROM private.media_upload_grants WHERE bucket_id='avatars' AND object_path=${saved}`;
      ensure(
        grant?.consumed_at &&
          grant?.verified_at &&
          grant.sha256 === sha(stored) &&
          Number(grant.byte_size) === stored.length,
        "ACTUAL_STORAGE_HASH_MISMATCH",
      );
      h.proof.avatar.normalFormats.push({
        format,
        storedFormat: m.format,
        bytes: stored.length,
        sha256: sha(stored),
        storedHashMatched: true,
        visible: true,
      });
      // Replay the exact browser request twice, with a fresh valid identity.
      const [beforeReplay] = await h.handle
        .sql`SELECT count(*)::integer n FROM storage.objects WHERE bucket_id='avatars' AND owner_id=${uid}`;
      await h.fresh(role, "duplicate-avatar-request");
      const replay = () =>
        page.request.post(uploadRequest.url(), {
          headers: {
            authorization: "Bearer " + h.sessions.get(role).token,
            "content-type": uploadRequest.headers()["content-type"],
            "x-tsr-serverFn": "true",
            origin: h.target.appOrigin,
          },
          data: uploadRequest.postDataBuffer(),
        });
      const duplicates = await Promise.all([replay(), replay()]);
      for (const response of duplicates) {
        const body = await response.text();
        ensure(response.ok() && body.includes(saved), "DUPLICATE_REQUEST_RESULT");
      }
      const [afterReplay] = await h.handle
        .sql`SELECT count(*)::integer n FROM storage.objects WHERE bucket_id='avatars' AND owner_id=${uid}`;
      ensure(
        beforeReplay.n === afterReplay.n && (await profile()) === saved,
        "DUPLICATE_REQUEST_CREATED_OBJECT",
      );
      h.proof.avatar.normalFormats.at(-1).duplicateReplayPreserved = true;
    });
  await step("avatar_refresh_and_relogin_persistence", role, async () => {
    ensure(created.length === 3, "NORMAL_UPLOAD_PREREQUISITE");
    const saved = await profile();
    let page = await visit(role, "/mypage");
    await page.reload();
    await expect(page.getByRole("img", { name: "프로필", exact: true })).toBeVisible();
    await h.sessions.get(role).context.close();
    await h.login(role);
    page = await visit(role, "/mypage");
    await expect
      .poll(() =>
        page
          .getByRole("img", { name: "프로필", exact: true })
          .evaluate((img) => img.complete && img.naturalWidth > 0),
      )
      .toBe(true);
    ensure((await profile()) === saved, "RELOGIN_PROFILE_CHANGED");
  });
  await step("invalid_photo_preserves_current_avatar", role, async () => {
    const saved = await profile();
    ensure(created.includes(saved), "NORMAL_UPLOAD_PREREQUISITE");
    const before = await h.handle
      .sql`SELECT name FROM storage.objects WHERE bucket_id='avatars' AND owner_id=${uid} ORDER BY name`;
    const page = await visit(role, "/mypage");
    await expect(page.getByRole("button", { name: "프로필 사진 변경", exact: true })).toBeEnabled();
    await page.locator("input[type=file]").setInputFiles({
      name: "disguised.png",
      mimeType: "image/png",
      buffer: Buffer.from('<svg onload="alert(1)"/>'),
    });
    await expect(
      page.getByText("파일 내용과 형식이 일치하는 PNG, JPEG, WebP 이미지만 사용할 수 있어요", {
        exact: true,
      }),
    ).toBeVisible();
    ensure((await profile()) === saved, "INVALID_REPLACED_PROFILE");
    const after = await h.handle
      .sql`SELECT name FROM storage.objects WHERE bucket_id='avatars' AND owner_id=${uid} ORDER BY name`;
    ensure(JSON.stringify(before) === JSON.stringify(after), "INVALID_CREATED_OBJECT");
  });
  await step("raw_upload_and_overwrite_denied", role, async () => {
    const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } })
      .png()
      .toBuffer();
    for (const [actor, objectPath, method, headers] of [
      [
        role,
        uid + "/avatar-" + crypto.randomUUID() + "-" + crypto.randomUUID() + ".png",
        "POST",
        {},
      ],
      [role, created.at(-1), "PUT", { "x-upsert": "true" }],
      ["customer_b", created.at(-1), "POST", { "x-upsert": "true" }],
    ]) {
      ensure(objectPath, "NORMAL_UPLOAD_PREREQUISITE");
      const res = await storage(actor, "object/avatars/" + objectPath, bytes, method, {
        "content-type": "image/png",
        ...headers,
      });
      ensure(
        !res.ok && [400, 403, 404, 409].includes(res.status),
        "UNATTESTED_STORAGE_WRITE_ALLOWED",
      );
      await res.body?.cancel();
    }
    const before = await profile();
    const forged = await h.rpc(role, "issue_media_upload", {
      p_purpose: "avatar",
      p_object_path: uid + "/avatar-" + crypto.randomUUID() + "-" + crypto.randomUUID() + ".png",
      p_sha256: sha(bytes),
      p_bytes: bytes.length,
      p_expires_at: Math.floor(Date.now() / 1000) + 60,
      p_signature: "00".repeat(32),
      p_post_id: null,
    });
    ensure(!forged.ok, "FORGED_ATTESTATION_ALLOWED");
    ensure((await profile()) === before, "DIRECT_WRITE_CHANGED_PROFILE");
  });
  await step("foreign_photo_read_and_profile_link_denied", "customer_b", async () => {
    ensure(created.length, "NORMAL_UPLOAD_PREREQUISITE");
    const res = await storage(
      "customer_b",
      "object/authenticated/avatars/" + created.at(-1),
      undefined,
      "GET",
    );
    ensure(!res.ok, "FOREIGN_AVATAR_VISIBLE");
    await res.body?.cancel();
    const before = await profile();
    const change = await h.api(
      "customer_b",
      "/rest/v1/profiles?user_id=eq." + uid,
      { avatar_url: created[0] },
      "PATCH",
    );
    ensure(
      !change.ok || (Array.isArray(change.data) && change.data.length === 0),
      "FOREIGN_PROFILE_MODIFIED",
    );
    ensure((await profile()) === before, "FOREIGN_PROFILE_CHANGED");
  });
  h.proof.avatar.createdCount = created.length;
  if (originalPath) {
    const rows = await h.handle
      .sql`SELECT name FROM storage.objects WHERE bucket_id='avatars' AND name=${originalPath}`;
    ensure(rows.length === 1, "ORIGINAL_AVATAR_REMOVED");
  }
  fs.writeFileSync(
    path.join(h.config.outputDirectory, "avatar-owned-results-" + h.runId + ".json"),
    JSON.stringify(
      { projectId: h.target.projectId, syntheticOnly: true, created, originalPreserved: true },
      null,
      2,
    ),
  );
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    h = await createHarness({ configPath: process.argv[2], label: "avatars", minimumSql: 126 });
    await h.ready();
    await runAvatars(h);
  } finally {
    if (h) {
      const r = await h.finish();
      process.exitCode = r.status === "PASS" ? 0 : 1;
    }
  }
}
