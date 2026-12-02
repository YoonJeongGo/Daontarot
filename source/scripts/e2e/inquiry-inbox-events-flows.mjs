import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createHarness, readPrivateJson } from "./isolated-harness.mjs";

export async function runInquiryInboxEvents(h) {
  const { step, ensure, expect, ok, rpc, api, visit } = h;
  const seed = readPrivateJson(h.config.inboxOwnedSeedFile);
  ensure(
    seed.projectId === h.target.projectId &&
      seed.syntheticOnly &&
      seed.ownedNewFixture &&
      seed.paymentEvidence === "NONE",
    "OWNED_INBOX_SEED_REQUIRED",
  );
  const p = seed.profiles.find((x) => x.key === "inquiry");
  ensure(
    p?.roomId && p.id && seed.marker.startsWith("SYNTHETIC INBOX FIXTURE "),
    "OWNED_INQUIRY_ROOM_REQUIRED",
  );
  const [owned] = await h.handle.sql`SELECT id,user_id,bio FROM public.tarotists WHERE id=${p.id}`;
  ensure(
    owned?.user_id === h.actorId("assigned_counselor") && owned.bio === seed.marker,
    "OWNED_PROFILE_CURRENT_BINDING_REQUIRED",
  );
  const stateFile = path.join(
    h.config.outputDirectory,
    "inbox-events-owned-flow.local-secret.json",
  );
  const state = fs.existsSync(stateFile)
    ? readPrivateJson(stateFile)
    : { projectId: h.target.projectId, counselorId: p.id, roomId: p.roomId };
  ensure(
    state.projectId === h.target.projectId &&
      state.counselorId === p.id &&
      state.roomId === p.roomId,
    "OWNED_EVENTS_STATE_MISMATCH",
  );
  const save = () =>
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  const trace = new Map(),
    statuses = new Map();
  const clients = [];
  let changed = false;
  const list = async (role) => ok(await rpc(role, "list_inquiry_rooms_by_status"), "INBOX_QUERY");
  const row = (page) =>
    page.locator(`[data-testid="inquiry-room-card"][data-room-id="${p.roomId}"]`);
  h.proof.inboxEvents = {
    paymentCalls: 0,
    oldCounselorLinksChanged: 0,
    ownedProfileRelinkingOnly: true,
    clockChanges: 0,
    fixtureSeedDigestOnly: true,
    bookingWrite: "NOT_RUN",
    nativeReassignment: "NOT_RUN",
  };
  try {
    await step("subscribe_real_role_filtered_booking_invalidations", "customer_a", async () => {
      for (const role of h.roles) {
        const c = await h.createRealtimeClient(role);
        clients.push(c);
        trace.set(role, []);
        c.channel("inbox-event-" + h.runId + role)
          .on(
            "postgres_changes",
            {
              event: "INSERT",
              schema: "public",
              table: "inquiry_events",
              filter: "room_id=eq." + p.roomId,
            },
            (event) => trace.get(role).push(event.new),
          )
          .subscribe((s) => statuses.set(role, s));
      }
      await expect.poll(() => h.roles.every((r) => statuses.get(r) === "SUBSCRIBED")).toBe(true);
    });
    await step(
      "new_booking_after_existing_room_refreshes_application_list",
      "customer_a",
      async () => {
        const page = await visit("customer_a", "/messages");
        await expect(row(page)).toBeVisible();
        if (!state.bookingId) {
          ensure(
            (await list("customer_a")).items.find((r) => r.id === p.roomId)?.inboxStatus ===
              "inquiry",
            "EMPTY_INQUIRY_BEFORE_NEW_BOOKING",
          );
          const [day] = await h.handle
            .sql`SELECT ((now() AT TIME ZONE 'Asia/Seoul')::date+3)::text booking_date`;
          const slots = ok(
            await rpc("customer_a", "get_available_booking_slots", {
              _tarotist_id: p.id,
              _booking_date: day.booking_date,
              _duration_min: 30,
            }),
            "UPCOMING_SLOTS",
          );
          const slot = slots.find((x) => x.available && !x.past && !x.booked);
          ensure(slot, "UPCOMING_SLOT_REQUIRED");
          const id = randomUUID();
          const data = ok(
            await api("customer_a", "/rest/v1/bookings", {
              id,
              user_id: h.actorId("customer_a"),
              tarotist_id: p.id,
              booking_date: day.booking_date,
              booking_time: slot.time,
              duration_min: 30,
              party_size: 1,
              price: 30000,
              payment_method: "bank_transfer",
              status: "pending_payment",
              contact_phone: "010-0000-0000",
              memo: seed.marker,
            }),
            "NEW_PENDING_BOOKING",
          );
          ensure(
            data[0]?.id === id && data[0].paid_at === null && data[0].payment_status === "unpaid",
            "NO_PAYMENT_WRITE",
          );
          state.bookingId = id;
          state.firstWriteRunId = h.runId;
          save();
          h.proof.inboxEvents.bookingWrite = "FRESH_AUTHENTICATED_REST_INSERT";
          await expect
            .poll(() => trace.get("customer_a").some((e) => e.kind === "booking"))
            .toBe(true);
          await expect
            .poll(() => trace.get("assigned_counselor").some((e) => e.kind === "booking"))
            .toBe(true);
        } else
          h.proof.inboxEvents.bookingWrite = {
            status: "EXISTING_RECORD_REQUERY",
            firstWriteRunId: state.firstWriteRunId,
          };
        await expect(row(page).getByTestId("inquiry-representative-booking")).toHaveAttribute(
          "data-booking-id",
          state.bookingId,
        );
        await expect(row(page)).toContainText("입금 대기");
        for (const role of ["customer_b", "unrelated_counselor", "admin", "ops_viewer"])
          ensure(
            trace.get(role).length === 0 &&
              ok(
                await api(role, "/rest/v1/inquiry_events?room_id=eq." + p.roomId),
                "PRIVATE_EVENT_READ",
              ).length === 0,
            "NONPARTICIPANT_EVENTS_HIDDEN",
          );
        for (const e of trace.get("customer_a"))
          ensure(
            Object.keys(e).every((k) =>
              ["id", "room_id", "message_seq", "kind", "created_at"].includes(k),
            ),
            "REDACTED_EVENT_FIELDS_ONLY",
          );
      },
    );
    await step(
      "owned_profile_reassignment_preserves_history_and_revokes_booking_projection",
      "assigned_counselor",
      async () => {
        ensure(state.bookingId, "NEW_BOOKING_REQUIRED");
        const page = await visit("assigned_counselor", "/messages");
        await expect(row(page)).toBeVisible();
        await expect(row(page).getByTestId("inquiry-representative-booking")).toHaveCount(1);
        await h.handle
          .sql`UPDATE public.tarotists SET user_id=${h.actorId("unrelated_counselor")} WHERE id=${p.id} AND bio=${seed.marker} AND user_id=${owned.user_id}`;
        changed = true;
        await expect(row(page).getByTestId("inquiry-representative-booking")).toHaveCount(0);
        const old = ok(
          await rpc("assigned_counselor", "get_inquiry_messages", { _room_id: p.roomId }),
          "OLD_CONVERSATION_RETAINED",
        );
        ensure(
          old.room.bookingIds.length === 0 && old.room.canSend === false,
          "OLD_BOOKINGS_REVOKED",
        );
        const current = (await list("assigned_counselor")).items.find((r) => r.id === p.roomId);
        ensure(
          current?.inboxStatus === "inquiry" && current.representativeBooking === null,
          "CURRENT_BOOKING_RIGHTS_REQUIRED",
        );
        for (const role of ["unrelated_counselor", "admin", "ops_viewer", "customer_b"]) {
          const result = await rpc(role, "get_inquiry_messages", { _room_id: p.roomId });
          h.reject(result, "NEW_OR_ADMIN_NOT_OLD_PARTICIPANT");
          ensure(
            /INQUIRY_FORBIDDEN/.test(result.data?.message ?? ""),
            "DOMAIN_PERMISSION_DENIAL_REQUIRED",
          );
        }
        ensure(
          ok(
            await rpc("customer_a", "get_inquiry_messages", { _room_id: p.roomId }),
            "CUSTOMER_BOOKING_RETAINED",
          ).room.bookingIds.includes(state.bookingId),
          "CUSTOMER_OWN_BOOKING_RETAINED",
        );
        ensure(
          ok(
            await api(
              "assigned_counselor",
              "/rest/v1/inquiry_events?room_id=eq." + p.roomId + "&kind=eq.booking",
            ),
            "FORMER_BOOKING_EVENTS_QUERY",
          ).length === 0,
          "FORMER_BOOKING_EVENTS_REVOKED",
        );
        ensure(
          ok(
            await api(
              "unrelated_counselor",
              "/rest/v1/bookings?id=eq." + state.bookingId + "&select=id",
            ),
            "CURRENT_ASSIGNEE_BOOKING_QUERY",
          ).length === 1,
          "CURRENT_ASSIGNEE_BOOKING_ACCESS",
        );
        h.proof.inboxEvents.nativeReassignment =
          "FRESH_OWNED_SYNTHETIC_PROFILE_ONLY_ACTUAL_AUTH_VISIBILITY";
      },
    );
  } finally {
    if (changed)
      await step(
        "restore_exact_owned_profile_link_and_recheck_customer_counselor",
        "customer_a",
        async () => {
          const rows = await h.handle
            .sql`UPDATE public.tarotists SET user_id=${owned.user_id} WHERE id=${p.id} AND bio=${seed.marker} AND user_id=${h.actorId("unrelated_counselor")} RETURNING id`;
          ensure(rows.length === 1, "EXACT_OWNED_RELINK_RESTORE");
          ensure(
            ok(
              await rpc("assigned_counselor", "get_inquiry_messages", { _room_id: p.roomId }),
              "RESTORED_ROOM",
            ).room.bookingIds.includes(state.bookingId),
            "RESTORED_BOOKING_VISIBILITY",
          );
          h.proof.inboxEvents.restored = true;
        },
      );
    for (const c of clients) await c.removeAllChannels();
  }
  await step(
    "real_elapsed_consultation_completion_and_status_projection",
    "assigned_counselor",
    async () => {
      const b = seed.completionBooking;
      ensure(
        b?.fixtureSeedOnly && b.paymentEvidence === "NONE",
        "EXPLICIT_UNPAID_COMPLETION_FIXTURE_REQUIRED",
      );
      const [before] = await h.handle
        .sql`SELECT id,status,payment_status,paid_at,memo,now() server_time,
      (booking_date+booking_time+duration_min*interval '1 minute') AT TIME ZONE 'Asia/Seoul'<=now() elapsed
      FROM public.bookings WHERE id=${b.id} AND user_id=${h.actorId("customer_a")} AND tarotist_id=${b.counselorId}`;
      ensure(
        before?.memo === seed.marker &&
          before.payment_status === "unpaid" &&
          before.paid_at === null,
        "OWNED_UNPAID_FIXTURE_MATCH",
      );
      if (!before.elapsed)
        throw Object.assign(new Error("REAL_END_NOT_REACHED"), {
          safeCode: "REAL_END_NOT_REACHED",
          blocked: true,
        });
      const done = ok(
        await rpc("assigned_counselor", "complete_booking_consultation", { _booking_id: b.id }),
        "ACTUAL_ELAPSED_COMPLETION",
      );
      ensure(done.status === "completed", "ACTUAL_COMPLETED_STATE");
      const roomId = seed.profiles.find((x) => x.key === "completed").roomId;
      for (const role of ["customer_a", "assigned_counselor"]) {
        const item = (await list(role)).items.find((x) => x.id === roomId);
        ensure(
          item?.inboxStatus === "completed" && item.representativeBooking?.id === b.id,
          "COMPLETED_REPRESENTATIVE",
        );
        const page = await visit(role, "/messages?status=completed");
        await expect(
          page.locator(`[data-testid="inquiry-room-card"][data-room-id="${roomId}"]`),
        ).toBeVisible();
      }
      const [after] = await h.handle
        .sql`SELECT status,payment_status,paid_at FROM public.bookings WHERE id=${b.id}`;
      ensure(
        after.status === "completed" && after.payment_status === "unpaid" && after.paid_at === null,
        "NO_PAYMENT_STATE_CHANGE",
      );
      h.proof.inboxEvents.completion = {
        serverTime: before.server_time,
        afterRealEnd: true,
        initialState: "EXPLICIT_CONFIRMED_UNPAID_FIXTURE",
        transition:
          before.status === "completed"
            ? "EXISTING_COMPLETED_RPC_RETRY"
            : "FRESH_AUTHENTICATED_COMPLETION",
        paymentEvidence: "NONE",
      };
    },
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    h = await createHarness({
      configPath: process.argv[process.argv.indexOf("--config") + 1],
      label: "inquiry-inbox-events",
      minimumSql: 135,
    });
    await h.ready();
    await runInquiryInboxEvents(h);
  } catch (error) {
    if (h)
      await h.step("events_unexpected", "customer_a", async () => {
        throw error;
      });
    else {
      console.log(
        JSON.stringify({
          status: "FAIL",
          code: error.safeCode ?? error.code ?? "PREFLIGHT_FAILED",
        }),
      );
      process.exitCode = 1;
    }
  } finally {
    if (h) {
      const proof = await h.finish();
      process.exitCode = proof.status === "PASS" ? 0 : 1;
    }
  }
}
