import fs from "node:fs";
import path from "node:path";
import { createHarness, readPrivateJson } from "./isolated-harness.mjs";

// The fixture is created once through current booking constraints. Its real end
// time must pass before completion; neither the database clock nor guards move.
export async function runConsultationNotes(h, { complete = false } = {}) {
  const { ensure, expect, step, ok, rpc, api, visit } = h;
  const receipt = readPrivateJson(h.config.noteFixtureFile);
  ensure(
    receipt.projectId === h.target.projectId &&
      receipt.syntheticOnly &&
      receipt.ownedNewFixture &&
      receipt.noTriggerDisabled &&
      receipt.paymentEvidence === "NONE" &&
      /^SYNTHETIC NOTE FIXTURE /.test(receipt.marker),
    "OWNED_NOTE_FIXTURE_REQUIRED",
  );
  const [booking] = await h.handle.sql`SELECT * FROM public.bookings WHERE id=${receipt.id}`;
  ensure(
    booking?.memo === receipt.marker &&
      booking.user_id === h.actorId("customer_a") &&
      booking.tarotist_id === h.fixture.assignedCounselorId,
    "NOTE_FIXTURE_IDENTITY",
  );
  const recordPath = path.join(
    h.config.outputDirectory,
    "note-write-" + receipt.id + ".local-secret.json",
  );
  const prior = fs.existsSync(recordPath) ? readPrivateJson(recordPath) : null;
  const marker = prior?.marker ?? "합성 상담 기록 " + h.runId;
  let captured = prior?.captured;
  const entries = [
    ["customer_a", "customer"],
    ["assigned_counselor", "tarotist"],
  ];
  const expected = Object.fromEntries(
    entries.map(([role]) => [
      role,
      { question: marker + " " + role + " 질문", summary: marker + " " + role + " 요약" },
    ]),
  );
  h.proof.consultationNotes = {
    bookingId: receipt.id,
    fixtureCreatedAt: receipt.createdAt,
    actualEnd: receipt.ends_at,
    noTriggerDisabled: true,
    paymentEvidence: "NONE",
    statusAtStart: booking.status,
    completionTransitionThisRun: false,
    contentWrittenThisRun: false,
    priorWriteRun: prior?.runId ?? null,
  };
  const notes = () =>
    h.handle
      .sql`SELECT * FROM public.consultation_notes WHERE booking_id=${receipt.id} ORDER BY author_role`;
  const verifyContents = async () => {
    const rows = await notes();
    ensure(rows.length === 2, "TWO_CONTENTFUL_NOTES_REQUIRED");
    for (const [role, author] of entries) {
      const row = rows.find((x) => x.author_role === author);
      ensure(
        row?.question === expected[role].question && row.result_summary === expected[role].summary,
        "SAVED_NOTE_CONTENT_MISMATCH",
      );
    }
  };
  await step(
    prior
      ? "contentful_notes_prior_write_receipt_and_persisted_content"
      : "contentful_notes_new_customer_and_counselor_actual_UI_save",
    "customer_a",
    async () => {
      if (prior) {
        ensure(
          prior.bookingId === receipt.id && prior.projectId === h.target.projectId,
          "PRIOR_NOTE_RECEIPT_MISMATCH",
        );
        await verifyContents();
        return;
      }
      ensure(
        booking.status === "confirmed" && (await notes()).length === 0,
        "EMPTY_OWNED_CONFIRMED_FIXTURE_REQUIRED",
      );
      for (const [role] of entries) {
        const page = await visit(role, "/consultation/" + receipt.id);
        await page.getByLabel("질문 / 고민", { exact: true }).fill(expected[role].question);
        await page.getByLabel("전체 요약 / 결론", { exact: true }).fill(expected[role].summary);
        await h.fresh(role, "note_UI_save");
        const pending = page.waitForRequest(
          (r) =>
            r.method() === "POST" &&
            new URL(r.url()).pathname.startsWith("/_server") &&
            r.postData()?.includes(receipt.id) &&
            r.postData()?.includes("resultSummary"),
        );
        await page.getByRole("button", { name: "저장", exact: true }).click();
        const request = await pending;
        await (await request.response()).finished();
        if (role === "customer_a")
          captured = {
            url: request.url(),
            body: request.postData(),
            headers: Object.fromEntries(
              Object.entries(request.headers()).filter(
                ([key]) =>
                  ![
                    "authorization",
                    "cookie",
                    "content-length",
                    "host",
                    "connection",
                    "accept-encoding",
                  ].includes(key.toLowerCase()),
              ),
            ),
          };
        await expect
          .poll(async () => {
            const rows = await notes();
            return rows.some((x) => x.question === expected[role].question);
          })
          .toBe(true);
      }
      await verifyContents();
      ensure(captured, "ACTUAL_SAVED_SERVER_REQUEST_REQUIRED");
      fs.writeFileSync(
        recordPath,
        JSON.stringify(
          {
            projectId: h.target.projectId,
            bookingId: receipt.id,
            marker,
            captured,
            runId: h.runId,
          },
          null,
          2,
        ) + "\n",
        { mode: 0o600 },
      );
      h.proof.consultationNotes.contentWrittenThisRun = true;
    },
  );
  await step(
    "contentful_notes_both_participants_actual_view_and_relogin",
    "customer_a",
    async () => {
      await verifyContents();
      for (const [role] of entries) {
        const peer = role === "customer_a" ? "assigned_counselor" : "customer_a";
        const page = await visit(role, "/consultation/" + receipt.id);
        if (booking.status === "confirmed")
          await expect(page.getByLabel("질문 / 고민", { exact: true })).toHaveValue(
            expected[role].question,
          );
        await expect(page.getByText(expected[peer].summary, { exact: true })).toBeVisible();
        ensure(
          ok(
            await api(role, "/rest/v1/consultation_notes?booking_id=eq." + receipt.id),
            "PARTICIPANT_NOTES",
          ).length === 2,
          "BOTH_NOTES_READABLE",
        );
      }
      await h.login("customer_a", h.sessions.get("customer_a"));
      const page = await visit("customer_a", "/consultation/" + receipt.id);
      await expect(
        page.getByText(expected.assigned_counselor.summary, { exact: true }),
      ).toBeVisible();
      await h.screenshot(
        "customer_a",
        "contentful-notes-" + (complete ? "completion-phase" : "confirmed"),
      );
    },
  );
  async function replay(role) {
    ensure(captured, "CAPTURED_SAVE_REQUIRED");
    await h.fresh(role, "note_actual_server_write_denial");
    const url = new URL(captured.url);
    ensure(
      url.origin === h.target.appOrigin && url.pathname.startsWith("/_server"),
      "APP_SERVER_ONLY",
    );
    const response = await fetch(url, {
      method: "POST",
      headers: { ...captured.headers, authorization: "Bearer " + h.sessions.get(role).token },
      body: captured.body,
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    h.proof.applicationRequests++;
    ensure(response.status !== 401, "AUTH401_IS_NOT_PERMISSION_EVIDENCE");
    return response.text();
  }
  await step(
    "contentful_notes_nonparticipants_actual_API_UI_and_write_denied",
    "customer_a",
    async () => {
      for (const role of ["customer_b", "unrelated_counselor", "admin", "ops_viewer"]) {
        ensure(
          ok(
            await api(role, "/rest/v1/consultation_notes?booking_id=eq." + receipt.id),
            "FOREIGN_NOTE_QUERY",
          ).length === 0,
          "FOREIGN_NOTE_ROW_LEAK",
        );
        const page = await visit(role, "/consultation/" + receipt.id);
        await expect(
          page.getByRole("heading", { name: "상담을 열 수 없어요", exact: true }),
        ).toBeVisible();
        await expect(page.getByText(marker, { exact: false })).toHaveCount(0);
      }
      ensure(
        /예약을 찾을 수 없어요|고객 노트는 예약자만|접근할 권한/.test(await replay("customer_b")),
        "FOREIGN_ACTUAL_NOTE_WRITE_DENIED",
      );
      await verifyContents();
    },
  );
  if (complete)
    await step(
      "contentful_notes_actual_elapsed_completion_readonly_and_write_denied",
      "assigned_counselor",
      async () => {
        const [clock] = await h.handle
          .sql`SELECT now() server_time,(booking_date+booking_time+duration_min*interval '1 minute') AT TIME ZONE 'Asia/Seoul'<=now() elapsed FROM public.bookings WHERE id=${receipt.id}`;
        h.proof.consultationNotes.completionCheckedAt = clock.server_time;
        if (!clock.elapsed)
          throw Object.assign(new Error("REAL_CONSULTATION_END_NOT_REACHED"), {
            safeCode: "REAL_CONSULTATION_END_NOT_REACHED",
            blocked: true,
          });
        ensure(
          ok(
            await rpc("assigned_counselor", "complete_booking_consultation", {
              _booking_id: receipt.id,
            }),
            "ACTUAL_NOTE_COMPLETION",
          ).status === "completed",
          "COMPLETED_STATUS",
        );
        for (const [role] of entries) {
          const page = await visit(role, "/consultation/" + receipt.id);
          await expect(page.getByText("상담 완료 · 읽기 전용", { exact: true })).toBeVisible();
          await expect(page.getByRole("textbox")).toHaveCount(0);
          await expect(page.getByRole("button", { name: "저장", exact: true })).toHaveCount(0);
          await expect(page.getByText(expected[role].summary, { exact: true })).toBeVisible();
        }
        ensure(
          (await replay("customer_a")).includes("결제 확정된 예약만 상담 노트를 저장할 수 있어요"),
          "COMPLETED_APP_WRITE_DENIED",
        );
        const result = await api(
          "customer_a",
          "/rest/v1/consultation_notes?booking_id=eq." + receipt.id + "&author_role=eq.customer",
          { question: "차단되어야 하는 변경" },
          "PATCH",
        );
        ensure(result.ok && result.data.length === 0, "COMPLETED_REST_WRITE_DENIED");
        await verifyContents();
        await h.login("customer_a", h.sessions.get("customer_a"));
        const page = await visit("customer_a", "/consultation/" + receipt.id);
        await expect(
          page.getByText(expected.assigned_counselor.summary, { exact: true }),
        ).toBeVisible();
        await h.screenshot("customer_a", "completed-contentful-notes");
        h.proof.consultationNotes.completedWithRealElapsedClock = true;
        h.proof.consultationNotes.completionTransitionThisRun = booking.status !== "completed";
      },
    );
  await step("contentful_notes_four_widths_and_large_font", "customer_a", async () => {
    const page = await visit("customer_a", "/consultation/" + receipt.id);
    await expect(
      page.getByText(expected.assigned_counselor.summary, { exact: true }),
    ).toBeVisible();
    for (const width of [360, 390, 768, 1365]) {
      await page.setViewportSize({ width, height: 900 });
      ensure(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        "NOTES_HORIZONTAL_OVERFLOW",
      );
      await h.screenshot("customer_a", "notes-" + width);
    }
    await page.setViewportSize({ width: 390, height: 900 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await h.screenshot("customer_a", "notes-font200");
    ensure(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      "NOTES_200FONT_OVERFLOW",
    );
    await page.evaluate(() => (document.documentElement.style.fontSize = ""));
    await page.setViewportSize({ width: 1365, height: 900 });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    h = await createHarness({
      configPath: process.argv[process.argv.indexOf("--config") + 1],
      label: "consultation-notes",
    });
    await h.ready();
    await runConsultationNotes(h, { complete: process.argv.includes("--complete") });
  } catch (error) {
    if (h)
      await h.step("consultation_notes_unexpected", "admin", async () => {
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
}
