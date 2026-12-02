import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { dependencies, digest, readPrivateJson } from "./isolated-harness.mjs";

// Caller must own the sole real Auth lifecycle. This module never creates a
// service-role client, resets a quota, enables a bucket or mutates old fixtures.
export async function runNewsAttachments(h) {
  const { ensure, expect, ok, reject, rpc, visit } = h;
  const role = "assigned_counselor",
    reader = "customer_a";
  const resume = h.config.newsMediaResumeReceiptFile
    ? readPrivateJson(h.config.newsMediaResumeReceiptFile)
    : null;
  if (resume)
    ensure(
      resume.syntheticOnly &&
        resume.projectId === h.target.projectId &&
        /^합성 사진 소식 /.test(resume.marker),
      "NEWS_MEDIA_RESUME_TARGET_MISMATCH",
    );
  const marker = resume?.marker ?? "합성 사진 소식 " + h.runId;
  const receipt = resume ?? {
    projectId: h.target.projectId,
    syntheticOnly: true,
    marker,
    postId: null,
    uploads: [],
    completed: [],
  };
  const step = async (name, actor, action) => {
    if (
      resume &&
      receipt.uploads.length === 3 &&
      name === "news_media_three_formats_actual_application_upload_and_private_reads"
    ) {
      h.proof.newsMediaPreviouslyVerifiedNotRerun = [
        { name, status: "NOT_RUN_THIS_RECOVERY", newObjects: 0 },
      ];
      return;
    }
    return h.step(name, actor, action);
  };
  const receiptPath =
    h.config.newsMediaResumeReceiptFile ??
    path.join(h.config.outputDirectory, `news-media-resume-${h.runId}.json`);
  const persist = () =>
    fs.writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + "\n", { mode: 0o600 });
  const getPost = async () =>
    ok(
      await rpc(role, "news_get_post", { _post_id: receipt.postId, _page: 1, _manage: true }),
      "OWN_NEWS_REQUIRED",
    ).post;
  const list = async (actor = role, manage = true) =>
    ok(
      await rpc(actor, "news_media_list", { _post_id: receipt.postId, _manage: manage }),
      "NEWS_MEDIA_LIST_REQUIRED",
    );
  async function ownEditor() {
    const page = await visit(role, "/counselor-news");
    const row = page.getByTestId("news-own-row").filter({ hasText: marker });
    const acceptDiscard = (dialog) => dialog.accept().catch(() => {});
    page.on("dialog", acceptDiscard);
    try {
      await row.getByRole("button", { name: "편집", exact: true }).click();
    } finally {
      page.off("dialog", acceptDiscard);
    }
    await expect(page.getByTestId("news-title")).toHaveValue(marker);
    return page;
  }
  const original = {};
  for (const table of ["counselor_news", "news_media", "news_reports"])
    original[table] = (
      await h.handle.sql.unsafe(
        `SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text),'[]'::jsonb) data FROM private.${table} x`,
      )
    )[0].data.filter((x) => !resume || (x.id !== resume.postId && x.post_id !== resume.postId));
  h.proof.newsMediaWritePlan = {
    newPosts: resume ? 0 : 1,
    inputFormats: ["png", "jpeg", "webp"],
    maximumNewObjects: 3 - (resume?.uploads.length ?? 0),
    maximumNewReports: 1,
    reportActor: "customer_b_only_if_natural_quota",
    noQuotaReset: true,
  };
  if (resume && h.config.newsMediaRecoveryPhase === "delete") {
    h.proof.newsMediaPreviouslyVerifiedNotRerun = {
      uploads: "PRIOR_RUN_ONLY",
      publishReorderRemoveRepublish: "PRIOR_RUN_ONLY",
      searchAndFourWidths200percent: "PRIOR_INTERRUPTED_RUN_ONLY",
      moderation: "BLOCKED_EXISTING_REPORT_QUOTA",
    };
    h.proof.newsMediaWritePlan = {
      newPosts: 0,
      maximumNewObjects: 0,
      maximumNewReports: 0,
      deleteExistingTaggedPostOnly: true,
    };
    await h.step("news_media_delete_existing_unpublished_post_and_revoke", role, async () => {
      const post = await getPost();
      ensure(post.title === marker && !post.published, "EXACT_UNPUBLISHED_RESUME_POST_REQUIRED");
      const media = await list();
      ensure(media.items.length === 2, "EXACT_EXISTING_TWO_ATTACHMENTS_REQUIRED");
      const page = await ownEditor();
      page.once("dialog", (dialog) => {
        void dialog.accept().catch(() => {});
      });
      await page.getByRole("button", { name: "소식 삭제", exact: true }).click();
      await expect(page.getByTestId("news-publication")).toHaveCount(0);
      for (const actor of [role, reader, "anonymous"])
        reject(
          await rpc(actor, "news_media_resolve", {
            _post_id: receipt.postId,
            _id: media.items[0].id,
            _manage: actor === role,
          }),
          "DELETED_NEWS_MEDIA_DENIED",
        );
      for (const table of Object.keys(original)) {
        const rows = (
          await h.handle.sql.unsafe(
            `SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text),'[]'::jsonb) data FROM private.${table} x`,
          )
        )[0].data;
        const hashes = new Set(rows.map(digest));
        ensure(
          original[table].every((row) => hashes.has(digest(row))),
          "EXISTING_NEWS_ROW_CHANGED",
        );
      }
      receipt.completed.push("deleted");
      persist();
      h.proof.newsMediaDeleteRecovery = {
        deleted: true,
        ownerAndPublicRevoked: true,
        oldRowsPreserved: true,
        uploadsThisRun: 0,
        providerCalls: 0,
      };
    });
    return;
  }
  await step("news_media_saved_owned_draft_preflight", role, async () => {
    if (receipt.postId) {
      const p = await getPost();
      ensure(p.title === marker, "NEWS_MEDIA_RESUME_POST_MISMATCH");
      const [row] = await h.handle
        .sql`SELECT author_id FROM private.counselor_news WHERE id=${receipt.postId}`;
      ensure(row?.author_id === h.actorId(role), "NEWS_MEDIA_RESUME_OWNER_REQUIRED");
      return;
    }
    const [quota] = await h.handle
      .sql`SELECT count(*)::int count FROM private.counselor_news WHERE author_id=${h.actorId(role)} AND created_at>now()-interval '24 hours'`;
    ensure(quota.count < 10, "NEWS_MEDIA_NEW_POST_QUOTA_INSUFFICIENT");
    const page = await visit(role, "/counselor-news");
    await page.getByTestId("news-title").fill(marker);
    await page.getByTestId("news-body").fill(marker + " 게시할 본문");
    await page.getByTestId("news-save").click();
    await expect(page.getByTestId("news-publication")).toHaveText("미게시 초안");
    const matches = ok(
      await rpc(role, "news_list_posts", { _query: marker, _page: 1, _manage: true }),
      "NEW_NEWS_FIND",
    ).items;
    ensure(matches.length === 1 && matches[0].title === marker, "EXACT_NEW_NEWS_REQUIRED");
    receipt.postId = matches[0].id;
    persist();
  });
  await step(
    "news_media_three_formats_actual_application_upload_and_private_reads",
    role,
    async () => {
      ensure(receipt.postId, "NEWS_MEDIA_POST_REQUIRED");
      for (const actor of ["anonymous", "customer_b", "unrelated_counselor", "ops_viewer"])
        reject(
          await rpc(actor, "news_media_list", { _post_id: receipt.postId, _manage: true }),
          "FOREIGN_NEWS_DRAFT_MEDIA_DENIED",
        );
      reject(
        await rpc("customer_b", "news_media_upload_check", {
          _post_id: receipt.postId,
          _expected_revision: (await getPost()).revision,
          _request_id: randomUUID(),
          _source_sha256: "a".repeat(64),
        }),
        "FOREIGN_NEWS_UPLOAD_DENIED",
      );
      const formats = [
        { name: "png", mime: "image/png", color: "#6366f1" },
        { name: "jpeg", mime: "image/jpeg", color: "#db2777" },
        { name: "webp", mime: "image/webp", color: "#16a34a" },
      ];
      const sharp = dependencies("sharp");
      for (let index = receipt.uploads.length; index < formats.length; index++) {
        const format = formats[index];
        const bytes = await sharp({
          create: { width: 160, height: 100, channels: 3, background: format.color },
        })
          .toFormat(format.name)
          .toBuffer();
        const page = await ownEditor();
        await page.locator('input[type="file"]').setInputFiles({
          name: `synthetic-${index}.${format.name}`,
          mimeType: format.mime,
          buffer: bytes,
        });
        await page.getByRole("button", { name: "사진 추가", exact: true }).click();
        await expect.poll(async () => (await list()).items.length).toBe(index + 1);
        await expect(page.getByRole("img", { name: /첨부 사진/ })).toHaveCount(index + 1);
        await expect(
          page.getByRole("img", { name: `첨부 사진 ${index + 1}`, exact: true }),
        ).toBeVisible();
        ensure(
          await page
            .getByRole("img", { name: `첨부 사진 ${index + 1}`, exact: true })
            .evaluate((el) => el.complete && el.naturalWidth > 0),
          "NEWS_IMAGE_BROWSER_DECODE_REQUIRED",
        );
        const items = (await list()).items;
        receipt.uploads.push({ id: items[index].id, inputFormat: format.name });
        persist();
      }
      const owned = await list();
      ensure(owned.items.length === 3, "THREE_PRIVATE_IMAGES_REQUIRED");
      reject(
        await rpc("anonymous", "news_media_list", { _post_id: receipt.postId, _manage: false }),
        "UNPUBLISHED_IMAGES_PRIVATE",
      );
      await h.screenshot(role, "news-draft-three-photos");
    },
  );
  await step("news_media_publish_snapshot_order_remove_republish", role, async () => {
    ensure(receipt.uploads.length === 3, "NEWS_MEDIA_UPLOADS_REQUIRED");
    let page = await ownEditor();
    if (!(await getPost()).published) {
      await page.getByTestId("news-publish").click();
      await expect(page.getByTestId("news-publication")).toHaveText("게시 중");
    }
    await expect
      .poll(async () => {
        const read = await rpc("anonymous", "news_media_list", {
          _post_id: receipt.postId,
          _manage: false,
        });
        return read.ok ? read.data.items.length : -1;
      })
      .toBe(3);
    const firstOrder = (await list("anonymous", false)).items.map((x) => x.id);
    await page.getByRole("button", { name: "사진 1 아래로", exact: true }).click();
    await expect
      .poll(async () => (await list()).items.map((x) => x.id).join(","))
      .toBe([firstOrder[1], firstOrder[0], firstOrder[2]].join(","));
    ensure(
      (await list("anonymous", false)).items.map((x) => x.id).join(",") === firstOrder.join(","),
      "DRAFT_REORDER_MUST_NOT_CHANGE_PUBLIC_SNAPSHOT",
    );
    await page.getByRole("button", { name: "사진 1 빼기", exact: true }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "사진 빼기", exact: true })
      .click();
    await expect.poll(async () => (await list()).items.length).toBe(2);
    ensure(
      (await list("anonymous", false)).items.length === 3,
      "DRAFT_REMOVAL_MUST_NOT_REMOVE_PUBLISHED_IMAGE",
    );
    await page.getByTestId("news-publish").click();
    await expect(page.getByTestId("news-publication")).toHaveText("게시 중");
    await expect
      .poll(async () => {
        const read = await rpc("anonymous", "news_media_list", {
          _post_id: receipt.postId,
          _manage: false,
        });
        return read.ok ? read.data.items.length : -1;
      })
      .toBe(2);
    page = await visit(reader, "/news/" + receipt.postId);
    await expect(page.getByRole("img", { name: /첨부 사진/ })).toHaveCount(2);
    for (const img of await page.getByRole("img", { name: /첨부 사진/ }).all())
      ensure(
        await img.evaluate((el) => el.complete && el.naturalWidth > 0),
        "PUBLISHED_IMAGE_DECODE_REQUIRED",
      );
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByRole("img", { name: /첨부 사진/ })).toHaveCount(2);
    receipt.completed.push("published_order_remove_republish");
    persist();
  });
  await step("news_media_direct_long_ttl_signing_is_denied", role, async () => {
    const item = (await list()).items[0];
    ensure(item, "NEWS_MEDIA_ITEM_REQUIRED");
    const resolved = ok(
      await rpc(role, "news_media_resolve", {
        _post_id: receipt.postId,
        _id: item.id,
        _manage: true,
      }),
      "OWN_MEDIA_RESOLVE",
    );
    ensure(
      resolved.path.startsWith(h.actorId(role) + "/" + receipt.postId + "/image-"),
      "SCOPED_NEWS_OBJECT_REQUIRED",
    );
    for (const actor of ["anonymous", reader, role]) {
      const result = await h.api(actor, "/storage/v1/object/sign/news-media/" + resolved.path, {
        expiresIn: 31536000,
      });
      if (actor === "anonymous")
        ensure(
          !result.ok && [400, 401, 403, 404].includes(result.status),
          "ANONYMOUS_LONG_TTL_NEWS_SIGN_DENIED",
        );
      else reject(result, "LONG_TTL_NEWS_SIGN_DENIED");
      ensure(!result.data?.signedURL && !result.data?.signedUrl, "NO_LONG_LIVED_URL_RETURNED");
    }
  });
  await step("search_news_actual_new_public_source_and_attachment_detail", reader, async () => {
    const result = ok(
      await rpc(reader, "search_everywhere", { _query: marker, _group: "news", _page: 1 }),
      "ACTUAL_NEWS_SEARCH",
    );
    const group = result.groups.find((group) => group.kind === "news");
    const item = group?.items.find((item) => item.id === receipt.postId);
    ensure(
      item?.href === "/news/" + receipt.postId && item.title === marker,
      "ACTUAL_NEWS_SEARCH_RESULT_REQUIRED",
    );
    const page = await visit(reader, item.href);
    await expect(
      page.getByTestId("news-post").getByRole("heading", { name: marker, exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("img", { name: /첨부 사진/ })).toHaveCount(2);
  });
  await step("news_media_actual_moderation_or_explicit_quota_block", "admin", async () => {
    const [quota] = await h.handle
      .sql`SELECT count(*)::integer count FROM private.news_reports WHERE reporter_id=${h.actorId("customer_b")} AND created_at>now()-interval '24 hours'`;
    if (quota.count >= 5) {
      h.proof.newsMediaModeration = {
        status: "BLOCKED",
        code: "EXISTING_CUSTOMER_B_REPORT_QUOTA",
        actualHide: "NOT_RUN",
        accountRotated: false,
        quotaReset: false,
        pgliteEvidenceSeparate: true,
      };
      throw Object.assign(new Error("Existing report quota"), {
        blocked: true,
        safeCode: "EXISTING_CUSTOMER_B_REPORT_QUOTA",
      });
    }
    const created = ok(
      await rpc("customer_b", "news_report", {
        _post_id: receipt.postId,
        _target_kind: "post",
        _target_id: receipt.postId,
        _reason: "other",
        _detail: marker + " 합성 첨부 권한 검토",
        _request_id: randomUUID(),
      }),
      "SYNTHETIC_NEWS_REPORT",
    );
    const reports = ok(
      await rpc("admin", "news_list_reports", { _page: 1 }),
      "NEWS_REPORT_ADMIN_READ",
    );
    const report = reports.items.find((x) => x.id === created.reportId);
    ensure(report, "EXACT_NEW_REPORT_REQUIRED");
    ok(
      await rpc("admin", "news_moderate", {
        _report_id: report.id,
        _hidden: true,
        _note: marker + " 합성 숨김",
        _expected_revision: report.revision,
        _target_revision: report.targetRevision,
        _request_id: randomUUID(),
      }),
      "NEWS_ADMIN_HIDE",
    );
    reject(
      await rpc(reader, "news_media_list", { _post_id: receipt.postId, _manage: false }),
      "HIDDEN_MEDIA_LIST_DENIED",
    );
    const fresh = ok(
      await rpc("admin", "news_list_reports", { _page: 1 }),
      "NEWS_REPORT_REFRESH",
    ).items.find((x) => x.id === report.id);
    ok(
      await rpc("admin", "news_moderate", {
        _report_id: fresh.id,
        _hidden: false,
        _note: marker + " 합성 복원",
        _expected_revision: fresh.revision,
        _target_revision: fresh.targetRevision,
        _request_id: randomUUID(),
      }),
      "NEWS_ADMIN_RESTORE",
    );
    ensure((await list(reader, false)).items.length === 2, "RESTORED_PHOTOS_REQUIRED");
    h.proof.newsMediaModeration = { status: "PASS", accountRotated: false, quotaReset: false };
  });
  await step(
    "news_media_four_widths_large_font_and_unpublish_delete_revocation",
    role,
    async () => {
      const readerPage = h.sessions.get(reader).page;
      for (const width of [360, 390, 768, 1365]) {
        await readerPage.setViewportSize({ width, height: 900 });
        await visit(reader, "/news/" + receipt.postId);
        await expect(readerPage.getByRole("img", { name: /첨부 사진/ })).toHaveCount(2);
        ensure(
          await readerPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          "NEWS_PHOTO_OVERFLOW",
        );
        await h.screenshot(reader, `news-photos-${width}`);
      }
      await readerPage.setViewportSize({ width: 390, height: 900 });
      await readerPage.addStyleTag({ content: "html{font-size:32px!important}" });
      ensure(
        await readerPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        "NEWS_PHOTO_LARGE_FONT_OVERFLOW",
      );
      await h.screenshot(reader, "news-photos-200percent");
      const page = await ownEditor();
      await page.getByTestId("news-unpublish").click();
      await expect.poll(async () => !(await getPost()).published).toBe(true);
      reject(
        await rpc(reader, "news_media_list", { _post_id: receipt.postId, _manage: false }),
        "UNPUBLISHED_PHOTOS_DENIED",
      );
      const saved = (await list()).items[0];
      page.once("dialog", (dialog) => dialog.accept());
      await page.getByRole("button", { name: "소식 삭제", exact: true }).click();
      await expect(page.getByTestId("news-publication")).toHaveCount(0);
      reject(
        await rpc(role, "news_media_resolve", {
          _post_id: receipt.postId,
          _id: saved.id,
          _manage: true,
        }),
        "DELETED_NEWS_OWNER_MEDIA_DENIED",
      );
      for (const table of Object.keys(original)) {
        const rows = (
          await h.handle.sql.unsafe(
            `SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text),'[]'::jsonb) data FROM private.${table} x`,
          )
        )[0].data;
        const hashes = new Set(rows.map(digest));
        ensure(
          original[table].every((row) => hashes.has(digest(row))),
          "EXISTING_NEWS_ROW_CHANGED",
        );
      }
      receipt.completed.push("deleted");
      persist();
      h.proof.newsMediaResults = {
        inputFormats: receipt.uploads.map((x) => x.inputFormat),
        publishedPhotos: 2,
        removedFromDraft: 1,
        reordered: true,
        deleted: true,
        oldRowsPreserved: true,
        originalBytesPublic: false,
        publicBucket: false,
        signedURLsIssued: 0,
        deliveredBytesCannotBeRecalled: true,
        physicalDevice: "NOT_RUN",
      };
    },
  );
}
