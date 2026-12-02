import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { app, createHarness, digest, readPrivateJson } from "./isolated-harness.mjs";

const ASSET = "daon-synthetic-video-v1";
const MEDIA = "/test-media/daon-synthetic-video.webm";
const DURATION = 11817;
const ASSET_SHA = "8e877798a4fb35e0cf723a3790987f3e5ae0cd52c2bbae50e9ffb5eb18b041e2";

// Only caller-authenticated application/RPC writes to one owned synthetic video.
// SQL is read-only observation. No provider, external media, resets or old-content writes.
export async function runVideos(h) {
  const { ensure, expect, ok, rpc, step, visit } = h;
  const statePath = path.join(h.config.outputDirectory, "videos-owned-flow.local-secret.json");
  const freshFixture = !fs.existsSync(statePath);
  const state = freshFixture
    ? {
        schemaVersion: 1,
        projectId: h.target.projectId,
        syntheticOnly: true,
        adminId: h.actorId("admin"),
        ownerA: h.actorId("customer_a"),
        ownerB: h.actorId("customer_b"),
        marker: "합성 영상 " + h.runId,
        videoId: null,
        attempts: [],
      }
    : readPrivateJson(statePath);
  ensure(
    state.schemaVersion === 1 &&
      state.projectId === h.target.projectId &&
      state.syntheticOnly === true &&
      state.adminId === h.actorId("admin") &&
      state.ownerA === h.actorId("customer_a") &&
      state.ownerB === h.actorId("customer_b"),
    "VIDEO_OWNED_STATE_MISMATCH",
  );
  const save = () =>
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  save();
  const attempt = {
    runId: h.runId,
    sourceFingerprint: h.proof.sourceFingerprint,
    requests: { concurrent1: randomUUID(), concurrent2: randomUUID(), stale: randomUUID() },
    appRequests: [],
  };
  state.attempts.push(attempt);
  save();
  h.proof.videos = {
    syntheticOnly: true,
    freshFixture,
    videoCountLimit: 1,
    videosCreatedThisRun: 0,
    directDatabaseWrites: 0,
    externalMediaRequests: 0,
    operatingContentAcquired: false,
    assetDurationMs: DURATION,
    assetSha256: ASSET_SHA,
    applicationMutations: [],
    unpublishScope:
      "catalog/detail/progress visibility; bundled public test bytes are not private media",
  };
  const admin = async () =>
    ok(await rpc("admin", "video_list", { _manage: true }), "VIDEO_ADMIN_LIST");
  const managed = async () => {
    ensure(state.videoId, "OWNED_VIDEO_REQUIRED");
    const item = (await admin()).items.find((v) => v.id === state.videoId);
    ensure(item && item.title === state.marker && item.assetKey === ASSET, "OWNED_VIDEO_CHANGED");
    return item;
  };
  const progress = async (role = "customer_a") =>
    ok(await rpc(role, "video_progress_get", { _video_id: state.videoId }), "VIDEO_PROGRESS_READ");
  const history = async (role = "customer_a") =>
    ok(await rpc(role, "video_my_history"), "VIDEO_HISTORY_READ");
  const reject = (result, code, expected) => {
    h.reject(result, code);
    if (expected) ensure(JSON.stringify(result.data).includes(expected), code + "_ERROR_KIND");
  };
  const catalogBefore = (await admin()).items;
  const recovered = catalogBefore.filter((v) => v.title === state.marker);
  ensure(recovered.length <= 1, "OWNED_VIDEO_DUPLICATED");
  if (!state.videoId && recovered[0]) {
    const [audit] = await h.handle.sql`SELECT count(*)::integer count FROM private.video_audit
      WHERE video_id=${recovered[0].id} AND action='create' AND actor_id=${state.adminId}`;
    ensure(audit.count === 1 && recovered[0].assetKey === ASSET, "OWNED_VIDEO_RECOVERY_MISMATCH");
    state.videoId = recovered[0].id;
    save();
  }
  if (state.videoId) await managed();
  const original = {};
  for (const table of [
    "public.bookings",
    "public.consultation_notes",
    "public.profiles",
    "private.inquiry_messages",
    "private.consultation_reviews",
    "private.qna_questions",
  ])
    original[table] = digest(
      (
        await h.handle.sql.unsafe(
          `SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text),'[]'::jsonb) data FROM ${table} x`,
        )
      )[0].data,
    );
  const otherVideosBefore = digest(
    (
      await h.handle.sql`SELECT COALESCE(jsonb_agg(to_jsonb(v) ORDER BY v.id),'[]'::jsonb) data
    FROM private.video_catalog v WHERE v.id IS DISTINCT FROM ${state.videoId}::uuid`
    )[0].data,
  );
  const otherProgressBefore = digest(
    (
      await h.handle
        .sql`SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.owner_id,p.video_id),'[]'::jsonb) data
    FROM private.video_progress p WHERE p.video_id IS DISTINCT FROM ${state.videoId}::uuid`
    )[0].data,
  );

  async function hydrated(locator) {
    await expect
      .poll(() =>
        locator.evaluate((el) => {
          const ready = Object.keys(el).some(
            (k) => k.startsWith("__reactProps$") && typeof el[k].onClick === "function",
          );
          const form = el.closest("form");
          return (
            ready ||
            (el.type === "submit" &&
              form &&
              Object.keys(form).some(
                (k) => k.startsWith("__reactProps$") && typeof form[k].onSubmit === "function",
              ))
          );
        }),
      )
      .toBe(true);
  }
  async function applicationClick(role, locator, label) {
    const page = h.sessions.get(role).page;
    await h.fresh(role, "video-app:" + label);
    await expect(locator).toBeEnabled();
    await hydrated(locator);
    const capture = page.waitForRequest(
      (r) =>
        r.method() === "POST" &&
        new URL(r.url()).origin === h.target.appOrigin &&
        new URL(r.url()).pathname.startsWith("/_server") &&
        r.postData()?.includes("requestId"),
    );
    await locator.click();
    const request = await capture;
    const response = await request.response();
    ensure(
      response && response.status() !== 401 && response.status() < 500,
      "VIDEO_APP_REQUEST_FAILED",
    );
    const captured = {
      path: new URL(request.url()).pathname,
      contentType: request.headers()["content-type"],
      body: request.postData(),
    };
    // Request bodies contain only this synthetic video's input; never persist tokens or headers.
    ensure(
      !/access_token|refresh_token|Bearer\s/i.test(captured.body),
      "VIDEO_CAPTURE_MUST_NOT_CONTAIN_SESSION",
    );
    attempt.appRequests.push({ label, ...captured });
    h.proof.videos.applicationMutations.push({
      label,
      role,
      responseStatus: response.status(),
      requestBodySha256: digest(captured.body),
    });
    save();
    return captured;
  }
  async function adminMenu() {
    const page = await visit("admin", "/mypage");
    await page.getByRole("link", { name: "영상 관리", exact: true }).click();
    await page.waitForURL((url) => url.pathname === "/admin/videos");
    await expect(page.getByRole("heading", { name: "영상 관리", exact: true })).toBeVisible();
    await hydrated(page.getByRole("button", { name: "초안 저장", exact: true }));
    return page;
  }
  async function editor() {
    const item = await managed(),
      page = await adminMenu();
    await page
      .getByRole("button", {
        name: `${state.marker} · ${item.published ? "게시 중" : "비공개"}`,
        exact: true,
      })
      .click();
    await expect(page.getByRole("textbox", { name: "제목", exact: true })).toHaveValue(
      state.marker,
    );
    return page;
  }
  async function publish(visible, label) {
    const page = await editor();
    await page
      .getByRole("textbox", { name: "변경 사유", exact: true })
      .fill("합성 영상의 로컬 이용 흐름 확인");
    await applicationClick(
      "admin",
      page.getByRole("button", { name: visible ? "저장본 게시" : "게시 중단", exact: true }),
      label,
    );
    await expect.poll(async () => (await managed()).published).toBe(visible);
  }
  async function customerDetail(role = "customer_a") {
    const page = await visit(role, "/play");
    await page.locator("main").getByRole("link", { name: "영상", exact: true }).click();
    await page.waitForURL((url) => url.pathname === "/videos");
    await page.getByRole("heading", { name: state.marker, exact: true }).getByRole("link").click();
    await page.waitForURL((url) => url.pathname === "/videos/" + state.videoId);
    const video = page.locator("video");
    await expect(video).toHaveAttribute("src", MEDIA);
    await expect.poll(() => video.evaluate((el) => el.readyState)).toBeGreaterThanOrEqual(1);
    return { page, video };
  }
  let adminWrite,
    assetReady = false;
  try {
    await step("video_asset_and_single_owned_fixture_preflight", "admin", async () => {
      const data = fs.readFileSync(path.join(app, "public", MEDIA));
      ensure(
        data.length === 331222 && digest(data) === ASSET_SHA,
        "VIDEO_SYNTHETIC_ASSET_MISMATCH",
      );
      const [asset] = await h.handle.sql`SELECT * FROM private.video_assets WHERE key=${ASSET}`;
      ensure(
        asset && asset.media_path === MEDIA && asset.duration_ms === DURATION && asset.is_test,
        "VIDEO_REGISTRY_MISMATCH",
      );
      assetReady = true;
      h.proof.videos.writePlan = {
        maximumOwnedVideos: 1,
        originalVideosChanged: 0,
        syntheticOwners: 1,
        finalVisibility: "unpublished",
      };
    });
    await step("video_admin_mypage_create_rights_confirm_publish", "admin", async () => {
      ensure(assetReady, "VIDEO_ASSET_PREFLIGHT_REQUIRED");
      if (state.videoId && (await managed()).published)
        await publish(false, "resume_owned_unpublish");
      let page = state.videoId ? await editor() : await adminMenu();
      await page.getByRole("textbox", { name: "제목", exact: true }).fill(state.marker);
      await page
        .getByRole("textbox", { name: "소개", exact: true })
        .fill("직접 만든 짧은 무음 영상입니다.");
      await page.getByLabel("영상의 사용 권리를 확인했어요.", { exact: true }).uncheck();
      await page
        .getByRole("textbox", { name: "변경 사유", exact: true })
        .fill("합성 영상 비공개 초안 검사");
      const wasNew = !state.videoId;
      await applicationClick(
        "admin",
        page.getByRole("button", { name: "초안 저장", exact: true }),
        "draft_without_rights",
      );
      await expect
        .poll(async () => (await admin()).items.filter((v) => v.title === state.marker).length)
        .toBe(1);
      state.videoId = (await admin()).items.find((v) => v.title === state.marker).id;
      if (wasNew) h.proof.videos.videosCreatedThisRun++;
      save();
      const draft = await managed();
      ensure(!draft.rightsConfirmed && !draft.published, "VIDEO_PRIVATE_DRAFT_REQUIRED");
      reject(
        await rpc("admin", "video_publish", {
          _id: state.videoId,
          _publish: true,
          _expected_revision: draft.revision,
          _expected_publication_revision: draft.publicationRevision,
          _reason: "권리 확인 전 게시 거부 검사",
          _request_id: randomUUID(),
        }),
        "VIDEO_UNCONFIRMED_RIGHTS_DENIED",
        "VIDEO_RIGHTS_REQUIRED",
      );
      page = await editor();
      await page
        .getByRole("textbox", { name: "변경 사유", exact: true })
        .fill("직접 생성한 합성 시험 자산 권리 확인");
      await expect(page.getByRole("button", { name: "저장본 게시", exact: true })).toBeDisabled();
      await page.getByLabel("영상의 사용 권리를 확인했어요.", { exact: true }).check();
      adminWrite = await applicationClick(
        "admin",
        page.getByRole("button", { name: "초안 저장", exact: true }),
        "rights_confirmed_save",
      );
      await expect.poll(async () => (await managed()).rightsConfirmed).toBe(true);
      await publish(true, "owned_video_publish");
      const published = ok(
        await rpc("anonymous", "video_get", { _id: state.videoId }),
        "PUBLIC_VIDEO_GET",
      );
      ensure(
        published.mediaPath === MEDIA && published.durationMs === DURATION && published.isTest,
        "PUBLIC_VIDEO_ASSET_MISMATCH",
      );
      h.proof.videos.videoId = state.videoId;
    });
    await step("video_nonadmin_application_and_rpc_edit_denied", "customer_b", async () => {
      const item = await managed();
      ensure(adminWrite, "VIDEO_CAPTURED_ADMIN_WRITE_REQUIRED");
      for (const role of [
        "customer_a",
        "customer_b",
        "assigned_counselor",
        "unrelated_counselor",
        "ops_viewer",
      ]) {
        reject(
          await rpc(role, "video_list", { _manage: true }),
          "VIDEO_MANAGEMENT_DENIED",
          "SUPPORT_FORBIDDEN",
        );
        reject(
          await rpc(role, "video_save", {
            _id: item.id,
            _title: item.title,
            _introduction: item.introduction,
            _asset_key: ASSET,
            _rights_confirmed: true,
            _expected_revision: item.revision,
            _reason: "비관리자 변경 거부 검사",
            _request_id: randomUUID(),
          }),
          "VIDEO_RPC_WRITE_DENIED",
          "SUPPORT_FORBIDDEN",
        );
        await h.fresh(role, "video_actual_application_edit_denial");
        const response = await fetch(h.target.appOrigin + adminWrite.path, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(20000),
          headers: {
            "content-type": adminWrite.contentType,
            "x-tsr-serverFn": "true",
            origin: h.target.appOrigin,
            authorization: "Bearer " + h.sessions.get(role).token,
          },
          body: adminWrite.body,
        });
        h.proof.applicationRequests++;
        ensure(response.status !== 401, "AUTH401_IS_NOT_PERMISSION_EVIDENCE");
        ensure(
          (await response.text()).includes("이 작업을 할 권한이 없어요."),
          "VIDEO_APP_WRITE_PERMISSION_DENIAL_REQUIRED",
        );
      }
      ensure(digest(await managed()) === digest(item), "VIDEO_DENIED_WRITES_CHANGED_DRAFT");
      const page = await visit("customer_b", "/admin/videos");
      await expect(page.getByRole("alert")).toContainText("관리자만 이용할 수 있어요.");
      await expect(page.getByRole("textbox", { name: "제목", exact: true })).toHaveCount(0);
    });
    await step("video_real_play_pause_save_database_reload_relogin", "customer_a", async () => {
      let { page, video } = await customerDetail();
      ensure(
        Math.abs((await video.evaluate((el) => el.duration)) * 1000 - DURATION) < 100,
        "VIDEO_REAL_DURATION_MISMATCH",
      );
      await applicationClick(
        "customer_a",
        page.getByRole("button", { name: "처음부터", exact: true }),
        "restart_before_real_play",
      );
      await expect.poll(async () => (await progress()).positionMs).toBe(0);
      await expect.poll(() => video.evaluate((el) => el.currentTime)).toBeLessThan(0.1);
      await video.focus();
      await video.press("Space");
      await expect.poll(() => video.evaluate((el) => el.paused)).toBe(false);
      await expect.poll(() => video.evaluate((el) => el.currentTime)).toBeGreaterThan(1.5);
      await video.press("Space");
      await expect.poll(() => video.evaluate((el) => el.paused)).toBe(true);
      const actualPosition = Math.round((await video.evaluate((el) => el.currentTime)) * 1000);
      await expect.poll(async () => (await progress()).positionMs).toBeGreaterThan(1000);
      await expect(page.getByRole("button", { name: "위치 저장", exact: true })).toBeEnabled();
      await hydrated(page.getByRole("button", { name: "위치 저장", exact: true }));
      await page.getByRole("button", { name: "위치 저장", exact: true }).click();
      await expect
        .poll(async () => Math.abs((await progress()).positionMs - actualPosition))
        .toBeLessThan(350);
      const saved = await progress();
      const [row] = await h.handle
        .sql`SELECT position_ms,revision,deleted,content_revision FROM private.video_progress
        WHERE owner_id=${state.ownerA} AND video_id=${state.videoId}`;
      ensure(
        row &&
          row.position_ms === saved.positionMs &&
          row.revision === saved.revision &&
          !row.deleted,
        "VIDEO_DB_PROGRESS_MISMATCH",
      );
      attempt.playSaved = saved;
      save();
      await page.reload();
      video = page.locator("video");
      await expect.poll(() => video.evaluate((el) => el.readyState)).toBeGreaterThanOrEqual(1);
      await expect.poll(() => video.evaluate((el) => el.currentTime)).toBeGreaterThan(1);
      ensure(
        Math.abs((await video.evaluate((el) => el.currentTime)) * 1000 - saved.positionMs) < 350,
        "VIDEO_RELOAD_RESUME_MISMATCH",
      );
      await h.sessions.get("customer_a").context.close();
      await h.login("customer_a");
      ({ page, video } = await customerDetail());
      await expect.poll(() => video.evaluate((el) => el.currentTime)).toBeGreaterThan(1);
      ensure(
        Math.abs((await video.evaluate((el) => el.currentTime)) * 1000 - saved.positionMs) < 350,
        "VIDEO_RELOGIN_RESUME_MISMATCH",
      );
      ensure(
        (await progress()).revision === saved.revision,
        "VIDEO_READ_ONLY_RESUME_CHANGED_REVISION",
      );
      h.proof.videos.playback = {
        realMediaElement: true,
        actualPositionMs: actualPosition,
        databasePositionMs: saved.positionMs,
        paused: true,
        explicitSaveClicked: true,
        reloadResume: true,
        newAuthSessionResume: true,
      };
    });
    await step(
      "video_other_owner_history_and_owner_field_tamper_denied",
      "customer_b",
      async () => {
        ensure(
          !(await history("customer_b")).items.some((item) => item.videoId === state.videoId),
          "VIDEO_OTHER_OWNER_HISTORY_LEAK",
        );
        const other = await progress("customer_b");
        ensure(
          other.positionMs === 0 && other.revision === 0 && !other.deleted,
          "VIDEO_OTHER_OWNER_PROGRESS_LEAK",
        );
        const current = await progress();
        reject(
          await rpc("customer_b", "video_progress_delete", {
            _video_id: state.videoId,
            _expected_revision: current.revision,
            _request_id: randomUUID(),
          }),
          "VIDEO_FOREIGN_DELETE_DENIED",
          "VIDEO_NOT_FOUND",
        );
        reject(
          await rpc("customer_b", "video_progress_save", {
            _video_id: state.videoId,
            _position_ms: 5000,
            _content_revision: current.contentRevision,
            _expected_revision: current.revision,
            _request_id: randomUUID(),
            _owner_id: state.ownerA,
          }),
          "VIDEO_OWNER_ARGUMENT_DENIED",
        );
        ensure(
          digest(await progress()) === digest(current),
          "VIDEO_OTHER_OWNER_TAMPER_CHANGED_PROGRESS",
        );
        const page = await visit("customer_b", "/videos/history");
        await expect(page.getByTestId("video-history-" + state.videoId)).toHaveCount(0);
      },
    );
    await step("video_mobile_desktop_large_font_capture", "customer_a", async () => {
      const { page } = await customerDetail();
      for (const width of [390, 1365]) {
        await page.setViewportSize({ width, height: 900 });
        await h.screenshot("customer_a", "video-player-" + width);
        ensure(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          "VIDEO_HORIZONTAL_OVERFLOW",
        );
      }
      await page.setViewportSize({ width: 390, height: 900 });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      await h.screenshot("customer_a", "video-player-390-font200");
      ensure(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        "VIDEO_LARGE_FONT_OVERFLOW",
      );
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "";
      });
      await page
        .getByRole("navigation", { name: "영상 메뉴" })
        .getByRole("link", { name: "내 시청 기록", exact: true })
        .click();
      const card = page.getByTestId("video-history-" + state.videoId);
      await expect(card.getByRole("link", { name: "이어보기", exact: true })).toHaveAttribute(
        "href",
        "/videos/" + state.videoId,
      );
      await h.screenshot("customer_a", "video-history-390");
      const adminPage = await editor();
      await adminPage.setViewportSize({ width: 390, height: 900 });
      await h.screenshot("admin", "video-admin-390");
      ensure(
        await adminPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        "VIDEO_ADMIN_OVERFLOW",
      );
    });
    await step(
      "video_concurrent_progress_one_cas_winner_and_same_request_replay",
      "customer_a",
      async () => {
        // Leave the player to stop its legitimate periodic autosave before the explicit race.
        await visit("customer_a", "/videos/history");
        const before = await progress();
        attempt.concurrent = [
          {
            _video_id: state.videoId,
            _position_ms: 4000,
            _content_revision: before.contentRevision,
            _expected_revision: before.revision,
            _request_id: attempt.requests.concurrent1,
          },
          {
            _video_id: state.videoId,
            _position_ms: 5000,
            _content_revision: before.contentRevision,
            _expected_revision: before.revision,
            _request_id: attempt.requests.concurrent2,
          },
        ];
        save();
        const results = await Promise.all(
          attempt.concurrent.map((payload) => rpc("customer_a", "video_progress_save", payload)),
        );
        ensure(results.filter((result) => result.ok).length === 1, "VIDEO_CAS_ONE_WINNER_REQUIRED");
        reject(
          results.find((result) => !result.ok),
          "VIDEO_CAS_STALE_DENIED",
          "VIDEO_CONFLICT",
        );
        attempt.winningSave = attempt.concurrent[results.findIndex((result) => result.ok)];
        save();
        const after = await progress();
        ensure(
          after.revision === before.revision + 1 &&
            after.positionMs === attempt.winningSave._position_ms,
          "VIDEO_CAS_DB_MISMATCH",
        );
        const replays = await Promise.all(
          [1, 2].map(() => rpc("customer_a", "video_progress_save", attempt.winningSave)),
        );
        ensure(
          replays.every((result) => result.ok && result.data.revision === after.revision),
          "VIDEO_PROGRESS_REPLAY_FAILED",
        );
        ensure(
          (await progress()).revision === after.revision,
          "VIDEO_PROGRESS_REPLAY_DUPLICATED_WRITE",
        );
        attempt.beforeDelete = after;
        save();
        h.proof.videos.concurrency = {
          success: 1,
          conflict: 1,
          duplicateReplays: 2,
          extraRevisionFromReplay: 0,
        };
      },
    );
    await step(
      "video_unpublish_hides_detail_but_owner_can_delete_minimal_history",
      "customer_a",
      async () => {
        ensure(attempt.winningSave && attempt.beforeDelete, "VIDEO_CONCURRENCY_RECEIPT_REQUIRED");
        await publish(false, "owned_video_unpublish");
        for (const role of ["anonymous", "customer_a", "customer_b"]) {
          const detail = await rpc(role, "video_get", { _id: state.videoId });
          reject(detail, "VIDEO_UNPUBLISHED_DETAIL_DENIED", "VIDEO_NOT_FOUND");
          ensure(!JSON.stringify(detail.data).includes(MEDIA), "VIDEO_UNPUBLISHED_ASSET_LEAK");
        }
        const page = await visit("customer_a", "/videos/" + state.videoId);
        await expect(page.getByRole("alert")).toContainText("지금 볼 수 없는 영상이에요.");
        await expect(page.locator("video")).toHaveCount(0);
        await expect(page.locator(`a[href='${MEDIA}']`)).toHaveCount(0);
        const item = (await history()).items.find((entry) => entry.videoId === state.videoId);
        ensure(
          item &&
            item.video === null &&
            !JSON.stringify(item).includes(state.marker) &&
            !JSON.stringify(item).includes(MEDIA),
          "VIDEO_UNPUBLISHED_HISTORY_NOT_MINIMAL",
        );
        await visit("customer_a", "/videos/history");
        const card = page.getByTestId("video-history-" + state.videoId);
        await expect(card).toContainText("지금 볼 수 없는 영상이에요.");
        await expect(card.getByRole("link")).toHaveCount(0);
        await card.getByRole("button", { name: "기록 삭제", exact: true }).click();
        await applicationClick(
          "customer_a",
          card.getByRole("button", { name: "삭제 확인", exact: true }),
          "owner_delete_unavailable_history",
        );
        await expect(card).toHaveCount(0);
        const [row] = await h.handle
          .sql`SELECT position_ms,revision,deleted FROM private.video_progress
        WHERE owner_id=${state.ownerA} AND video_id=${state.videoId}`;
        ensure(
          row?.deleted && row.position_ms === 0 && row.revision === item.revision + 1,
          "VIDEO_DELETE_TOMBSTONE_REQUIRED",
        );
        attempt.deletedRevision = row.revision;
        save();
      },
    );
    await step(
      "video_republish_does_not_resurrect_deleted_progress_from_stale_save",
      "customer_a",
      async () => {
        ensure(attempt.deletedRevision && attempt.winningSave, "VIDEO_DELETION_RECEIPT_REQUIRED");
        await publish(true, "republish_for_deleted_save_guard");
        reject(
          await rpc("customer_a", "video_progress_save", attempt.winningSave),
          "VIDEO_DELETED_REQUEST_REPLAY_DENIED",
          "SUPPORT_REQUEST_CONFLICT",
        );
        reject(
          await rpc("customer_a", "video_progress_save", {
            ...attempt.winningSave,
            _request_id: attempt.requests.stale,
          }),
          "VIDEO_DELETED_STALE_CAS_DENIED",
          "VIDEO_CONFLICT",
        );
        const after = await progress();
        ensure(
          after.deleted && after.positionMs === 0 && after.revision === attempt.deletedRevision,
          "VIDEO_DELETED_PROGRESS_RESURRECTED",
        );
        ensure(
          !(await history()).items.some((entry) => entry.videoId === state.videoId),
          "VIDEO_DELETED_HISTORY_RESURRECTED",
        );
        h.proof.videos.deletion = {
          hiddenVideoOwnerDeletion: true,
          cachedOldSaveDenied: true,
          staleCasDenied: true,
          tombstonePreserved: true,
        };
      },
    );
  } finally {
    await step(
      "video_leave_owned_draft_unpublished_and_preserve_existing_data",
      "admin",
      async () => {
        if (state.videoId) {
          const item = await managed();
          if (item.published) {
            ok(
              await rpc("admin", "video_publish", {
                _id: state.videoId,
                _publish: false,
                _expected_revision: item.revision,
                _expected_publication_revision: item.publicationRevision,
                _reason: "합성 시험 종료 후 비공개 보존",
                _request_id: randomUUID(),
              }),
              "VIDEO_FINAL_UNPUBLISH",
            );
          }
          ensure(!(await managed()).published, "VIDEO_FINAL_VISIBILITY_MISMATCH");
          const [count] = await h.handle
            .sql`SELECT count(*)::integer count FROM private.video_catalog WHERE title=${state.marker}`;
          ensure(count.count === 1, "VIDEO_OWNED_COUNT_EXCEEDED");
        }
        for (const [table, expected] of Object.entries(original)) {
          const after = (
            await h.handle.sql.unsafe(
              `SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text),'[]'::jsonb) data FROM ${table} x`,
            )
          )[0].data;
          ensure(digest(after) === expected, "VIDEO_OLD_DATA_CHANGED_" + table);
        }
        const afterCatalog = (
          await h.handle.sql`SELECT COALESCE(jsonb_agg(to_jsonb(v) ORDER BY v.id),'[]'::jsonb) data
        FROM private.video_catalog v WHERE v.id IS DISTINCT FROM ${state.videoId}::uuid`
        )[0].data;
        const afterProgress = (
          await h.handle
            .sql`SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.owner_id,p.video_id),'[]'::jsonb) data
        FROM private.video_progress p WHERE p.video_id IS DISTINCT FROM ${state.videoId}::uuid`
        )[0].data;
        ensure(digest(afterCatalog) === otherVideosBefore, "VIDEO_OTHER_CATALOG_CHANGED");
        ensure(digest(afterProgress) === otherProgressBefore, "VIDEO_OTHER_PROGRESS_CHANGED");
        const [otherOwner] = await h.handle
          .sql`SELECT count(*)::integer count FROM private.video_progress
        WHERE video_id=${state.videoId}::uuid AND owner_id<>${state.ownerA}::uuid`;
        ensure(otherOwner.count === 0, "VIDEO_FOREIGN_PROGRESS_WRITTEN");
        h.proof.videos.finalUnpublished = true;
        h.proof.videos.oldContentPreserved = true;
        h.proof.videos.videoId = state.videoId;
        attempt.finishedAt = new Date().toISOString();
        save();
      },
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    const flag = process.argv.indexOf("--config");
    const configPath = flag >= 0 ? process.argv[flag + 1] : process.argv[2];
    h = await createHarness({ configPath, label: "videos", minimumSql: 132 });
    await h.ready();
    await runVideos(h);
  } catch (error) {
    if (h)
      await h.step("videos_unexpected", "admin", async () => {
        throw error;
      });
    else
      console.log(
        JSON.stringify({
          status: "NOT_RUN",
          code: error.safeCode ?? error.code ?? "HARNESS_PREFLIGHT_FAILED",
          secretsPrinted: false,
        }),
      );
    process.exitCode = 1;
  } finally {
    if (h) {
      const result = await h.finish();
      process.exitCode = result.status === "PASS" ? 0 : 1;
    }
  }
}
