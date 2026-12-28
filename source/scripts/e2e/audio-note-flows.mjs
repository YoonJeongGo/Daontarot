import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createHarness, digest, readPrivateJson } from "./isolated-harness.mjs";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sampleHash = "8f93f0a91603dcfa26dbaf5e1159aff85fd1e0034c1021cbe2a94072a1e5ed2b";
const labels = { customer: "customer_a", counselor: "assigned_counselor" };
const strip = (request) => ({
  url: request.url(),
  body: request.postData(),
  headers: Object.fromEntries(
    Object.entries(request.headers()).filter(
      ([key]) =>
        ![
          "authorization",
          "cookie",
          "host",
          "content-length",
          "connection",
          "accept-encoding",
        ].includes(key.toLowerCase()),
    ),
  ),
});
/** Runs only on the owner's pinned official local stack. A single completed, explicitly
 * allowlisted synthetic booking is supplied by config; no booking/payment/account writes. */
export async function runAudioNotes(h) {
  const { ensure, expect, step, ok, rpc, visit } = h,
    bookingId = h.config.audioBookingId;
  ensure(uuid.test(bookingId ?? ""), "EXPLICIT_AUDIO_BOOKING_REQUIRED");
  const stateFile = path.join(h.config.outputDirectory, "audio-note-owned-flow.local-secret.json");
  const state = fs.existsSync(stateFile)
    ? readPrivateJson(stateFile)
    : {
        schemaVersion: 1,
        projectId: h.target.projectId,
        bookingId,
        actorId: h.actorId(labels.customer),
        marker: "합성 음성 " + h.runId.slice(0, 19),
        created: false,
        attachmentRequest: null,
        runs: [],
      };
  ensure(
    state.schemaVersion === 1 &&
      state.projectId === h.target.projectId &&
      state.bookingId === bookingId &&
      state.actorId === h.actorId(labels.customer),
    "AUDIO_STATE_OWNERSHIP_MISMATCH",
  );
  const save = () =>
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  const proof = (h.proof.audioNotes = {
    syntheticOnly: true,
    microphoneCalls: 0,
    externalSttCalls: 0,
    externalAiCalls: 0,
    newAccounts: 0,
    newBookings: 0,
    directSqlWrites: 0,
    notificationsCreated: 0,
    actualSample: {
      voice: "Offline Microsoft Zira Desktop",
      language: "en-US",
      sha256: sampleHash,
      durationMs: 5960,
      bytes: 190766,
    },
    productionRetentionPolicy: "NOT_APPROVED",
    trialRetentionSeconds: 86400,
    originalRequirementIds: [
      "CM-0083-07",
      "CM-0088-01",
      "CM-0105-02",
      "CM-0221-01",
      "CM-0221-02",
      "CM-0222-01",
      "CM-0223",
      "CM-0224",
    ],
    applicationCalls: [],
    actualPlayback: [],
    permissionDenials: [],
    notRun: [
      {
        scenario: "real_24_hour_expiry_of_this_new_sample",
        reason:
          "Server time and recorded timestamps are preserved. SQL fixture expiry and real cron execution are separate evidence.",
      },
      {
        scenario: "physical_device_or_auditory_review",
        reason:
          "Chromium media decoding/playback timestamps are verified; no physical speaker or human listening claim.",
      },
    ],
  });
  const blocked = (code) => {
    throw Object.assign(new Error(code), { safeCode: code, blocked: true });
  };
  const appRequest = (request, field) =>
    request.method() === "POST" &&
    new URL(request.url()).origin === h.target.appOrigin &&
    new URL(request.url()).pathname.startsWith("/_server") &&
    request.postData()?.includes('"bookingId"') &&
    request.postData()?.includes('"' + field + '"');
  const capture = async (page, field, click) => {
    const pending = page.waitForResponse((response) => appRequest(response.request(), field));
    await click();
    const response = await pending;
    ensure(![401, 429].includes(response.status()), "APPLICATION_AUTH_OR_RATE_FAILURE");
    proof.applicationCalls.push({ operation: field, status: response.status() });
    return strip(response.request());
  };
  const replay = async (role, request) => {
    ensure(
      request &&
        new URL(request.url).origin === h.target.appOrigin &&
        new URL(request.url).pathname.startsWith("/_server"),
      "OWNED_APPLICATION_REQUEST_REQUIRED",
    );
    await h.fresh(role, "audio_application_replay");
    const response = await fetch(request.url, {
      method: "POST",
      headers: { ...request.headers, authorization: "Bearer " + h.sessions.get(role).token },
      body: request.body,
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    h.proof.applicationRequests++;
    ensure(![401, 429].includes(response.status), "AUTH_OR_RATE_LIMIT_IS_NOT_PERMISSION_EVIDENCE");
    return { status: response.status, body: await response.text() };
  };
  const current = async (role = labels.customer) =>
    ok(await rpc(role, "get_audio_note", { _booking_id: bookingId }), "AUDIO_CURRENT_VIEW_FAILED");
  const stored = async () =>
    (
      await h.handle
        .sql`SELECT id,booking_id,state,title,asset_key,revision,created_at,expires_at,deleted_at FROM private.audio_notes WHERE booking_id=${bookingId}`
    )[0] ?? null;
  const messageRows = async () =>
    await h.handle.sql`SELECT to_jsonb(n) data FROM public.consultation_notes n ORDER BY id`;
  const bookingRows = async () =>
    await h.handle.sql`SELECT to_jsonb(b) data FROM public.bookings b ORDER BY id`;
  const originals = { notes: digest(await messageRows()), bookings: digest(await bookingRows()) };
  const opening = await stored();
  const terminal = opening && opening.state !== "ready";
  if (opening)
    ensure(
      state.created && state.noteId === opening.id,
      "UNOWNED_EXISTING_AUDIO_NOTE_MUST_NOT_CHANGE",
    );
  const liveRequired = () => {
    if (terminal) blocked("OWNED_AUDIO_ALREADY_TERMINAL_NO_RECREATION");
  };
  const pageFor = async (role) => {
    const page = await visit(role, "/audio-notes?bookingId=" + bookingId);
    await expect(page.getByTestId("audio-note-session")).toBeVisible();
    return page;
  };
  const authorize = (role, note) =>
    rpc(role, "authorize_audio_note", {
      _booking_id: bookingId,
      _note_id: note.id,
      _revision: note.revision,
    });
  let readRequest,
    active,
    preflightPassed = false;
  const writePreflightRequired = () => {
    if (!preflightPassed) blocked("AUDIO_WRITE_PREFLIGHT_REQUIRED");
  };
  try {
    await step(
      "audio_single_allowlisted_completed_synthetic_booking",
      labels.customer,
      async () => {
        const [row] = await h.handle
          .sql`SELECT b.id,b.user_id,b.status,t.user_id counselor_user_id,a.enabled FROM public.bookings b JOIN public.tarotists t ON t.id=b.tarotist_id LEFT JOIN private.synthetic_audio_allowlist a ON a.booking_id=b.id WHERE b.id=${bookingId}`;
        ensure(
          row &&
            row.user_id === h.actorId(labels.customer) &&
            row.counselor_user_id === h.actorId(labels.counselor) &&
            row.status === "completed" &&
            row.enabled,
          "APPROVED_COMPLETED_PAIR_REQUIRED",
        );
        for (const role of Object.values(labels)) {
          const [quota] = await h.handle
            .sql`SELECT count(*) FILTER(WHERE created_at>now()-interval '1 minute')::int changes_minute,count(*) FILTER(WHERE created_at>now()-interval '1 hour')::int changes_hour FROM private.audio_note_requests WHERE actor_id=${h.actorId(role)} AND operation='consent'`;
          if (quota.changes_minute + 3 > 20 || quota.changes_hour + 3 > 60)
            blocked("NORMAL_CONSENT_RATE_WINDOW_NOT_READY");
        }
        preflightPassed = true;
        save();
        proof.explicitAllowlistVerified = true;
      },
    );
    await step(
      "audio_anonymous_direct_source_raw_url_and_private_wave_are_denied",
      labels.customer,
      async () => {
        const moduleRequests = ["audio", "dialogue"].flatMap((kind) => {
          const modulePath = `/src/server/synthetic-${kind}-asset.server.ts`;
          const physicalModule = path
            .resolve(import.meta.dirname, "../.." + modulePath)
            .replaceAll("\\", "/");
          const prefix = kind === "audio" ? "" : "dialogue_";
          return [
            [prefix + "source", modulePath],
            [prefix + "raw", modulePath + "?raw"],
            [prefix + "url", modulePath + "?url"],
            [prefix + "import", modulePath + "?import"],
            [prefix + "absolute_source", "/@fs/" + physicalModule],
          ];
        });
        const physicalWave = path
          .resolve(h.config.outputDirectory, "synthetic-audio-note-zira.wav")
          .replaceAll("\\", "/");
        proof.directAssetDenials = [];
        for (const [name, pathname] of [
          ...moduleRequests,
          ["private_original", "/@fs/" + physicalWave],
        ]) {
          const response = await fetch(new URL(pathname, h.target.appOrigin), {
            redirect: "error",
            signal: AbortSignal.timeout(20000),
          });
          h.proof.applicationRequests++;
          const body = await response.text();
          ensure(
            [403, 404].includes(response.status) &&
              !body.includes(sampleHash) &&
              !/synthetic(Audio|Dialogue)Base64/.test(body) &&
              !body.startsWith("RIFF"),
            "PUBLIC_SYNTHETIC_ASSET_SOURCE_EXPOSED",
          );
          proof.directAssetDenials.push({ name, status: response.status, anonymous: true });
        }
      },
    );
    await step(
      "audio_actual_login_destination_and_owned_menu_listing",
      labels.customer,
      async () => {
        const guest = h.sessions.get("anonymous").page;
        await guest.goto(h.target.appOrigin + "/audio-notes?bookingId=" + bookingId, {
          waitUntil: "domcontentloaded",
        });
        const link = guest.locator("main").getByRole("link", { name: "로그인", exact: true });
        const href = await link.getAttribute("href");
        ensure(
          new URL(href, h.target.appOrigin).searchParams.get("redirectTo") ===
            "/audio-notes?bookingId=" + bookingId,
          "AUDIO_LOGIN_DESTINATION_LOST",
        );
        await h.fresh(labels.customer, "audio_login_existing_session");
        const tokens = await h.sessions.get(labels.customer).page.evaluate(async () => {
          const { supabase } = await import("/src/integrations/supabase/client.ts");
          const { data } = await supabase.auth.getSession();
          return {
            access_token: data.session.access_token,
            refresh_token: data.session.refresh_token,
          };
        });
        await link.click();
        await guest.waitForURL((url) => url.pathname === "/login");
        const actor = await guest.evaluate(async (session) => {
          const { supabase } = await import("/src/integrations/supabase/client.ts");
          await supabase.auth.setSession(session);
          const { data, error } = await supabase.auth.getUser();
          return error ? null : data.user.id;
        }, tokens);
        ensure(actor === h.actorId(labels.customer), "AUDIO_ACTUAL_AUTH_IDENTITY_REQUIRED");
        await guest.waitForURL(
          (url) =>
            url.pathname === "/audio-notes" && url.searchParams.get("bookingId") === bookingId,
        );
        await expect(guest.getByTestId("audio-note-session")).toBeVisible();
        for (const role of Object.values(labels)) {
          const page = await visit(role, "/audio-notes");
          const item = page.locator(
            `a[data-testid="audio-note-booking"][href="/audio-notes?bookingId=${bookingId}"]`,
          );
          await expect(item).toHaveCount(1);
          await item.click();
          await expect(page.getByTestId("audio-note-session")).toBeVisible();
        }
        proof.loginReturnAndParticipantListing = true;
      },
    );
    await step(
      "audio_two_explicit_consents_then_actual_application_attachment",
      labels.customer,
      async () => {
        writePreflightRequired();
        liveRequired();
        for (const role of Object.values(labels)) {
          const page = await pageFor(role),
            before = await current(role);
          if (!before.consent.mine) {
            await page
              .getByRole("checkbox", { name: "합성 음성 노트 이용에 동의합니다", exact: true })
              .check();
            await capture(page, "granted", () =>
              page.getByRole("button", { name: "동의 저장", exact: true }).click(),
            );
            await expect(page.getByTestId("audio-consent")).toContainText("내 동의: 동의함");
          }
        }
        const page = await pageFor(labels.customer);
        if (!state.created) {
          await page.getByRole("textbox", { name: "노트 제목", exact: true }).fill(state.marker);
          const request = await capture(page, "title", () =>
            page.getByRole("button", { name: "합성 음성 연결", exact: true }).evaluate((button) => {
              button.click();
              button.click();
            }),
          );
          await expect(page.getByTestId("audio-note-title")).toHaveText(state.marker);
          active = await stored();
          ensure(
            active?.title === state.marker && active.state === "ready",
            "NORMAL_AUDIO_ATTACHMENT_NOT_STORED",
          );
          state.created = true;
          state.noteId = active.id;
          state.attachmentRequest = request;
          state.firstWriteRun = h.runId;
          save();
        } else {
          active = await stored();
          ensure(active?.title === state.marker, "RESUMED_AUDIO_TITLE_MISMATCH");
          proof.attachmentReused = state.firstWriteRun;
        }
        const snapshot = digest(await stored());
        await replay(labels.customer, state.attachmentRequest);
        ensure(digest(await stored()) === snapshot, "ATTACH_RETRY_CHANGED_OR_DUPLICATED_NOTE");
        const [count] = await h.handle
          .sql`SELECT count(*)::int n FROM private.audio_notes WHERE booking_id=${bookingId}`;
        ensure(count.n === 1, "MULTIPLE_AUDIO_NOTES_CREATED");
        proof.bothConsentsVerifiedBeforeAttachment = true;
      },
    );
    await step(
      "audio_private_blob_decodes_plays_and_seeks_for_both_participants",
      labels.customer,
      async () => {
        liveRequired();
        ensure(active, "READY_AUDIO_NOTE_REQUIRED");
        for (const role of Object.values(labels)) {
          const page = await pageFor(role);
          readRequest = await capture(page, "noteId", () =>
            page.getByRole("button", { name: "음성 불러오기", exact: true }).click(),
          );
          const audio = page.locator("audio");
          await expect(audio).toHaveCount(1);
          await expect
            .poll(() => audio.evaluate((element) => element.readyState))
            .toBeGreaterThanOrEqual(1);
          const info = await audio.evaluate(async (element) => {
            const bytes = await (await fetch(element.src)).arrayBuffer();
            const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
              .map((n) => n.toString(16).padStart(2, "0"))
              .join("");
            return {
              sourceIsPrivateBlob: element.src.startsWith("blob:"),
              duration: element.duration,
              bytes: bytes.byteLength,
              sha256: hash,
            };
          });
          ensure(
            info.sourceIsPrivateBlob &&
              info.bytes === 190766 &&
              info.sha256 === sampleHash &&
              Math.abs(info.duration - 5.96) < 0.1,
            "ACTUAL_AUDIO_BYTES_OR_DURATION_MISMATCH",
          );
          await page.getByRole("button", { name: "재생", exact: true }).click();
          await expect
            .poll(() => audio.evaluate((element) => element.currentTime))
            .toBeGreaterThan(0.15);
          await page.getByRole("button", { name: "일시정지", exact: true }).click();
          await page.getByTestId("audio-segment").nth(1).click();
          await expect
            .poll(() => audio.evaluate((element) => element.currentTime))
            .toBeGreaterThanOrEqual(2.9);
          await page.getByRole("button", { name: "처음", exact: true }).click();
          await expect
            .poll(() => audio.evaluate((element) => element.currentTime))
            .toBeLessThan(0.1);
          proof.actualPlayback.push({ role, ...info, playbackAdvanced: true, sectionSeek: true });
        }
      },
    );
    await step(
      "audio_four_valid_auth_nonparticipants_denied_metadata_bytes_and_events",
      labels.customer,
      async () => {
        liveRequired();
        ensure(active && readRequest, "CAPTURED_AUDIO_READ_REQUIRED");
        for (const role of ["customer_b", "unrelated_counselor", "admin", "ops_viewer"]) {
          const result = await rpc(role, "get_audio_note", { _booking_id: bookingId });
          h.reject(result, "FOREIGN_AUDIO_METADATA_ALLOWED");
          ensure(
            JSON.stringify(result.data).includes("AUDIO_FORBIDDEN"),
            "AUDIO_PARTICIPATION_DENIAL_REQUIRED",
          );
          h.reject(await authorize(role, active), "FOREIGN_AUDIO_BYTES_ALLOWED");
          const response = await replay(role, readRequest);
          ensure(
            response.body.includes("이 상담의 참여자만 이용할 수 있어요.") &&
              !response.body.includes(state.marker),
            "APPLICATION_PRIVATE_AUDIO_DENIAL_REQUIRED",
          );
          const list = ok(
            await rpc(role, "list_audio_note_bookings"),
            "FOREIGN_AUDIO_LIST_READ_FAILED",
          );
          ensure(
            !list.items.some((item) => item.bookingId === bookingId),
            "FOREIGN_AUDIO_BOOKING_LIST_LEAK",
          );
          ensure(
            ok(
              await h.api(role, "/rest/v1/audio_note_events?booking_id=eq." + bookingId),
              "EVENT_READ_FAILED",
            ).length === 0,
            "FOREIGN_AUDIO_EVENT_LEAK",
          );
          const page = await visit(role, "/audio-notes?bookingId=" + bookingId);
          await expect(page.getByRole("alert")).toContainText(
            "이 상담의 참여자만 이용할 수 있어요.",
          );
          await expect(page.getByTestId("audio-note-title")).toHaveCount(0);
          await expect(page.locator("audio")).toHaveCount(0);
          proof.permissionDenials.push({
            role,
            metadataStatus: result.status,
            applicationStatus: response.status,
            validAuth: true,
          });
        }
      },
    );
    await step(
      "audio_reload_relogin_stale_revision_and_no_public_file",
      labels.customer,
      async () => {
        liveRequired();
        const page = await pageFor(labels.customer);
        await page.reload({ waitUntil: "domcontentloaded" });
        await expect(page.getByTestId("audio-note-title")).toHaveText(state.marker);
        await h.login(labels.customer, h.sessions.get(labels.customer));
        await pageFor(labels.customer);
        await expect(page.getByTestId("audio-note-title")).toHaveText(state.marker);
        const before = digest(await stored());
        const stale = await rpc(labels.customer, "delete_audio_note", {
          _booking_id: bookingId,
          _expected_revision: active.revision + 1,
          _request_id: randomUUID(),
        });
        h.reject(stale, "STALE_DELETE_ALLOWED");
        ensure(
          JSON.stringify(stale.data).includes("AUDIO_CONFLICT"),
          "STALE_REVISION_DOMAIN_CONFLICT_REQUIRED",
        );
        ensure(digest(await stored()) === before, "STALE_DELETE_CHANGED_NOTE");
        const [notifications] = await h.handle
          .sql`SELECT count(*)::int n FROM public.notifications n WHERE to_jsonb(n)::text LIKE ${"%" + state.marker + "%"}`;
        ensure(notifications.n === 0, "PRIVATE_AUDIO_TITLE_LEAKED_TO_NOTIFICATION");
        const visibleLinks = await page
          .locator("main a")
          .evaluateAll((links) => links.map((a) => a.getAttribute("href")));
        ensure(
          !visibleLinks.some((href) => /\.wav|storage\/|base64/i.test(href ?? "")),
          "PRIVATE_ASSET_URL_IN_DOM_LINK",
        );
        proof.reloadReloginPersisted = true;
      },
    );
    await step(
      "audio_owned_browser_account_switch_stops_private_playback",
      labels.customer,
      async () => {
        liveRequired();
        const page = await pageFor(labels.customer);
        await capture(page, "noteId", () =>
          page.getByRole("button", { name: "음성 불러오기", exact: true }).click(),
        );
        await expect(page.locator("audio")).toHaveCount(1);
        const target = h.sessions.get("anonymous").page;
        await target.goto(h.target.appOrigin + "/audio-notes?bookingId=" + bookingId, {
          waitUntil: "domcontentloaded",
        });
        await expect(target.getByTestId("audio-note-session")).toBeVisible();
        await target.getByRole("button", { name: "음성 불러오기", exact: true }).click();
        await expect(target.locator("audio")).toHaveCount(1);
        const tokens = await h.sessions.get("customer_b").page.evaluate(async () => {
          const { supabase } = await import("/src/integrations/supabase/client.ts");
          const { data } = await supabase.auth.getSession();
          return {
            access_token: data.session.access_token,
            refresh_token: data.session.refresh_token,
          };
        });
        const actor = await target.evaluate(async (session) => {
          const { supabase } = await import("/src/integrations/supabase/client.ts");
          await supabase.auth.setSession(session);
          const { data, error } = await supabase.auth.getUser();
          return error ? null : data.user.id;
        }, tokens);
        ensure(actor === h.actorId("customer_b"), "SWITCHED_REAL_AUTH_REQUIRED");
        await expect(target.locator("audio")).toHaveCount(0);
        await expect(target.getByText(state.marker, { exact: true })).toHaveCount(0);
        await expect(target.getByRole("checkbox")).toHaveCount(0);
        proof.accountSwitchPurgedPlayer = true;
      },
    );
    await step("audio_small_and_large_viewports_preserve_controls", labels.customer, async () => {
      liveRequired();
      const page = await pageFor(labels.customer);
      proof.largeTextHitTargets = [];
      const checkHitTarget = async (locator, name) => {
        await locator.scrollIntoViewIfNeeded();
        // Use an ordinary centered scroll so fixed navigation does not hide a
        // control that merely intersects the viewport at its lower edge.
        await locator.evaluate((element) =>
          element.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }),
        );
        await page.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
        );
        const bounds = await locator.evaluate((element) => {
          const r = element.getBoundingClientRect(),
            hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return {
            left: r.left,
            top: r.top,
            right: r.right,
            bottom: r.bottom,
            viewportWidth: innerWidth,
            viewportHeight: innerHeight,
            withinViewport:
              r.width > 0 &&
              r.height > 0 &&
              r.left >= -1 &&
              r.top >= -1 &&
              r.right <= innerWidth + 1 &&
              r.bottom <= innerHeight + 1,
            centerReachesControl: !!hit && (hit === element || element.contains(hit)),
          };
        });
        ensure(
          bounds.withinViewport && bounds.centerReachesControl,
          "AUDIO_LARGE_TEXT_CONTROL_OCCLUDED_" + name.toUpperCase(),
        );
        proof.largeTextHitTargets.push({
          name,
          fontPercent: 200,
          ...bounds,
          scrolledNormally: true,
        });
      };
      const viewportShot = async (name) => {
        const file = path.join(h.config.outputDirectory, `audio-note-${h.runId}-${name}.png`);
        await page.screenshot({ path: file, fullPage: false });
        h.proof.screenshots ??= [];
        h.proof.screenshots.push({
          file: path.basename(file),
          automatic: true,
          visuallyReviewed: false,
          fullPage: false,
          fontPercent: 200,
        });
      };
      for (const view of [
        { width: 360, height: 800, font: 100 },
        { width: 390, height: 844, font: 100 },
        { width: 768, height: 1024, font: 100 },
        { width: 1365, height: 900, font: 100 },
        { width: 390, height: 844, font: 200 },
      ]) {
        await page.setViewportSize({ width: view.width, height: view.height });
        await page.evaluate((font) => {
          document.documentElement.style.fontSize = font + "%";
        }, view.font);
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
          .toBeLessThanOrEqual(1);
        await expect(
          page.getByRole("button", { name: "음성 불러오기", exact: true }),
        ).toBeVisible();
        await h.screenshot(labels.customer, `audio-${view.width}-${view.font}`);
        if (view.font === 200) {
          const checkbox = page.getByRole("checkbox", {
            name: "합성 음성 노트 이용에 동의합니다",
            exact: true,
          });
          await checkHitTarget(checkbox, "consent_checkbox");
          const originalChoice = await checkbox.isChecked(),
            consentBefore = digest((await current()).consent);
          // Only expose the otherwise-disabled save button. Never submit this
          // temporary choice; the real withdrawal remains the final block below.
          try {
            await checkbox.setChecked(!originalChoice);
            await checkHitTarget(
              page.getByRole("button", { name: "동의 저장", exact: true }),
              "consent_save",
            );
            await viewportShot("audio-390-200-consent-viewport");
          } finally {
            await checkbox.setChecked(originalChoice);
          }
          ensure(
            digest((await current()).consent) === consentBefore,
            "HIT_TARGET_CHECK_CHANGED_STORED_CONSENT",
          );
          proof.largeTextConsentDraftRestoredWithoutSave = true;
          await checkHitTarget(
            page.getByRole("button", { name: "음성 노트 삭제", exact: true }),
            "delete_button",
          );
          const load = page.getByRole("button", { name: "음성 불러오기", exact: true });
          await checkHitTarget(load, "load_button");
          await capture(page, "noteId", () => load.click());
          const audio = page.locator("audio");
          await expect(audio).toHaveCount(1);
          await expect
            .poll(() => audio.evaluate((element) => element.readyState))
            .toBeGreaterThanOrEqual(1);
          await checkHitTarget(audio, "native_audio");
          await viewportShot("audio-390-200-loaded-native-viewport");
          for (const [name, label] of [
            ["play", "재생"],
            ["pause", "일시정지"],
            ["start", "처음"],
          ])
            await checkHitTarget(page.getByRole("button", { name: label, exact: true }), name);
          for (let index = 0; index < (await page.getByTestId("audio-segment").count()); index++)
            await checkHitTarget(page.getByTestId("audio-segment").nth(index), `section_${index}`);
          await checkHitTarget(
            page.getByRole("slider", { name: "재생 위치", exact: true }),
            "seek_slider",
          );
          await viewportShot("audio-390-200-seek-viewport");
        }
      }
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "";
      });
    });
    await step(
      "audio_real_cron_owner_executes_retention_job_without_clock_change",
      labels.customer,
      async () => {
        const [job] = await h.handle
          .sql`SELECT jobid,active,command FROM cron.job WHERE jobname='daon-synthetic-audio-retention-v1'`;
        ensure(
          job?.active && job.command === "SELECT private.expire_synthetic_audio_notes();",
          "DEDICATED_RETENTION_JOB_REQUIRED",
        );
        await expect
          .poll(
            async () =>
              Number(
                (
                  await h.handle
                    .sql`SELECT count(*)::int n FROM private.audio_note_retention_runs WHERE started_at>=${h.proof.startedAt}::timestamptz AND finished_at IS NOT NULL AND failed=0`
                )[0].n,
              ),
            { timeout: 70000, intervals: [3000] },
          )
          .toBeGreaterThan(0);
        const [run] = await h.handle
          .sql`SELECT started_at,finished_at,purged,failed,executor FROM private.audio_note_retention_runs WHERE started_at>=${h.proof.startedAt}::timestamptz AND finished_at IS NOT NULL ORDER BY id DESC LIMIT 1`;
        const [detail] = await h.handle
          .sql`SELECT status FROM cron.job_run_details WHERE jobid=${job.jobid} AND start_time>=${h.proof.startedAt}::timestamptz ORDER BY runid DESC LIMIT 1`;
        ensure(detail?.status === "succeeded" && run.failed === 0, "ACTUAL_CRON_SUCCESS_REQUIRED");
        proof.actualRetentionJob = {
          ...run,
          jobRunStatus: detail.status,
          manualExecution: false,
          expiryOfNewNoteClaimed: false,
        };
      },
    );
    await step(
      "audio_counterpart_withdrawal_stops_playback_and_purges_content",
      labels.customer,
      async () => {
        writePreflightRequired();
        liveRequired();
        if (h.proof.checks.some((item) => ["FAIL", "BLOCKED"].includes(item.status)))
          blocked("PRIOR_FAILURE_PRESERVE_READY_SAMPLE_FOR_REPAIR");
        const page = await pageFor(labels.customer),
          peer = await pageFor(labels.counselor);
        await page.getByRole("button", { name: "음성 불러오기", exact: true }).click();
        await expect(page.locator("audio")).toHaveCount(1);
        await peer
          .getByRole("checkbox", { name: "합성 음성 노트 이용에 동의합니다", exact: true })
          .uncheck();
        await capture(peer, "granted", () =>
          peer.getByRole("button", { name: "동의 저장", exact: true }).click(),
        );
        await expect(peer.getByTestId("audio-note-state")).toHaveText("동의 철회 · 삭제됨");
        await expect(page.getByTestId("audio-note-state")).toHaveText("동의 철회 · 삭제됨");
        await expect(page.locator("audio")).toHaveCount(0);
        await expect(page.getByTestId("audio-note-title")).toHaveCount(0);
        const removed = await stored();
        ensure(
          removed.state === "withdrawn" &&
            removed.title === null &&
            removed.asset_key === null &&
            removed.deleted_at,
          "WITHDRAWAL_DID_NOT_PURGE_PRIVATE_CONTENT",
        );
        h.reject(await authorize(labels.customer, active), "WITHDRAWN_AUDIO_BYTES_ALLOWED");
        const response = await replay(labels.customer, readRequest);
        ensure(
          response.body.includes("현재 이 음성을 재생할 수 없어요.") &&
            !response.body.includes(sampleHash),
          "WITHDRAWN_APPLICATION_BYTES_ALLOWED",
        );
        proof.counterpartWithdrawalPurgedPlayback = true;
      },
    );
    await step(
      "audio_explicit_delete_clears_request_hashes_and_old_attach_stays_deleted",
      labels.customer,
      async () => {
        writePreflightRequired();
        const entry = await stored();
        if (!entry || entry.state === "ready")
          blocked("WITHDRAWAL_NOT_VERIFIED_PRESERVE_READY_SAMPLE");
        const page = await pageFor(labels.customer);
        if (entry.state !== "deleted") {
          await page.getByRole("button", { name: "음성 노트 삭제", exact: true }).click();
          await capture(page, "expectedRevision", () =>
            page.getByRole("button", { name: "삭제 확인", exact: true }).click(),
          );
        }
        await expect(page.getByTestId("audio-note-state")).toHaveText("삭제됨");
        const before = digest(await stored()),
          result = await replay(labels.customer, state.attachmentRequest);
        ensure(
          !result.body.includes(state.marker) && result.body.includes("deleted"),
          "OLD_ATTACH_RETURNED_PRIVATE_CONTENT",
        );
        ensure(digest(await stored()) === before, "OLD_ATTACH_RESURRECTED_DELETED_NOTE");
        const [requests] = await h.handle
          .sql`SELECT count(*)::int n FROM private.audio_note_requests WHERE booking_id=${bookingId} AND payload_hash IS NOT NULL`;
        ensure(requests.n === 0, "DELETED_TITLE_FINGERPRINT_RETAINED");
        await h.login(labels.customer, h.sessions.get(labels.customer));
        await pageFor(labels.customer);
        await expect(page.getByTestId("audio-note-state")).toHaveText("삭제됨");
        await expect(page.locator("audio")).toHaveCount(0);
        proof.deletionAndTombstoneVerified = true;
      },
    );
  } finally {
    await step(
      "audio_manual_notes_bookings_and_external_boundaries_preserved",
      labels.customer,
      async () => {
        ensure(
          digest(await messageRows()) === originals.notes,
          "AUDIO_CHANGED_EXISTING_MANUAL_NOTES",
        );
        ensure(
          digest(await bookingRows()) === originals.bookings,
          "AUDIO_CHANGED_EXISTING_BOOKINGS",
        );
        proof.manualNotesAndBookingsUnchanged = true;
        state.runs.push({
          runId: h.runId,
          finalState: (await stored())?.state ?? null,
          sourceFingerprint: h.proof.sourceFingerprint,
        });
        save();
      },
    );
  }
  return proof;
}
export async function main(configPath) {
  let h, result;
  try {
    h = await createHarness({ configPath, label: "audio-note", minimumSql: 140 });
    await h.ready();
    await runAudioNotes(h);
  } catch (error) {
    if (h)
      await h.step("audio_unexpected", "customer_a", async () => {
        throw error;
      });
    else throw error;
  } finally {
    if (h) result = await h.finish();
  }
  return result;
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const index = process.argv.indexOf("--config");
  try {
    const result = await main(index >= 0 ? process.argv[index + 1] : process.argv[2]);
    process.exitCode = result.status === "PASS" ? 0 : 1;
  } catch (error) {
    console.log(
      JSON.stringify({
        status: "NOT_RUN",
        code: error.safeCode ?? error.code ?? "PREFLIGHT_FAILED",
        secretsPrinted: false,
      }),
    );
    process.exitCode = 1;
  }
}
