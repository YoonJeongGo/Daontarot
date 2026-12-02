import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createHarness, digest, readPrivateJson } from "./isolated-harness.mjs";
import { localLogoutPage } from "./local-login-return.mjs";

// One separately prepared future synthetic booking. Actual completion and all
// review writes below use real caller Auth/API/UI; no direct fixture mutation.
export async function runReviewElapsed(h) {
  const { ensure, expect, ok, reject, rpc, visit } = h;
  const fixture = readPrivateJson(h.config.reviewNativeFixtureFile);
  ensure(
    fixture.schemaVersion === 1 &&
      fixture.projectId === h.target.projectId &&
      fixture.systemIdentifier === h.target.expectedSystemIdentifier &&
      fixture.syntheticOnly &&
      fixture.fixtureSeedOnly &&
      fixture.created &&
      fixture.paymentEvidence === "NONE",
    "OWNED_REVIEW_PREPARATION_REQUIRED",
  );
  ensure(
    fixture.maximumNewBookings === 1 &&
      fixture.maximumNewReviews === 1 &&
      fixture.maximumNewFollowups === 1 &&
      fixture.customerId === h.actorId("customer_a") &&
      fixture.counselorId === h.fixture.assignedCounselorId,
    "REVIEW_FIXTURE_SCOPE_REQUIRED",
  );
  const file = h.config.reviewNativeFixtureFile + ".checks.json";
  const state = fs.existsSync(file)
    ? readPrivateJson(file)
    : {
        bookingId: fixture.bookingId,
        counselorId: fixture.counselorId,
        marker: fixture.marker,
        completed: {},
        requests: {},
        reviewBody: fixture.marker + " · 정상 완료 후 첫 후기",
        followupBody: fixture.marker + " · 상담 이후 덧붙인 경험",
      };
  ensure(
    state.bookingId === fixture.bookingId &&
      state.counselorId === fixture.counselorId &&
      state.marker === fixture.marker,
    "REVIEW_CHECKPOINT_MISMATCH",
  );
  const store = () =>
    fs.writeFileSync(file, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  const requestId = (name) => {
    state.requests[name] ??= randomUUID();
    store();
    return state.requests[name];
  };
  const proof = (h.proof.reviewElapsed = {
    requirements: ["CM-0015-02", "CM-0051-02"],
    preparedBookingSeparate: true,
    bookingPaymentEvidence: "NONE",
    newBookingWritesInHarness: 0,
    directDatabaseWrites: 0,
    clockChanges: 0,
    completedAtBackfills: 0,
    triggerBypasses: 0,
    newReviewRows: 0,
    newFollowupRows: 0,
    priorCompletedPhases: [],
    phaseModes: [],
    actualApplicationWrites: [],
  });
  const step = async (name, role, fn, fresh = false) => {
    if (fresh && state.completed[name]) {
      proof.priorCompletedPhases.push({
        name,
        priorRunId: state.completed[name].runId,
        status: "NOT_RUN_THIS_ATTEMPT",
      });
      h.proof.checks.push({
        name,
        role,
        status: "NOT_RUN",
        code: "OWNED_PHASE_ALREADY_COMPLETED",
        startedAt: new Date().toISOString(),
      });
      return;
    }
    const index = h.proof.checks.length;
    await h.step(name, role, fn);
    if (h.proof.checks[index]?.status === "PASS") {
      state.completed[name] = { runId: h.runId, at: new Date().toISOString() };
      store();
      proof.phaseModes.push({
        name,
        mode: fresh ? "NORMAL_BOUNDED_ACTIONS" : "READ_EXISTING_STATE",
      });
    }
  };
  const book = async () =>
    (
      await h.handle
        .sql`SELECT id,user_id,tarotist_id,status,payment_environment,payment_status,paid_at,memo,completed_at::text,booking_date::text,booking_time::text,duration_min,clock_timestamp()::text AS server_now,((booking_date+booking_time+duration_min*interval '1 minute') AT TIME ZONE 'Asia/Seoul')::text AS real_end,((booking_date+booking_time+duration_min*interval '1 minute') AT TIME ZONE 'Asia/Seoul')<=clock_timestamp() AS elapsed FROM public.bookings WHERE id=${fixture.bookingId}`
    )[0];
  const mine = async () =>
    ok(
      await rpc("customer_a", "get_my_booking_review", { _booking_id: fixture.bookingId }),
      "OWN_REVIEW_REQUIRED",
    );
  const extension = async () =>
    ok(
      await rpc("customer_a", "get_review_extensions", { _review_id: state.reviewId }),
      "OWN_REVIEW_EXTENSION_REQUIRED",
    );
  const library = async (
    mode = "all",
    concern = "",
    counselor = fixture.counselorId,
    role = "anonymous",
  ) =>
    ok(
      await rpc(role, "list_review_library", {
        _tarotist_id: counselor,
        _mode: mode,
        _concern: concern,
        _page: 1,
        _size: 20,
      }),
      "PUBLIC_REVIEW_LIBRARY_REQUIRED",
    );
  const publicReview = async () =>
    ok(
      await rpc("anonymous", "list_tarotist_review_extensions", {
        _tarotist_id: fixture.counselorId,
        _sort: "latest",
        _page: 1,
        _size: 20,
        _concern: "",
        _style: "",
        _followup_only: false,
      }),
      "PUBLIC_REVIEW_STATS_REQUIRED",
    );
  const route = (mode = "all", concern = "") =>
    `/reviews?tarotistId=${fixture.counselorId}&mode=${mode}&concern=${encodeURIComponent(concern)}&page=1`;
  const original = async () => ({
    bookings: digest(
      await h.handle
        .sql`SELECT to_jsonb(b) row FROM public.bookings b WHERE id<>${fixture.bookingId} ORDER BY id`,
    ),
    reviews: digest(
      await h.handle
        .sql`SELECT to_jsonb(r) row FROM private.consultation_reviews r WHERE booking_id<>${fixture.bookingId} ORDER BY id`,
    ),
  });
  const identityGuard = (b) =>
    ensure(
      b?.user_id === fixture.customerId &&
        b.tarotist_id === fixture.counselorId &&
        b.memo === fixture.marker &&
        b.duration_min === 30 &&
        b.payment_environment === "live" &&
        b.payment_status === "unpaid" &&
        b.paid_at === null,
      "OWNED_UNPAID_REVIEW_BOOKING_MISMATCH",
    );
  const mutation = async (page, match, click, label) => {
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) =>
          new URL(r.url()).origin === h.target.appOrigin &&
          new URL(r.url()).pathname.startsWith("/_server") &&
          r.request().method() === "POST" &&
          match(r.request().postData() ?? ""),
      ),
      click(),
    ]);
    h.proof.applicationRequests++;
    ensure(response.ok(), "REVIEW_ACTUAL_APP_WRITE_HTTP_FAILED");
    proof.actualApplicationWrites.push({
      label,
      status: response.status(),
      requestSha256: digest(response.request().postData()),
      secretsRetainedInPublishedEvidence: false,
    });
  };
  let ready = false;
  await step(
    "review_owned_future_fixture_real_clock_and_original_records",
    "customer_a",
    async () => {
      const b = await book();
      identityGuard(b);
      ensure(
        digest(await original()) === digest(fixture.originalRecords),
        "REVIEW_ORIGINAL_RECORDS_CHANGED",
      );
      proof.actualEndCheck = {
        serverNow: b.server_now,
        realEnd: b.real_end,
        elapsed: b.elapsed,
        status: b.status,
        completedAtPresent: b.completed_at !== null,
      };
      if (!b.elapsed)
        throw Object.assign(new Error("ACTUAL_CONSULTATION_END_NOT_REACHED"), {
          safeCode: "ACTUAL_CONSULTATION_END_NOT_REACHED",
          blocked: true,
        });
      ready = true;
    },
  );
  if (!ready) return proof;

  await step(
    "review_actual_assigned_completion_and_other_roles_denied",
    "assigned_counselor",
    async () => {
      for (const role of ["customer_a", "customer_b", "unrelated_counselor", "ops_viewer"])
        reject(
          await rpc(role, "complete_booking_consultation", { _booking_id: fixture.bookingId }),
          "UNRELATED_COMPLETION_MUST_FAIL",
        );
      const before = await book();
      ensure(
        before.status === "confirmed" && before.completed_at === null,
        "NEW_NORMAL_COMPLETION_REQUIRED",
      );
      const done = ok(
        await rpc("assigned_counselor", "complete_booking_consultation", {
          _booking_id: fixture.bookingId,
        }),
        "NORMAL_COMPLETION_RPC_REQUIRED",
      );
      const after = await book();
      identityGuard(after);
      ensure(
        done.status === "completed" &&
          after.completed_at &&
          Date.parse(after.completed_at) >= Date.parse(before.server_now) &&
          Date.parse(after.completed_at) <= Date.parse(after.server_now),
        "OBSERVED_SERVER_COMPLETED_AT_REQUIRED",
      );
      state.completedAt = after.completed_at;
      store();
      proof.completion = {
        mode: "ACTUAL_AUTH_RPC",
        serverGenerated: true,
        elapsed: after.elapsed,
        paymentStateUnchanged: true,
      };
    },
    true,
  );
  await step(
    "review_empty_followup_more_keeps_counselor_and_valid_concern",
    "anonymous",
    async () => {
      if (state.followupCreatedAt) {
        proof.phaseModes.push({
          name: "empty_before_first_followup",
          mode: "PRIOR_FIRST_WRITE_EVIDENCE_NOT_RECREATED",
        });
        return;
      }
      const page = await visit("anonymous", `/counselors/${fixture.counselorId}`);
      await page
        .getByRole("combobox", { name: "고민 태그 필터", exact: true })
        .selectOption("연애");
      const more = page.getByRole("link", { name: "후속 후기 더보기", exact: true });
      await expect(page.getByText("아직 후속 후기가 없어요.", { exact: true })).toBeVisible();
      await more.click();
      await page.waitForURL(
        (u) => u.pathname === "/reviews" && u.searchParams.get("mode") === "followup",
      );
      const url = new URL(page.url());
      ensure(
        url.searchParams.get("tarotistId") === fixture.counselorId &&
          url.searchParams.get("concern") === "연애" &&
          url.searchParams.get("page") === "1",
        "EMPTY_FOLLOWUP_LINK_FILTERS_REQUIRED",
      );
      await expect(page.getByText("조건에 맞는 후기가 없어요.", { exact: true })).toBeVisible();
    },
  );
  const openEditor = async () => {
    const page = await visit("customer_a", "/mypage");
    const editor = page.getByTestId(`booking-review-entry-${fixture.bookingId}`);
    await editor.getByRole("button", { name: "후기 작성·관리", exact: true }).click();
    await expect(editor.getByRole("radio", { name: "4점", exact: true })).toBeVisible();
    return { page, editor };
  };
  await step(
    "review_first_normal_ui_write_uses_real_completion_zero_days",
    "customer_a",
    async () => {
      const previous = await mine();
      ensure(previous.review === null, "NEW_OWNED_REVIEW_REQUIRED");
      const { page, editor } = await openEditor();
      await editor.getByRole("radio", { name: "4점", exact: true }).check();
      await editor
        .getByRole("textbox", { name: "상담 후기 (선택, 최대 1,000자)", exact: true })
        .fill(state.reviewBody);
      await mutation(
        page,
        (body) => body.includes(fixture.bookingId) && body.includes(state.reviewBody),
        () => editor.getByRole("button", { name: "후기 저장", exact: true }).click(),
        "review-first-ui-write",
      );
      await expect(editor.getByText("후기를 저장했습니다.", { exact: true })).toBeVisible();
      const value = (await mine()).review;
      ensure(
        value?.body === state.reviewBody && value.rating === 4,
        "NEW_REVIEW_PERSISTED_REQUIRED",
      );
      state.reviewId = value.id;
      const [r] = await h.handle
        .sql`SELECT created_at::text,completed_sort_at::text FROM private.consultation_reviews WHERE id=${state.reviewId}`;
      state.reviewCreatedAt = r.created_at;
      store();
      const item = (await library()).items.find((row) => row.id === state.reviewId);
      ensure(
        item?.consultationElapsed?.basis === "elapsed_24h" &&
          item.consultationElapsed.reviewDays === 0 &&
          item.consultationElapsed.followupDays === null,
        "ACTUAL_ZERO_REVIEW_DAYS_REQUIRED",
      );
      ensure(
        (await library("followup")).total === 0,
        "REGULAR_REVIEW_MUST_NOT_ENTER_FOLLOWUP_LIST",
      );
      proof.newReviewRows = 1;
    },
    true,
  );
  await step(
    "review_owned_delete_excludes_public_then_normal_restore_keeps_first_time",
    "customer_a",
    async () => {
      ensure(
        state.reviewId && !state.followupCreatedAt,
        "DELETE_CHECK_BEFORE_FIRST_FOLLOWUP_REQUIRED",
      );
      ok(
        await rpc("customer_a", "delete_booking_review", { _booking_id: fixture.bookingId }),
        "OWNED_REVIEW_DELETE_REQUIRED",
      );
      ensure(
        !(await library()).items.some((row) => row.id === state.reviewId),
        "DELETED_REVIEW_PUBLIC_LEAK",
      );
      const absent = await mine();
      ensure(absent.review === null, "DELETED_OWN_REVIEW_MUST_BE_NULL");
      const { page, editor } = await openEditor();
      await editor.getByRole("radio", { name: "4점", exact: true }).check();
      await editor
        .getByRole("textbox", { name: "상담 후기 (선택, 최대 1,000자)", exact: true })
        .fill(state.reviewBody);
      await mutation(
        page,
        (body) => body.includes(fixture.bookingId) && body.includes(state.reviewBody),
        () => editor.getByRole("button", { name: "후기 저장", exact: true }).click(),
        "same-review-normal-restoration",
      );
      await expect(editor.getByText("후기를 저장했습니다.", { exact: true })).toBeVisible();
      const [r] = await h.handle
        .sql`SELECT id,created_at::text FROM private.consultation_reviews WHERE booking_id=${fixture.bookingId}`;
      ensure(
        r.id === state.reviewId && r.created_at === state.reviewCreatedAt,
        "REVIEW_RESTORE_CHANGED_FIRST_TIMESTAMP_OR_ID",
      );
    },
    true,
  );
  await step(
    "review_normal_metadata_and_first_followup_ui_preserve_rating_count",
    "customer_a",
    async () => {
      const before = await publicReview();
      state.statsBeforeFollowup = { stats: before.stats, distribution: before.distribution };
      const current = await extension();
      ensure(current.followup === null, "FIRST_FOLLOWUP_REQUIRED");
      const { page, editor } = await openEditor();
      await editor.getByRole("checkbox", { name: "연애", exact: true }).check();
      await editor.getByRole("button", { name: "태그 저장", exact: true }).click();
      await expect(editor.getByText("후기 태그를 저장했습니다.", { exact: true })).toBeVisible();
      await editor.getByTestId("review-followup-body").fill(state.followupBody);
      await mutation(
        page,
        (body) => body.includes(state.reviewId) && body.includes(state.followupBody),
        () => editor.getByRole("button", { name: "후속 후기 저장", exact: true }).click(),
        "followup-first-ui-write",
      );
      await expect(
        editor.getByText("후속 후기를 저장했습니다. 기존 별점과 후기 수는 늘어나지 않습니다.", {
          exact: true,
        }),
      ).toBeVisible();
      const saved = await extension();
      ensure(saved.followup?.body === state.followupBody, "FOLLOWUP_PERSISTENCE_REQUIRED");
      state.followupCreatedAt = saved.followup.createdAt;
      store();
      const after = await publicReview();
      ensure(
        digest({ stats: after.stats, distribution: after.distribution }) ===
          digest(state.statsBeforeFollowup),
        "FOLLOWUP_CHANGED_STARS_OR_REVIEW_COUNT",
      );
      const item = (await library("followup", "연애")).items.find(
        (row) => row.id === state.reviewId,
      );
      ensure(
        item?.followup?.body === state.followupBody &&
          item.consultationElapsed?.reviewDays === 0 &&
          item.consultationElapsed.followupDays === 0,
        "ACTUAL_ZERO_FOLLOWUP_DAYS_REQUIRED",
      );
      proof.newFollowupRows = 1;
    },
    true,
  );
  await step(
    "review_more_all_followup_filters_detail_back_reload_direct_and_empty",
    "anonymous",
    async () => {
      const page = await visit("anonymous", `/counselors/${fixture.counselorId}`);
      await page
        .getByRole("combobox", { name: "고민 태그 필터", exact: true })
        .selectOption("연애");
      await page.getByRole("link", { name: "전체보기", exact: true }).click();
      await page.waitForURL(
        (u) => u.pathname === "/reviews" && u.searchParams.get("mode") === "all",
      );
      ensure(
        new URL(page.url()).searchParams.get("tarotistId") === fixture.counselorId &&
          new URL(page.url()).searchParams.get("concern") === "연애",
        "ALL_LINK_FILTERS_REQUIRED",
      );
      await page.goBack({ waitUntil: "domcontentloaded" });
      await page
        .getByRole("combobox", { name: "고민 태그 필터", exact: true })
        .selectOption("연애");
      await page.getByRole("link", { name: "후속 후기 더보기", exact: true }).click();
      await page.waitForURL(
        (u) => u.pathname === "/reviews" && u.searchParams.get("mode") === "followup",
      );
      const expectedUrl = page.url();
      const card = page.getByTestId("review-library-card").filter({ hasText: state.reviewBody });
      await expect(card.getByText(state.followupBody, { exact: true })).toBeVisible();
      await expect(card.getByText("상담 종료 후 24시간 이내 작성", { exact: true })).toHaveCount(2);
      await card.getByRole("link").click();
      await page.waitForURL((u) => u.pathname === `/counselors/${fixture.counselorId}`);
      await page.goBack({ waitUntil: "domcontentloaded" });
      ensure(page.url() === expectedUrl, "REVIEW_DETAIL_BACK_FILTERS_CHANGED");
      await page.reload();
      await expect(page.getByRole("combobox", { name: "후기 보기", exact: true })).toHaveValue(
        "followup",
      );
      await expect(page.getByRole("combobox", { name: "고민", exact: true })).toHaveValue("연애");
      await visit("anonymous", route("followup", "연애"));
      await expect(card.getByText(state.followupBody, { exact: true })).toBeVisible();
      await page.getByRole("combobox", { name: "고민", exact: true }).selectOption("금전");
      await expect(page.getByText("조건에 맞는 후기가 없어요.", { exact: true })).toBeVisible();
      const result = await library("followup", "연애");
      ensure(
        result.items.length === 1 &&
          result.items[0].id === state.reviewId &&
          result.items.every((row) => row.tarotistId === fixture.counselorId && row.followup?.body),
        "FILTERED_FOLLOWUP_MIXED_ROWS",
      );
      await visit(
        "anonymous",
        "/reviews?tarotistId=invalid&mode=not-a-mode&concern=not-a-tag&page=-1",
      );
      await expect(page.getByRole("combobox", { name: "후기 보기", exact: true })).toHaveValue(
        "all",
      );
      await expect(page.getByRole("combobox", { name: "고민", exact: true })).toHaveValue("");
    },
  );
  await step(
    "review_existing_null_completion_omits_elapsed_without_backfill",
    "anonymous",
    async () => {
      const [legacy] = await h.handle
        .sql`SELECT r.id,r.tarotist_id,r.body FROM private.consultation_reviews r JOIN public.bookings b ON b.id=r.booking_id JOIN public.tarotists t ON t.id=r.tarotist_id WHERE b.completed_at IS NULL AND b.payment_environment='live' AND r.deleted_at IS NULL AND r.hidden_at IS NULL AND t.is_active AND r.booking_id<>${fixture.bookingId} ORDER BY r.created_at DESC LIMIT 1`;
      ensure(legacy, "EXISTING_NULL_COMPLETION_REVIEW_REQUIRED_NO_BACKFILL");
      const item = (await library("all", "", legacy.tarotist_id)).items.find(
        (row) => row.id === legacy.id,
      );
      ensure(
        item?.consultationElapsed?.reviewDays === null &&
          item.consultationElapsed.followupDays === null,
        "NULL_COMPLETION_MUST_NOT_BECOME_ZERO",
      );
      const page = await visit(
        "anonymous",
        `/reviews?tarotistId=${legacy.tarotist_id}&mode=all&page=1`,
      );
      const card = page.getByTestId("review-library-card").filter({ hasText: legacy.body });
      await expect(card).toHaveCount(1);
      await expect(card.getByText(/상담 종료 후/)).toHaveCount(0);
      proof.nullCompletion = {
        existingReviewIdSha256: digest(legacy.id),
        remainsNull: true,
        displayOmitted: true,
      };
    },
  );
  await step(
    "review_hidden_and_owned_counselor_private_publication_guards",
    "admin",
    async () => {
      ok(
        await rpc("admin", "moderate_consultation_review", {
          _review_id: state.reviewId,
          _hidden: true,
          _reason: "새 합성 후기 공개 범위 검증",
        }),
        "OWNED_REVIEW_HIDE_REQUIRED",
      );
      for (const mode of ["all", "followup"])
        ensure(
          !(await library(mode)).items.some((row) => row.id === state.reviewId),
          "HIDDEN_REVIEW_PUBLIC_LEAK",
        );
      const own = await mine();
      ensure(
        own.review?.hidden && own.review.body === state.reviewBody,
        "HIDDEN_OWNER_REVIEW_REQUIRED",
      );
      reject(
        await rpc("customer_b", "get_my_booking_review", { _booking_id: fixture.bookingId }),
        "FOREIGN_OWN_REVIEW_READ_DENIED",
      );
      reject(
        await rpc("customer_b", "get_review_extensions", { _review_id: state.reviewId }),
        "FOREIGN_PRIVATE_EXTENSION_DENIED",
      );
      ok(
        await rpc("admin", "moderate_consultation_review", {
          _review_id: state.reviewId,
          _hidden: false,
          _reason: "새 합성 후기 검증 후 공개 복원",
        }),
        "OWNED_REVIEW_RESTORE_REQUIRED",
      );
      let p = ok(
        await rpc("admin", "publication_get", { _counselor_id: fixture.counselorId }),
        "OWNED_PUBLICATION_REQUIRED",
      );
      ensure(p.active, "OWNED_COUNSELOR_EXPECTED_PUBLIC");
      ok(
        await rpc("admin", "publication_set_state", {
          _counselor_id: fixture.counselorId,
          _active: false,
          _expected_revision: p.revision,
          _review_token: p.reviewToken,
          _reason: "새 합성 후기 비공개 경계 검사",
          _confirmed: true,
          _request_id: requestId("profile-hide"),
        }),
        "OWNED_PROFILE_HIDE_REQUIRED",
      );
      for (const mode of ["all", "followup"])
        ensure((await library(mode)).total === 0, "PRIVATE_COUNSELOR_REVIEW_LEAK");
      const page = await visit("anonymous", route("followup", "연애"));
      await expect(page.getByText("조건에 맞는 후기가 없어요.", { exact: true })).toBeVisible();
      p = ok(
        await rpc("admin", "publication_get", { _counselor_id: fixture.counselorId }),
        "OWNED_PRIVATE_PUBLICATION_REQUIRED",
      );
      ok(
        await rpc("admin", "publication_set_state", {
          _counselor_id: fixture.counselorId,
          _active: true,
          _expected_revision: p.revision,
          _review_token: p.reviewToken,
          _reason: "새 합성 후기 검사 후 프로필 복원",
          _confirmed: true,
          _request_id: requestId("profile-restore"),
        }),
        "OWNED_PROFILE_RESTORE_REQUIRED",
      );
      ensure(
        (await library("followup", "연애")).items.some((row) => row.id === state.reviewId),
        "OWNED_REVIEW_VISIBLE_AFTER_PROFILE_RESTORE",
      );
    },
    true,
  );
  await step(
    "review_final_privacy_times_relogin_original_records_and_capture",
    "customer_a",
    async () => {
      const b = await book();
      identityGuard(b);
      ensure(b.completed_at === state.completedAt, "ACTUAL_COMPLETION_TIMESTAMP_CHANGED");
      const [r] = await h.handle
        .sql`SELECT r.id,r.created_at::text,e.followup_created_at::text FROM private.consultation_reviews r JOIN private.review_extensions e ON e.review_id=r.id WHERE r.booking_id=${fixture.bookingId}`;
      ensure(
        r.id === state.reviewId &&
          r.created_at === state.reviewCreatedAt &&
          Date.parse(r.followup_created_at) === Date.parse(state.followupCreatedAt),
        "FIRST_REVIEW_OR_FOLLOWUP_TIME_CHANGED",
      );
      for (const role of ["anonymous", ...h.roles]) {
        const data = await library("followup", "연애", fixture.counselorId, role);
        const item = data.items.find((row) => row.id === state.reviewId);
        ensure(
          item?.consultationElapsed?.reviewDays === 0 &&
            item.consultationElapsed.followupDays === 0,
          "ROLE_ELAPSED_PROJECTION_MISMATCH",
        );
        const json = JSON.stringify(data);
        ensure(
          !json.includes(fixture.bookingId) &&
            !json.includes(fixture.customerId) &&
            !/bookingId|booking_date|booking_time|completed_at|completedAt|customerId|phone|email/.test(
              json,
            ),
          "PUBLIC_REVIEW_PRIVATE_INFORMATION_LEAK",
        );
      }
      let page = await visit("customer_a", "/my-reviews");
      await expect(
        page.getByTestId("my-review-card").filter({ hasText: state.reviewBody }),
      ).toBeVisible();
      await localLogoutPage(h, page);
      await h.login("customer_a", h.sessions.get("customer_a"));
      ensure(
        (await extension()).followup?.body === state.followupBody,
        "REAL_RELOGIN_FOLLOWUP_PERSISTENCE_REQUIRED",
      );
      page = await visit("anonymous", route("followup", "연애"));
      const card = page.getByTestId("review-library-card").filter({ hasText: state.reviewBody });
      await expect(card.getByText("상담 종료 후 24시간 이내 작성", { exact: true })).toHaveCount(2);
      for (const width of [390, 1365]) {
        await page.setViewportSize({ width, height: 1000 });
        ensure(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
          "REVIEW_HORIZONTAL_OVERFLOW",
        );
        await h.screenshot("anonymous", `review-elapsed-public-${width}`);
      }
      ensure(
        digest(await original()) === digest(fixture.originalRecords),
        "EXISTING_BOOKING_REVIEW_RECORDS_CHANGED",
      );
      const after = await publicReview();
      ensure(
        digest({ stats: after.stats, distribution: after.distribution }) ===
          digest(state.statsBeforeFollowup),
        "FOLLOWUP_OR_VISIBILITY_CHANGED_FINAL_STARS",
      );
      proof.final = {
        actualZeroDayReview: true,
        actualZeroDayFollowup: true,
        firstTimestampsPreserved: true,
        priorRecordsPreserved: true,
        customerPrivateDataExcluded: true,
        ratingAndCountUnaffectedByFollowup: true,
        automaticCaptureWidths: [390, 1365],
        humanVisualReview: "NOT_RUN_BY_HARNESS",
        realPaymentTransactions: 0,
      };
    },
  );
  return proof;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    const i = process.argv.indexOf("--config");
    h = await createHarness({
      configPath: i >= 0 ? process.argv[i + 1] : process.argv[2],
      label: "review-elapsed",
      minimumSql: 152,
    });
    await h.ready();
    await runReviewElapsed(h);
  } catch (error) {
    if (h)
      await h.step("review_elapsed_unexpected", "customer_a", async () => {
        throw error;
      });
    else
      console.log(
        JSON.stringify({
          status: "NOT_RUN",
          code: error.safeCode ?? error.code ?? "REVIEW_PREFLIGHT_FAILED",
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
