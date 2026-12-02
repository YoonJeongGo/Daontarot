import fs from "node:fs";
import path from "node:path";
import { createHarness, readPrivateJson, digest } from "./isolated-harness.mjs";

const purpose = "audio-dialogue-local-v1";
const block = (code) => {
  throw Object.assign(Error(code), { safeCode: code, blocked: true });
};
const phase = process.argv[process.argv.indexOf("--phase") + 1];
const configPath = process.argv[process.argv.indexOf("--config") + 1];
if (!["prepare", "all", "verify"].includes(phase) || !configPath)
  throw Error("EXPLICIT_PHASE_AND_CONFIG_REQUIRED");
let h;
try {
  h = await createHarness({
    configPath,
    label: `audio-dialogue-${phase}`,
    minimumSql: 160,
    launchBrowser: phase !== "prepare",
  });
  const {
    ensure,
    expect,
    step,
    handle: { sql },
  } = h;
  h.proof.dialogue = {
    phase,
    syntheticOnly: true,
    actualSttAi: false,
    externalCalls: 0,
    preparationWrites: { bookings: 0, baseAllowlist: 0, dialogueAllowlist: 0 },
    businessWrites: { consents: 0, attachments: 0 },
    oldAudioWrites: 0,
    completionEvidence: "NONE; requires an already normally completed owned booking",
    originalExpiryClaim: "UNCHANGED_UNRESOLVED",
    candidateCount: null,
  };
  const input = h.config.audioDialogue;
  let state,
    stateFile,
    plan,
    ready = false;
  await step("pinned_existing_owned_completed_booking_without_note", "setup", async () => {
    const candidates =
      await sql`SELECT b.id FROM public.bookings b JOIN public.tarotists t ON t.id=b.tarotist_id
      WHERE b.user_id=${h.actorId("customer_a")} AND t.user_id=${h.actorId("assigned_counselor")}
      AND b.tarotist_id=${h.fixture.assignedCounselorId} AND b.status='completed'
      AND NOT EXISTS(SELECT 1 FROM private.audio_notes n WHERE n.booking_id=b.id) ORDER BY b.id`;
    h.proof.dialogue.candidateCount = candidates.length;
    if (!input?.ownedFixtureFile || !input?.preparationPlanFile) {
      if (!candidates.length) block("NO_OWNED_COMPLETED_BOOKING_WITHOUT_NOTE");
      block("PINNED_DIALOGUE_FIXTURE_PLAN_REQUIRED");
    }
    stateFile = input.ownedFixtureFile;
    ensure(
      path.isAbsolute(stateFile) && path.dirname(stateFile) === h.config.outputDirectory,
      "PRIVATE_DIALOGUE_RECEIPT_REQUIRED",
    );
    if (!fs.existsSync(input.preparationPlanFile)) block("PINNED_DIALOGUE_FIXTURE_PLAN_REQUIRED");
    plan = readPrivateJson(input.preparationPlanFile);
    ensure(
      plan.schemaVersion === 1 &&
        plan.purpose === purpose &&
        plan.syntheticOnly === true &&
        plan.projectId === h.target.projectId &&
        plan.systemIdentifier === h.target.expectedSystemIdentifier &&
        plan.customerId === h.actorId("customer_a") &&
        plan.counselorUserId === h.actorId("assigned_counselor") &&
        plan.counselorId === h.fixture.assignedCounselorId &&
        /^[0-9a-f-]{36}$/i.test(plan.bookingId ?? "") &&
        plan.maximumNewNotes === 1 &&
        plan.maximumNewConsents === 2 &&
        plan.existingNoteChanges === 0,
      "DIALOGUE_PLAN_IDENTITY_OR_SCOPE_MISMATCH",
    );
    const [booking] =
      await sql`SELECT b.id,b.user_id,b.tarotist_id,b.status,t.user_id counselor_user_id
      FROM public.bookings b JOIN public.tarotists t ON t.id=b.tarotist_id WHERE b.id=${plan.bookingId}`;
    ensure(
      booking?.user_id === plan.customerId &&
        booking.tarotist_id === plan.counselorId &&
        booking.counselor_user_id === plan.counselorUserId &&
        booking.status === "completed",
      "OWNED_COMPLETED_BOOKING_REQUIRED",
    );
    if (fs.existsSync(stateFile)) {
      state = readPrivateJson(stateFile);
      ensure(
        state.purpose === purpose &&
          state.projectId === plan.projectId &&
          state.systemIdentifier === plan.systemIdentifier &&
          state.bookingId === plan.bookingId &&
          state.planSha256 === digest(plan),
        "OWNED_DIALOGUE_RECEIPT_MISMATCH",
      );
    } else {
      if (phase === "verify") block("EXISTING_OWNED_DIALOGUE_NOTE_REQUIRED");
      ensure(
        plan.approvedLocalWrites === true && candidates.some((row) => row.id === plan.bookingId),
        "UNOWNED_OR_EXISTING_NOTE_MUST_NOT_BE_REPLACED",
      );
      state = {
        schemaVersion: 1,
        purpose,
        syntheticOnly: true,
        projectId: plan.projectId,
        systemIdentifier: plan.systemIdentifier,
        bookingId: plan.bookingId,
        planSha256: digest(plan),
        prepared: false,
        createdAt: new Date().toISOString(),
      };
      fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), { flag: "wx", mode: 0o600 });
    }
    ready = true;
  });
  if (ready) {
    const save = () => fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), { mode: 0o600 });
    const snapshots = async () => ({
      originalNotes: digest(
        await sql`SELECT to_jsonb(n) v FROM private.audio_notes n WHERE booking_id<>${state.bookingId} ORDER BY id`,
      ),
      originalRequests: digest(
        await sql`SELECT to_jsonb(r) v FROM private.audio_note_requests r WHERE booking_id<>${state.bookingId} ORDER BY actor_id,request_id`,
      ),
      originalConsent: digest(
        await sql`SELECT to_jsonb(c) v FROM private.audio_note_consents c WHERE booking_id<>${state.bookingId} ORDER BY booking_id,actor_id`,
      ),
      bookings: digest(await sql`SELECT to_jsonb(b) v FROM public.bookings b ORDER BY id`),
      accounts: digest(await sql`SELECT id,email,encrypted_password FROM auth.users ORDER BY id`),
      roles: digest(await sql`SELECT to_jsonb(r) v FROM public.user_roles r ORDER BY user_id,role`),
    });
    const before = await snapshots();
    let configured = false;
    await step("dialogue_allowlist_append_only_or_existing_receipt_requery", "setup", async () => {
      if (phase === "verify" && !state.prepared) block("EXISTING_DIALOGUE_PREPARATION_REQUIRED");
      const noteRows =
        await sql`SELECT id,asset_key FROM private.audio_notes WHERE booking_id=${state.bookingId}`;
      if (!state.prepared) {
        ensure(
          plan.approvedLocalWrites === true && !noteRows.length,
          "EXISTING_NOTE_MUST_NOT_BE_REPLACED",
        );
        let baseCreated = false,
          dialogueCreated = false;
        await sql.begin(async (tx) => {
          await tx`SELECT pg_advisory_xact_lock(hashtextextended('dialogue-fixture:'||${state.bookingId},0))`;
          const base =
            await tx`SELECT enabled FROM private.synthetic_audio_allowlist WHERE booking_id=${state.bookingId}`;
          if (base.length) ensure(base[0].enabled, "EXISTING_AUDIO_ALLOWLIST_DISABLED");
          else {
            await tx`INSERT INTO private.synthetic_audio_allowlist(booking_id,enabled) VALUES(${state.bookingId},true)`;
            baseCreated = true;
          }
          const dialogue =
            await tx`SELECT enabled FROM private.synthetic_audio_dialogue_allowlist WHERE booking_id=${state.bookingId}`;
          if (dialogue.length) ensure(dialogue[0].enabled, "EXISTING_DIALOGUE_ALLOWLIST_DISABLED");
          else {
            await tx`INSERT INTO private.synthetic_audio_dialogue_allowlist(booking_id,enabled) VALUES(${state.bookingId},true)`;
            dialogueCreated = true;
          }
        });
        h.proof.dialogue.preparationWrites.baseAllowlist += Number(baseCreated);
        h.proof.dialogue.preparationWrites.dialogueAllowlist += Number(dialogueCreated);
        state.prepared = true;
        state.preparedAt = new Date().toISOString();
        save();
      }
      const lists =
        await sql`SELECT a.enabled base,d.enabled dialogue FROM private.synthetic_audio_allowlist a
        JOIN private.synthetic_audio_dialogue_allowlist d USING(booking_id) WHERE a.booking_id=${state.bookingId}`;
      ensure(lists[0]?.base && lists[0]?.dialogue, "OWNED_DIALOGUE_ALLOWLIST_NOT_ACTIVE");
      configured = true;
    });
    if (configured && phase !== "prepare") {
      await h.ready();
      const get = async (role) =>
        h.ok(
          await h.rpc(role, "get_audio_note", { _booking_id: state.bookingId }),
          "DIALOGUE_GET_FAILED",
        );
      let attached = false;
      await step(
        "normal_caller_ui_consent_and_new_dialogue_or_readonly_replay",
        "customer_a",
        async () => {
          let current = await get("customer_a");
          if (!state.noteId && phase === "verify") block("EXISTING_OWNED_DIALOGUE_NOTE_REQUIRED");
          if (!state.noteId) {
            ensure(plan.approvedLocalWrites === true, "DIALOGUE_UI_WRITES_NOT_APPROVED");
            if (current.note) {
              ensure(
                state.attachAttemptedAt &&
                  current.note.state === "ready" &&
                  current.note.title === "합성 대화 네 발화" &&
                  Date.parse(current.note.createdAt) >= Date.parse(state.attachAttemptedAt),
                "UNOWNED_NOTE_MUST_NOT_BE_ADOPTED",
              );
            } else {
              for (const role of ["customer_a", "assigned_counselor"]) {
                const view = await get(role);
                if (!view.consent.mine) {
                  const page = await h.visit(role, `/audio-notes?bookingId=${state.bookingId}`);
                  await page
                    .getByRole("checkbox", {
                      name: "합성 음성 노트 이용에 동의합니다",
                      exact: true,
                    })
                    .check();
                  await page.getByRole("button", { name: "동의 저장", exact: true }).click();
                  await expect(page.getByTestId("audio-consent")).toContainText("내 동의: 동의함");
                  h.proof.dialogue.businessWrites.consents++;
                }
              }
              const page = await h.visit("customer_a", `/audio-notes?bookingId=${state.bookingId}`);
              await page
                .getByRole("textbox", { name: "노트 제목", exact: true })
                .fill("합성 대화 네 발화");
              state.attachAttemptedAt = new Date().toISOString();
              save();
              await page.getByRole("button", { name: "합성 음성 연결", exact: true }).click();
              await expect(page.getByTestId("audio-note-state")).toHaveText("연결됨");
              current = await get("customer_a");
              h.proof.dialogue.businessWrites.attachments++;
            }
            ensure(current.available && current.note?.state === "ready", "NEW_DIALOGUE_NOT_READY");
            const permit = h.ok(
              await h.rpc("customer_a", "authorize_audio_note", {
                _booking_id: state.bookingId,
                _note_id: current.note.id,
                _revision: current.note.revision,
              }),
              "DIALOGUE_PERMIT_FAILED",
            );
            ensure(permit.assetKey === "dialogue-synthetic-v1", "DIALOGUE_ASSET_MISMATCH");
            state.noteId = current.note.id;
            state.revision = current.note.revision;
            state.noteCreatedAt = current.note.createdAt;
            state.noteExpiresAt = current.note.expiresAt;
            state.firstAttachmentRun = h.runId;
            save();
          }
          if (!current.available || current.note?.state !== "ready")
            block("OWNED_DIALOGUE_NOT_READY_OR_EXPIRED");
          ensure(
            current.note.id === state.noteId && current.note.revision === state.revision,
            "OWNED_DIALOGUE_REVISION_CHANGED",
          );
          attached = true;
        },
      );
      if (attached)
        for (const role of ["customer_a", "assigned_counselor"]) {
          await step("four_scripted_turns_real_bytes_keyboard_seek_reload", role, async () => {
            const page = await h.visit(role, `/audio-notes?bookingId=${state.bookingId}`);
            await page.getByRole("button", { name: "음성 불러오기", exact: true }).click();
            const turns = page.getByTestId("audio-segment"),
              media = page.locator("audio");
            await expect(turns).toHaveCount(4);
            await expect.poll(() => media.evaluate((a) => a.readyState)).toBeGreaterThanOrEqual(2);
            const bytes = await media.evaluate(async (a) => {
              const buffer = await (await fetch(a.src)).arrayBuffer();
              return {
                length: buffer.byteLength,
                duration: a.duration,
                sha: [...new Uint8Array(await crypto.subtle.digest("SHA-256", buffer))]
                  .map((b) => b.toString(16).padStart(2, "0"))
                  .join(""),
              };
            });
            ensure(
              bytes.length === 567084 &&
                Math.abs(bytes.duration - 17.72) < 0.001 &&
                bytes.sha === "f9b3f5e9cc62dd55f9dee010a090c36f8a42a452ccc8f0b6aa5e32d5cbe469d3",
              "DIALOGUE_BYTES_MISMATCH",
            );
            for (const [index, ms] of [0, 4070, 9505, 13920].entries()) {
              await expect(turns.nth(index)).toContainText(index % 2 ? "상담사 역할" : "고객 역할");
              await turns.nth(index).focus();
              await turns.nth(index).press("Enter");
              await expect
                .poll(() => media.evaluate((a) => a.currentTime))
                .toBeCloseTo(ms / 1000, 2);
              await expect(turns.nth(index)).toHaveAttribute("aria-current", "true");
            }
            await page.getByRole("button", { name: "재생", exact: true }).click();
            await expect.poll(() => media.evaluate((a) => a.currentTime)).toBeGreaterThan(14.1);
            await page.getByRole("button", { name: "일시정지", exact: true }).click();
            await page.setViewportSize({ width: 390, height: 844 });
            await h.screenshot(role, `dialogue-${role}-390`);
            await page.reload({ waitUntil: "domcontentloaded" });
            await expect(page.getByTestId("audio-note-state")).toHaveText("연결됨");
            const again = await get(role);
            ensure(
              again.note.id === state.noteId && again.note.expiresAt === state.noteExpiresAt,
              "DIALOGUE_IDENTITY_OR_EXPIRY_CHANGED",
            );
          });
        }
    }
    await step(
      "all_original_notes_requests_consent_bookings_accounts_preserved",
      "setup",
      async () => {
        const after = await snapshots();
        h.proof.dialogue.originalsUnchanged = Object.fromEntries(
          Object.keys(before).map((key) => [key, before[key] === after[key]]),
        );
        ensure(
          Object.values(h.proof.dialogue.originalsUnchanged).every(Boolean),
          "ORIGINAL_DATA_CHANGED",
        );
      },
    );
  }
} catch (error) {
  if (h)
    await h.step("unexpected_dialogue_error", "setup", async () => {
      throw error;
    });
  else {
    console.log(
      JSON.stringify({
        status: "NOT_RUN",
        code: error.safeCode ?? error.code ?? "PREFLIGHT_FAILED",
      }),
    );
    process.exitCode = 1;
  }
} finally {
  if (h) {
    const result = await h.finish();
    process.exitCode = result.status === "PASS" ? 0 : 1;
  }
}
