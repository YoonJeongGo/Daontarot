import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { digest, readPrivateJson } from "./isolated-harness.mjs";

// The sole Auth owner calls this after createHarness(minimumSql:130).ready().
// This tests real private room persistence only, never a provider or fake reply.
export async function runAiConversations(h) {
  const { ensure, expect, ok, reject, rpc, step, visit } = h;
  const role = "customer_a";
  const resume = h.config.aiRoomResumeReceiptFile
    ? readPrivateJson(h.config.aiRoomResumeReceiptFile)
    : null;
  if (resume)
    ensure(
      resume.syntheticOnly &&
        resume.projectId === h.target.projectId &&
        /^합성 AI 기록 /.test(resume.marker),
      "AI_ROOM_RESUME_TARGET_REQUIRED",
    );
  const receipt = resume ?? {
    syntheticOnly: true,
    projectId: h.target.projectId,
    marker: "합성 AI 기록 " + h.runId,
    roomId: null,
    deleted: false,
  };
  const file =
    h.config.aiRoomResumeReceiptFile ??
    path.join(h.config.outputDirectory, `ai-room-resume-${h.runId}.json`);
  const save = () =>
    fs.writeFileSync(file, JSON.stringify(receipt, null, 2) + "\n", { mode: 0o600 });
  const route = () => "/ai-conversations?roomId=" + receipt.roomId;
  const read = async () =>
    ok(await rpc(role, "ai_get_room", { _id: receipt.roomId, _page: 1 }), "OWN_AI_ROOM_REQUIRED");
  const original = {};
  for (const table of ["ai_rooms", "ai_turns", "ai_messages"])
    original[table] = (
      await h.handle.sql.unsafe(
        `SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text),'[]'::jsonb) data FROM private.${table} x`,
      )
    )[0].data.filter(
      (row) => !resume || (row.id !== resume.roomId && row.room_id !== resume.roomId),
    );
  h.proof.aiRoomScope = {
    provider: "DISABLED",
    realAiResponses: "NOT_RUN",
    originalCharacters: "NOT_IMPLEMENTED",
    newRooms: resume ? 0 : 1,
    newMessages: 0,
    quotaReset: false,
    accountRotation: false,
  };
  await step("ai_room_disabled_provider_create_and_private_list", role, async () => {
    const [settings] = await h.handle
      .sql`SELECT enabled,secret_hex IS NULL secret_absent FROM private.ai_conversation_settings WHERE singleton`;
    ensure(
      settings?.enabled === false && settings.secret_absent === true,
      "AI_PROVIDER_MUST_REMAIN_DISABLED",
    );
    if (receipt.roomId) {
      const result = await read();
      ensure(result.room.title === receipt.marker, "EXACT_AI_RESUME_ROOM_REQUIRED");
      return;
    }
    const [quota] = await h.handle
      .sql`SELECT count(*) FILTER(WHERE created_at>now()-interval '24 hours')::int daily,count(*) FILTER(WHERE deleted_at IS NULL)::int active FROM private.ai_rooms WHERE owner_id=${h.actorId(role)}`;
    ensure(quota.daily < 10 && quota.active < 50, "EXISTING_AI_ROOM_QUOTA_INSUFFICIENT");
    const page = await visit(role, "/ai-conversations");
    await expect(
      page.getByText(
        "지금은 AI 답변을 받을 수 없어요. 저장한 대화는 확인하거나 삭제할 수 있어요.",
        { exact: true },
      ),
    ).toBeVisible();
    await page.getByRole("combobox", { name: "대화 주제", exact: true }).selectOption("mind");
    await page.getByRole("textbox", { name: "대화방 이름", exact: true }).fill(receipt.marker);
    await page.getByRole("button", { name: "대화방 만들기", exact: true }).click();
    await page.waitForURL(
      (url) =>
        url.pathname === "/ai-conversations" &&
        /^[0-9a-f-]{36}$/.test(url.searchParams.get("roomId") ?? ""),
    );
    receipt.roomId = new URL(page.url()).searchParams.get("roomId");
    save();
    await expect(page.getByRole("heading", { name: receipt.marker, exact: true })).toBeVisible();
    const result = await read();
    ensure(
      result.messages.length === 0 && result.total === 0 && result.room.persona === "mind",
      "EMPTY_REAL_ROOM_REQUIRED",
    );
    await page.getByRole("button", { name: "대화 목록", exact: true }).click();
    await expect(page.getByRole("button", { name: receipt.marker, exact: true })).toBeVisible();
    await page.getByRole("button", { name: receipt.marker, exact: true }).click();
    await expect(page.getByRole("textbox", { name: "메시지", exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: "보내기", exact: true })).toBeDisabled();
  });
  await step("ai_room_fresh_foreign_permissions_and_no_fake_messages", role, async () => {
    ensure(receipt.roomId, "AI_ROOM_REQUIRED");
    for (const actor of ["customer_b", "assigned_counselor", "admin", "ops_viewer"]) {
      reject(
        await rpc(actor, "ai_get_room", { _id: receipt.roomId, _page: 1 }),
        "FOREIGN_AI_ROOM_DENIED",
      );
      reject(
        await rpc(actor, "ai_delete_room", { _id: receipt.roomId, _request_id: randomUUID() }),
        "FOREIGN_AI_ROOM_DELETE_DENIED",
      );
      const foreign = ok(
        await rpc(actor, "ai_list_rooms", { _page: 1 }),
        "FOREIGN_OWN_LIST_REQUIRED",
      );
      ensure(!foreign.items.some((row) => row.id === receipt.roomId), "PRIVATE_AI_ROOM_LIST_LEAK");
    }
    const anonymous = await rpc("anonymous", "ai_get_room", { _id: receipt.roomId, _page: 1 });
    ensure(!anonymous.ok && [400, 401, 403, 404].includes(anonymous.status), "ANON_AI_ROOM_DENIED");
    const foreignPage = await visit("customer_b", route());
    await expect(foreignPage.getByRole("alert")).toBeVisible();
    await expect(
      foreignPage.getByRole("heading", { name: receipt.marker, exact: true }),
    ).toHaveCount(0);
    reject(
      await rpc(role, "ai_claim_turn", {
        _room_id: receipt.roomId,
        _body: "합성 비활성 확인",
        _expected_revision: (await read()).room.revision,
        _request_id: randomUUID(),
      }),
      "UNCONFIGURED_AI_SEND_DENIED",
    );
    const result = await read();
    ensure(
      result.total === 0 && result.messages.length === 0 && result.pendingRequest === null,
      "NO_FAKE_AI_MESSAGES",
    );
  });
  await step("ai_room_actual_reload_relogin_and_four_widths", role, async () => {
    ensure(receipt.roomId, "AI_ROOM_REQUIRED");
    const page = await visit(role, route());
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: receipt.marker, exact: true })).toBeVisible();
    await page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
    await page.context().clearCookies();
    await h.login(role, h.sessions.get(role));
    await visit(role, route());
    await expect(page.getByRole("heading", { name: receipt.marker, exact: true })).toBeVisible();
    ensure((await read()).total === 0, "AI_ROOM_RELOGIN_PRESERVED");
    for (const width of [360, 390, 768, 1365]) {
      await page.setViewportSize({ width, height: 900 });
      ensure(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        "AI_ROOM_OVERFLOW",
      );
      await h.screenshot(role, `ai-room-${width}`);
    }
    await page.setViewportSize({ width: 390, height: 900 });
    await page.addStyleTag({ content: "html{font-size:32px!important}" });
    ensure(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      "AI_ROOM_LARGE_FONT_OVERFLOW",
    );
    await h.screenshot(role, "ai-room-200percent");
  });
  await step("ai_room_owner_ui_delete_and_old_records_preserved", role, async () => {
    ensure(receipt.roomId, "AI_ROOM_REQUIRED");
    const page = await visit(role, route());
    await page.getByRole("button", { name: "대화 삭제", exact: true }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "대화 삭제", exact: true })
      .click();
    await page.waitForURL(
      (url) => url.pathname === "/ai-conversations" && !url.searchParams.has("roomId"),
    );
    await expect(page.getByRole("button", { name: receipt.marker, exact: true })).toHaveCount(0);
    reject(
      await rpc(role, "ai_get_room", { _id: receipt.roomId, _page: 1 }),
      "DELETED_AI_ROOM_DENIED",
    );
    const [deleted] = await h.handle
      .sql`SELECT deleted_at IS NOT NULL deleted,title FROM private.ai_rooms WHERE id=${receipt.roomId} AND owner_id=${h.actorId(role)}`;
    ensure(deleted?.deleted && deleted.title === "", "AI_ROOM_DELETION_STATE_REQUIRED");
    for (const table of Object.keys(original)) {
      const rows = (
        await h.handle.sql.unsafe(
          `SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text),'[]'::jsonb) data FROM private.${table} x`,
        )
      )[0].data;
      const hashes = new Set(rows.map(digest));
      ensure(
        original[table].every((row) => hashes.has(digest(row))),
        "EXISTING_AI_RECORD_CHANGED",
      );
    }
    receipt.deleted = true;
    save();
    h.proof.aiRoomResult = {
      ownedRoomCreated: true,
      relogin: true,
      foreignDenied: true,
      deleted: true,
      newMessages: 0,
      oldRecordsPreserved: true,
      provider: "DISABLED",
      actualAiAnswer: "NOT_RUN",
      physicalDevice: "NOT_RUN",
    };
  });
}
