import path from "node:path";
import { createHarness, readPrivateJson, digest } from "./isolated-harness.mjs";
import {
  localLoginAtReturn,
  localLogoutPage,
  verifyLocalEmailFailure,
} from "./local-login-return.mjs";

export async function runAudioEntry(h) {
  const { step, ensure, expect, ok, rpc } = h;
  const plan = h.config.audioSupplement;
  ensure(plan?.keyboardBookingId, "EXISTING_AUDIO_BOOKING_PLAN_REQUIRED");
  const bookingId = plan.keyboardBookingId;
  const record = readPrivateJson(h.config.audioEntryOriginalFile).notes.keyboard;
  ensure(record?.id && record.request, "ORIGINAL_AUDIO_ATTACHMENT_EVIDENCE_REQUIRED");
  const proof = (h.proof.audioEntry = {
    originalIds: ["CM-0088-01", "CM-0222-01"],
    syntheticOnly: true,
    externalKakao: "NOT_RUN",
    newBookings: 0,
    newNotes: 0,
    consentWrites: 0,
    directDatabaseWrites: 0,
    layouts: [],
    readOnlyReadyNoteChecks: 0,
    loginReturnMechanism: "ACTUAL_PRODUCT_EMAIL_FORM_AND_LOCAL_AUTH",
    physicalDevice: "NOT_RUN",
    naturalExpiry: "NOT_RUN",
    authRestorationUnitCoverage: true,
  });
  let before;
  const snapshots = async () => {
    const [row] = await h.handle.sql`
      SELECT n.id,n.state,n.booking_id,n.created_at::text,n.expires_at::text,
       n.title IS NULL title_purged,n.asset_key IS NULL asset_purged,
       clock_timestamp()::text database_now,
       (SELECT count(*)::int FROM private.audio_note_requests r
        WHERE r.booking_id=n.booking_id AND r.payload_hash IS NOT NULL) request_hashes
      FROM private.audio_notes n WHERE n.booking_id=${bookingId}`;
    ensure(row?.id === record.id, "ORIGINAL_OWNED_NOTE_REQUIRED");
    return row;
  };
  const guest = h.sessions.get("anonymous").page;
  const expectedLogin = (destination) => (url) =>
    url.pathname === "/login" && url.searchParams.get("redirectTo") === destination;
  const privateUiAbsent = async (page) => {
    await expect(page.getByTestId("audio-note-session")).toHaveCount(0);
    await expect(page.getByTestId("audio-note-booking")).toHaveCount(0);
    await expect(page.locator("audio")).toHaveCount(0);
  };
  const listVisible = async (page) => {
    await expect(page.getByRole("heading", { name: "음성 노트", exact: true })).toBeVisible();
    await expect(page.getByTestId("audio-note-booking").first()).toBeVisible();
  };
  await step("audio_original_note_and_current_database_time_read", "customer_a", async () => {
    before = await snapshots();
    proof.originalNote = {
      idHash: digest(before.id),
      bookingHash: digest(bookingId),
      createdAt: before.created_at,
      expiresAt: before.expires_at,
      observedAt: before.database_now,
      state: before.state,
      titlePurged: before.title_purged,
      assetPurged: before.asset_purged,
      retainedRequestHashes: before.request_hashes,
    };
    proof.naturalExpiry =
      Date.parse(before.database_now) < Date.parse(before.expires_at)
        ? "NOT_RUN_DEADLINE_NOT_REACHED"
        : "DUE_REQUIRES_SEPARATE_CRON_AND_ORIGINAL_REPLAY_CHECK";
  });
  await step(
    "anonymous_public_menu_then_real_local_login_returns_to_list",
    "anonymous",
    async () => {
      await guest.goto(h.target.appOrigin + "/");
      await guest.waitForFunction(() => {
        const el = document.querySelector('button[aria-label="전체 메뉴"]');
        const key = el && Object.keys(el).find((k) => k.startsWith("__reactProps$"));
        return key && typeof el[key].onClick === "function";
      });
      await guest.getByRole("button", { name: "전체 메뉴", exact: true }).click();
      await guest
        .getByRole("navigation", { name: "펼친 메뉴" })
        .getByRole("link", { name: "음성 노트", exact: true })
        .click();
      await guest.waitForURL(await expectedLogin("/audio-notes"));
      await privateUiAbsent(guest);
      await verifyLocalEmailFailure(h, guest, "customer_a");
      await localLoginAtReturn(h, guest, "customer_a");
      await guest.waitForURL((u) => u.pathname === "/audio-notes" && !u.search);
      await listVisible(guest);
      await guest.reload();
      await listVisible(guest);
      await guest.goBack();
      await guest.waitForURL((u) => u.pathname === "/");
      proof.menuReturn = "ACTUAL_EMAIL_UI_FAILURE_RETRY_REAL_AUTH_AND_BROWSER_BACK_TO_HOME";
    },
  );
  await step(
    "anonymous_direct_booking_entry_and_real_login_restore_exact_booking",
    "anonymous",
    async () => {
      await localLogoutPage(h, guest);
      await guest.goto(h.target.appOrigin + "/audio-notes?bookingId=" + bookingId);
      await guest.waitForURL(await expectedLogin("/audio-notes?bookingId=" + bookingId));
      await privateUiAbsent(guest);
      await localLoginAtReturn(h, guest, "customer_a");
      await guest.waitForURL(
        (u) => u.pathname === "/audio-notes" && u.searchParams.get("bookingId") === bookingId,
      );
      await expect(guest.getByTestId("audio-note-session")).toBeVisible();
      await expect(guest.getByTestId("audio-consent")).toContainText("내 동의: 동의함");
      await guest.reload();
      await expect(guest.getByTestId("audio-note-session")).toBeVisible();
      proof.directReturn = "FRESH_REAL_AUTH_AND_RELOAD";
    },
  );
  await step(
    "existing_valid_session_uses_destination_without_login_detour",
    "customer_a",
    async () => {
      const page = h.sessions.get("customer_a").page;
      const loginNavigations = [];
      const listener = (frame) => {
        if (frame === page.mainFrame() && new URL(frame.url()).pathname === "/login")
          loginNavigations.push(true);
      };
      page.on("framenavigated", listener);
      try {
        await h.visit("customer_a", "/audio-notes?bookingId=" + bookingId);
        await expect(page.getByTestId("audio-note-session")).toBeVisible();
        await page.reload();
        await expect(page.getByTestId("audio-note-session")).toBeVisible();
        ensure(loginNavigations.length === 0, "VALID_SESSION_LOGIN_LOOP");
      } finally {
        page.off("framenavigated", listener);
      }
    },
  );
  await step(
    "owned_browser_session_end_removes_private_audio_before_login",
    "anonymous",
    async () => {
      await guest.goto(h.target.appOrigin + "/audio-notes?bookingId=" + bookingId);
      await expect(guest.getByTestId("audio-note-session")).toBeVisible();
      await localLogoutPage(h, guest);
      await guest.waitForURL(await expectedLogin("/audio-notes?bookingId=" + bookingId));
      await privateUiAbsent(guest);
      proof.sessionEnd = "ACTUAL_LOCAL_SIGNOUT_CURRENT_BROWSER_ONLY";
    },
  );
  await step(
    "login_cancellation_message_preserves_valid_return_without_private_data",
    "anonymous",
    async () => {
      await guest.goto(
        h.target.appOrigin +
          "/login?redirectTo=" +
          encodeURIComponent("/audio-notes?bookingId=" + bookingId) +
          "&kakao_error=missing_code",
      );
      await expect(guest.getByRole("alert")).toBeVisible();
      await privateUiAbsent(guest);
      ensure(new URL(guest.url()).pathname === "/login", "CANCELLED_LOGIN_REDIRECTED");
      proof.cancellation = "LOCAL_CALLBACK_ERROR_DISPLAY_ONLY_NOT_OAUTH";
    },
  );
  await step("malformed_booking_is_removed_before_login_return", "anonymous", async () => {
    await guest.goto(
      h.target.appOrigin +
        "/audio-notes?bookingId=not-a-booking&redirectTo=https://example.invalid",
    );
    await guest.waitForURL(await expectedLogin("/audio-notes"));
    await privateUiAbsent(guest);
  });
  await step("unsafe_external_return_falls_back_after_actual_local_auth", "anonymous", async () => {
    await guest.goto(
      h.target.appOrigin +
        "/login?redirectTo=" +
        encodeURIComponent("https://example.invalid/private"),
    );
    await localLoginAtReturn(h, guest, "customer_a");
    await guest.waitForURL((u) => u.pathname === "/mypage");
    ensure(new URL(guest.url()).origin === h.target.appOrigin, "UNSAFE_RETURN_ORIGIN");
    await localLogoutPage(h, guest);
  });
  await step(
    "same_existing_booking_rechecked_for_both_participants_and_denied_to_other",
    "customer_b",
    async () => {
      for (const role of ["customer_a", "assigned_counselor"]) {
        const data = ok(
          await rpc(role, "get_audio_note", { _booking_id: bookingId }),
          "PARTICIPANT_AUDIO_READ_FAILED",
        );
        ensure(
          data.bookingId === bookingId &&
            data.note?.id === record.id &&
            data.consent.mine &&
            data.consent.peer,
          "PARTICIPANT_CURRENT_CONSENT_NOTE_REQUIRED",
        );
        proof.readOnlyReadyNoteChecks++;
      }
      const denied = await rpc("customer_b", "get_audio_note", { _booking_id: bookingId });
      ensure(
        !denied.ok && denied.status === 400 && denied.data?.message === "AUDIO_FORBIDDEN",
        "EXACT_AUTHENTICATED_AUDIO_FORBIDDEN_REQUIRED",
      );
      const page = await h.visit("customer_b", "/audio-notes?bookingId=" + bookingId);
      await expect(page.getByRole("alert")).toBeVisible();
      await privateUiAbsent(page);
    },
  );
  await step(
    "audio_actual_content_layout_keyboard_four_widths_and_200_percent_text",
    "customer_a",
    async () => {
      const page = await h.visit("customer_a", "/audio-notes?bookingId=" + bookingId);
      for (const width of [360, 390, 768, 1365]) {
        await page.setViewportSize({ width, height: 1000 });
        await expect(page.getByTestId("audio-note-session")).toBeVisible();
        await expect(page.getByTestId("audio-consent")).toBeVisible();
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth + 1,
        );
        ensure(!overflow, "AUDIO_HORIZONTAL_OVERFLOW_" + width);
        await h.screenshot("customer_a", "entry-" + width);
        proof.layouts.push({
          width,
          actualContent: true,
          horizontalOverflow: false,
          visuallyReviewed: false,
        });
      }
      await page.setViewportSize({ width: 390, height: 1000 });
      await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
      await expect(page.getByTestId("audio-consent")).toBeVisible();
      ensure(
        !(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)),
        "AUDIO_200_PERCENT_HORIZONTAL_OVERFLOW",
      );
      const list = page
        .getByTestId("audio-note-session")
        .getByRole("link", { name: "목록", exact: true });
      await list.focus();
      await expect(list).toBeFocused();
      await h.screenshot("customer_a", "entry-390-text-200");
      for (const label of ["음성 불러오기", "음성 노트 삭제"]) {
        const control = page.getByRole("button", { name: label, exact: true });
        if (await control.isVisible()) {
          await control.scrollIntoViewIfNeeded();
          ensure(
            await control.evaluate((el) => {
              const box = el.getBoundingClientRect(),
                hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
              return hit === el || el.contains(hit);
            }),
            "AUDIO_200_PERCENT_CONTROL_OCCLUDED",
          );
        }
      }
      await list.scrollIntoViewIfNeeded();
      await list.focus();
      await page.keyboard.press("Enter");
      await listVisible(page);
      proof.keyboard = "FOCUSED_LIST_LINK_ENTER_ACTUAL_NAVIGATION";
      proof.layouts.push({
        width: 390,
        textPercent: 200,
        horizontalOverflow: false,
        visuallyReviewed: false,
      });
    },
  );
  await step("audio_no_attachment_or_consent_mutation_in_entry_tests", "customer_a", async () => {
    const after = await snapshots();
    ensure(
      after.created_at === before.created_at && after.expires_at === before.expires_at,
      "AUDIO_ORIGINAL_TIME_CHANGED",
    );
    proof.after = {
      state: after.state,
      checkedAt: after.database_now,
      requestHashes: after.request_hashes,
      titlePurged: after.title_purged,
      assetPurged: after.asset_purged,
    };
    if (Date.parse(after.database_now) < Date.parse(after.expires_at))
      ensure(
        after.state === before.state &&
          after.request_hashes === before.request_hashes &&
          after.title_purged === before.title_purged &&
          after.asset_purged === before.asset_purged,
        "READY_AUDIO_UNEXPECTEDLY_CHANGED",
      );
    else proof.naturalExpiry = "DUE_REQUIRES_SEPARATE_CRON_AND_ORIGINAL_REPLAY_CHECK";
  });
  return proof;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const index = process.argv.indexOf("--config");
  const h = await createHarness({
    configPath: process.argv[index + 1],
    label: "audio-entry",
    minimumSql: 147,
  });
  try {
    await h.ready();
    await runAudioEntry(h);
  } finally {
    const proof = await h.finish();
    process.exitCode = proof.status === "PASS" ? 0 : 1;
  }
}
