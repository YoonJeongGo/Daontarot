import fs from "node:fs";
import path from "node:path";
import { fromJSON } from "seroval";
import { createHarness, readPrivateJson, digest } from "./isolated-harness.mjs";

export async function runAudioSupplement(h) {
  const { ensure, expect, ok, rpc, step } = h,
    input = h.config.audioSupplement;
  ensure(
    input?.originalCounselorUserId === h.actorId("assigned_counselor") &&
      input.counselorId === h.fixture.assignedCounselorId,
    "EXPLICIT_AUDIO_SUPPLEMENT_REQUIRED",
  );
  const file = path.join(h.config.outputDirectory, "audio-supplement-owned.local-secret.json");
  const state = fs.existsSync(file)
    ? readPrivateJson(file)
    : { projectId: h.target.projectId, input, notes: {}, assignment: null };
  ensure(
    state.projectId === h.target.projectId && digest(state.input) === digest(input),
    "AUDIO_SUPPLEMENT_OWNER_CHANGED",
  );
  const save = () => fs.writeFileSync(file, JSON.stringify(state, null, 2), { mode: 0o600 });
  const proof = (h.proof.audioSupplement = {
    syntheticOnly: true,
    layouts: [],
    playback: [],
    activity: [],
    natural24Hours: "NOT_RUN",
    physicalDevice: "NOT_RUN",
    assistiveTechnology: "NOT_RUN",
    httpRange: false,
    wholeAuthenticatedWav: true,
    externalCalls: 0,
    configWrites: 0,
    profileMutation: null,
  });
  const get = async (role, id) =>
    ok(await rpc(role, "get_audio_note", { _booking_id: id }), "AUDIO_GET_FAILED");
  const requestMatch = (r, id, field) =>
    r.method() === "POST" &&
    new URL(r.url()).origin === h.target.appOrigin &&
    new URL(r.url()).pathname.startsWith("/_server") &&
    r.postData()?.includes(id) &&
    r.postData()?.includes('"' + field + '"');
  const capture = async (page, id, field, work) => {
    const wait = page.waitForResponse((r) => requestMatch(r.request(), id, field));
    await work();
    const response = await wait;
    ensure(response.ok(), "AUDIO_APPLICATION_FAILED");
    const r = response.request();
    return {
      url: r.url(),
      body: r.postData(),
      headers: Object.fromEntries(
        Object.entries(r.headers()).filter(
          ([k]) =>
            ![
              "authorization",
              "cookie",
              "host",
              "content-length",
              "connection",
              "accept-encoding",
            ].includes(k.toLowerCase()),
        ),
      ),
    };
  };
  const attach = async (id, key) => {
    const before = await get("customer_a", id);
    if (state.notes[key]) {
      ensure(before.note?.id === state.notes[key].id, "OWNED_NOTE_MISSING");
      proof.activity.push({ key, kind: "EXISTING_NOTE_READ", firstRun: state.notes[key].runId });
      return before;
    }
    ensure(!before.note, "UNOWNED_NOTE_EXISTS");
    for (const role of ["customer_a", "assigned_counselor"]) {
      const page = await h.visit(role, "/audio-notes?bookingId=" + id),
        view = await get(role, id);
      if (!view.consent.mine) {
        await page
          .getByRole("checkbox", { name: "합성 음성 노트 이용에 동의합니다", exact: true })
          .check();
        await capture(page, id, "granted", () =>
          page.getByRole("button", { name: "동의 저장", exact: true }).click(),
        );
        await expect(page.getByTestId("audio-consent")).toContainText("내 동의: 동의함");
      }
    }
    const page = await h.visit("customer_a", "/audio-notes?bookingId=" + id);
    await page.getByRole("textbox", { name: "노트 제목", exact: true }).fill("합성 음성 안내");
    const request = await capture(page, id, "title", () =>
      page.getByRole("button", { name: "합성 음성 연결", exact: true }).click(),
    );
    const current = await get("customer_a", id);
    ensure(current.available && current.note.state === "ready", "ACTUAL_READY_NOTE_REQUIRED");
    state.notes[key] = {
      id: current.note.id,
      revision: current.note.revision,
      request,
      runId: h.runId,
      createdAt: current.note.createdAt,
      expiresAt: current.note.expiresAt,
    };
    save();
    proof.activity.push({ key, kind: "FRESH_TWO_CONSENTS_AND_APP_ATTACHMENT", runId: h.runId });
    return current;
  };
  await step(
    "audio_assignment_management_unavailable_without_permission_bypass",
    "admin",
    async () => {
      const [row] = await h.handle
        .sql`select user_id from public.tarotists where id=${input.counselorId}`;
      ensure(row?.user_id === input.originalCounselorUserId, "EXISTING_BINDING_CHANGED");
      proof.assignment = {
        status: "BLOCKED",
        reason: "EXISTING_ASSIGNMENT_MANAGEMENT_API_NOT_IMPLEMENTED",
        originalBindingPreserved: true,
        repeatPatchAttempts: 0,
      };
      throw Object.assign(Error("EXISTING_ASSIGNMENT_MANAGEMENT_API_NOT_IMPLEMENTED"), {
        safeCode: "EXISTING_ASSIGNMENT_MANAGEMENT_API_NOT_IMPLEMENTED",
        blocked: true,
      });
    },
  );
  await step(
    "audio_configuration_disable_denies_actual_reads_and_original_attachment",
    "customer_a",
    async () => {
      const evidence = readPrivateJson(h.config.audioDisabledProofFile),
        record = state.notes.assignment;
      ensure(
        record?.id === evidence.noteId &&
          evidence.bookingId === input.assignmentBookingId &&
          evidence.mechanism === "ALLOWLIST_DISABLE_TRIGGER",
        "OWNED_DISABLE_CONFIGURATION_PROOF_REQUIRED",
      );
      const assertTombstone = (snapshot, stage) =>
        ensure(
          snapshot?.row?.id === record.id &&
            snapshot.row.booking_id === input.assignmentBookingId &&
            snapshot.row.state === "withdrawn" &&
            snapshot.row.title === null &&
            snapshot.row.asset_key === null &&
            snapshot.retained_hashes === 0,
          "DISABLED_AUDIO_TOMBSTONE_INVALID_" + stage,
        );
      const [before] = await h.handle
        .sql`select to_jsonb(n) row,(select count(*)::int from private.audio_note_requests r where r.booking_id=n.booking_id and r.payload_hash is not null) retained_hashes from private.audio_notes n where booking_id=${input.assignmentBookingId}`;
      assertTombstone(before, "BEFORE");
      for (const role of ["customer_a", "assigned_counselor"]) {
        for (const [name, args] of [
          ["get_audio_note", { _booking_id: input.assignmentBookingId }],
          [
            "authorize_audio_note",
            {
              _booking_id: input.assignmentBookingId,
              _note_id: record.id,
              _revision: record.revision,
            },
          ],
        ]) {
          const result = await rpc(role, name, args);
          h.reject(result, "DISABLED_AUDIO_ALLOWED");
          ensure(result.data?.message === "AUDIO_DISABLED", "EXACT_DISABLED_ERROR_REQUIRED");
        }
        const page = await h.visit(role, "/audio-notes?bookingId=" + input.assignmentBookingId);
        await expect(page.getByRole("alert")).toBeVisible();
        await expect(page.locator("audio")).toHaveCount(0);
      }
      const original = fromJSON(JSON.parse(record.request.body)).data;
      ensure(
        original.bookingId === input.assignmentBookingId && original.requestId,
        "ORIGINAL_APPLICATION_REQUEST_REQUIRED",
      );
      const replay = await rpc("customer_a", "attach_synthetic_audio_note", {
        _booking_id: original.bookingId,
        _title: original.title,
        _request_id: original.requestId,
      });
      h.reject(replay, "OLD_ATTACH_ALLOWED");
      ensure(replay.data?.message === "AUDIO_DISABLED", "EXACT_OLD_ATTACH_DENIAL_REQUIRED");
      const [after] = await h.handle
        .sql`select to_jsonb(n) row,(select count(*)::int from private.audio_note_requests r where r.booking_id=n.booking_id and r.payload_hash is not null) retained_hashes from private.audio_notes n where booking_id=${input.assignmentBookingId}`;
      assertTombstone(after, "AFTER");
      ensure(digest(before) === digest(after), "OLD_REQUEST_CHANGED_TOMBSTONE");
      proof.disabledAccess = {
        realAuthRoles: 2,
        oldApplicationParametersReplayedVia: "ACTUAL_AUTH_RPC",
        configurationProof: evidence.mechanism,
        purgeIsNotCron: true,
        oldRequestRevived: false,
        currentTombstoneVerifiedBeforeAndAfter: true,
        retainedPayloadHashesBeforeAndAfter: 0,
      };
    },
  );
  await step("audio_keyboard_sample_actual_two_party_consent", "customer_a", async () => {
    await attach(input.keyboardBookingId, "keyboard");
  });
  await step(
    "audio_actual_keyboard_play_pause_seek_focus_and_error_recovery",
    "customer_a",
    async () => {
      for (const role of ["customer_a", "assigned_counselor"]) {
        const page = await h.visit(role, "/audio-notes?bookingId=" + input.keyboardBookingId),
          load = page.getByRole("button", { name: "음성 불러오기", exact: true });
        await load.focus();
        await load.press("Enter");
        const audio = page.locator("audio");
        await expect(audio).toHaveCount(1);
        await expect.poll(() => audio.evaluate((a) => a.readyState)).toBeGreaterThanOrEqual(2);
        const play = page.getByRole("button", { name: "재생", exact: true });
        await expect(play).toBeFocused();
        await page.keyboard.press("Enter");
        await expect.poll(() => audio.evaluate((a) => a.currentTime)).toBeGreaterThan(0.1);
        await page.keyboard.press("Tab");
        await expect(page.getByRole("button", { name: "일시정지", exact: true })).toBeFocused();
        await page.keyboard.press("Space");
        ensure(await audio.evaluate((a) => a.paused), "KEYBOARD_PAUSE_FAILED");
        const slider = page.getByRole("slider", { name: "재생 위치", exact: true });
        await slider.focus();
        await slider.press("Home");
        await slider.press("ArrowRight");
        ensure(Number(await slider.inputValue()) > 0, "KEYBOARD_SEEK_FAILED");
        await expect(slider).toHaveAttribute("aria-valuetext", /초, 전체 .*초/);
        await expect(slider).toHaveAttribute("aria-describedby", /.+/);
        const info = await audio.evaluate(async (a) => {
          const bytes = await (await fetch(a.src)).arrayBuffer();
          return {
            blob: a.src.startsWith("blob:"),
            bytes: bytes.byteLength,
            sha256: [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
              .map((n) => n.toString(16).padStart(2, "0"))
              .join(""),
            duration: a.duration,
          };
        });
        ensure(
          info.blob &&
            info.bytes === 190766 &&
            info.sha256 === "8f93f0a91603dcfa26dbaf5e1159aff85fd1e0034c1021cbe2a94072a1e5ed2b",
          "REAL_WAV_REQUIRED",
        );
        proof.playback.push({ role, ...info, keyboard: true });
        if (role === "customer_a") {
          for (const [width, scale] of [
            [360, 1],
            [390, 1],
            [768, 1],
            [1365, 1],
            [390, 2],
          ]) {
            await page.setViewportSize({ width, height: 900 });
            await page.evaluate(
              (s) => (document.documentElement.style.fontSize = `${16 * s}px`),
              scale,
            );
            await slider.focus();
            await slider.scrollIntoViewIfNeeded();
            const view = await page.evaluate(() => ({
              width: innerWidth,
              scrollWidth: document.documentElement.scrollWidth,
              focusVisible: document.activeElement?.matches(":focus-visible"),
            }));
            ensure(
              view.scrollWidth <= width + 1 && view.focusVisible,
              "AUDIO_LAYOUT_OR_FOCUS_FAILED",
            );
            const hits = [];
            for (const element of [
              play,
              page.getByRole("button", { name: "일시정지", exact: true }),
              page.getByRole("button", { name: "처음", exact: true }),
              page.getByTestId("audio-segment").nth(0),
              page.getByTestId("audio-segment").nth(1),
              slider,
            ]) {
              await element.evaluate((e) => e.scrollIntoView({ block: "center" }));
              const hit = await element.evaluate((e) => {
                const r = e.getBoundingClientRect(),
                  x = r.left + r.width / 2,
                  y = r.top + r.height / 2;
                return (
                  r.top >= 0 &&
                  r.bottom <= innerHeight &&
                  r.left >= 0 &&
                  r.right <= innerWidth &&
                  (e === document.elementFromPoint(x, y) ||
                    e.contains(document.elementFromPoint(x, y)))
                );
              });
              ensure(hit, "AUDIO_CONTROL_OCCLUDED");
              hits.push(hit);
            }
            proof.layouts.push({ width, scale, ...view, controlsVisibleAndHittable: hits });
            await h.screenshot(role, `audio-keyboard-${width}-${scale}`);
          }
          // Deliberate browser media error, separate from a naturally failed network or device.
          await play.focus();
          await audio.evaluate((a) => a.dispatchEvent(new Event("error")));
          await expect(page.getByRole("alert")).toContainText("음성을 재생하지 못했어요");
          await expect(load).toBeFocused();
          await load.press("Enter");
          await expect(audio).toHaveCount(1);
          await expect.poll(() => audio.evaluate((a) => a.readyState)).toBeGreaterThanOrEqual(2);
          await play.focus();
          await play.press("Enter");
          await expect.poll(() => audio.evaluate((a) => a.currentTime)).toBeGreaterThan(0.1);
          await page.getByRole("button", { name: "일시정지", exact: true }).click();
          proof.injectedMediaErrorRecovery = true;
        }
      }
    },
  );
  await step(
    "audio_relogin_preserves_current_note_and_retention_deadline",
    "customer_a",
    async () => {
      const before = await get("customer_a", input.keyboardBookingId);
      await h.login("customer_a");
      const after = await get("customer_a", input.keyboardBookingId);
      ensure(
        after.available &&
          after.note?.id === before.note.id &&
          after.note.expiresAt === before.note.expiresAt,
        "RELOGIN_RETENTION_CHANGED",
      );
      const [{ now }] = await h.handle.sql.unsafe("select clock_timestamp()::text now");
      proof.retention = {
        serverNow: now,
        createdAt: after.note.createdAt,
        expiresAt: after.note.expiresAt,
        state: after.note.state,
        observedElapsedMilliseconds: Date.parse(now) - Date.parse(after.note.createdAt),
        naturalExpiry: "NOT_RUN_BEFORE_24_HOURS",
        keptReadyForOrdinaryRetention: true,
        backgroundMonitoring: false,
      };
    },
  );
  return proof;
}
let h;
try {
  const i = process.argv.indexOf("--config");
  h = await createHarness({
    configPath: process.argv[i + 1],
    label: "audio-accessibility",
    minimumSql: 141,
  });
  await h.ready();
  await runAudioSupplement(h);
} catch (error) {
  if (h)
    await h.step("audio_supplement_precondition", "customer_a", async () => {
      throw error;
    });
  else {
    console.log(
      JSON.stringify({
        status: "BLOCKED",
        code: error.safeCode ?? error.code ?? "PREFLIGHT_FAILED",
      }),
    );
    process.exitCode = 1;
  }
} finally {
  if (h) {
    const p = await h.finish();
    process.exitCode = p.status === "PASS" ? 0 : 1;
  }
}
