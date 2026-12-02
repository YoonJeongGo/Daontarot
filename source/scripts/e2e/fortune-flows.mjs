import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createHarness, digest, readPrivateJson } from "./isolated-harness.mjs";

const kinds = ["daily", "compatibility"];
const routeFor = (kind) => (kind === "daily" ? "/fortune" : "/compatibility");
const menuFor = (kind) => (kind === "daily" ? "운세" : "궁합");
const titleFor = (kind) => (kind === "daily" ? "운세 기록" : "궁합 기록");
const roleFor = (kind) => (kind === "daily" ? "customer_a" : "customer_b");
const canonical = (value) =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, canonical(value[key])]),
        )
      : value;

// Actual local Auth/application/RPC flow. Birth data below is invented test input.
// Never reconstruct deleted records or replace accounts to obtain fresh evidence.
export async function runFortune(h) {
  const { ensure, expect, ok, rpc, step, visit } = h;
  const statePath = path.join(h.config.outputDirectory, "fortune-owned-flow.local-secret.json");
  const freshFixture = !fs.existsSync(statePath);
  const state = freshFixture
    ? {
        schemaVersion: 1,
        projectId: h.target.projectId,
        syntheticOnly: true,
        owners: { daily: h.actorId("customer_a"), compatibility: h.actorId("customer_b") },
        marker: "합성 입력 " + h.runId.slice(0, 19),
        records: {},
      }
    : readPrivateJson(statePath);
  ensure(
    state.schemaVersion === 1 &&
      state.projectId === h.target.projectId &&
      state.syntheticOnly === true &&
      kinds.every((kind) => state.owners[kind] === h.actorId(roleFor(kind))),
    "FORTUNE_OWNED_STATE_MISMATCH",
  );
  const save = () =>
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  for (const kind of kinds)
    state.records[kind] ??= {
      id: null,
      label: state.marker + " " + menuFor(kind),
      receipts: {},
      requests: {},
      captures: {},
    };
  save();
  const proof = (h.proof.fortune = {
    syntheticOnly: true,
    freshFixture,
    maximumOwnedRecords: 2,
    recordsCreatedThisRun: 0,
    directDatabaseWrites: 0,
    newAccounts: 0,
    calculationPerformed: false,
    interpretationStatus: "OWNER_RULE_DECISION_REQUIRED",
    providerCalls: 0,
    applicationMutations: [],
    receiptsResumed: [],
    deletedRequestChecks: [],
  });
  const inputFor = (kind, edited = false) => ({
    label: state.records[kind].label + (edited ? " 수정" : ""),
    calendar: "solar",
    consent: true,
    people:
      kind === "daily"
        ? [
            {
              birthDate: edited ? "2000-01-03" : "2000-01-02",
              birthTime: edited ? "08:15" : null,
              sex: edited ? "female" : "unspecified",
            },
          ]
        : [
            { birthDate: "2001-02-03", birthTime: edited ? null : "09:20", sex: "male" },
            {
              birthDate: edited ? "1999-12-30" : "1999-12-31",
              birthTime: edited ? "17:45" : null,
              sex: "unspecified",
            },
          ],
    relationship: kind === "daily" ? null : edited ? "work" : "friend",
  });
  const list = async (kind, role = roleFor(kind)) =>
    ok(await rpc(role, "fortune_record_list", { _kind: kind }), "FORTUNE_LIST_READ");
  const get = async (kind, role = roleFor(kind)) => {
    ensure(state.records[kind].id, "FORTUNE_OWNED_RECORD_REQUIRED");
    const data = ok(
      await rpc(role, "fortune_record_get", { _id: state.records[kind].id }),
      "FORTUNE_RECORD_READ",
    );
    ensure(
      data.actorId === h.actorId(role) && data.record.kind === kind,
      "FORTUNE_RETURNED_IDENTITY_MISMATCH",
    );
    return data.record;
  };
  const reject = (result, code, expected) => {
    ensure(![401, 429].includes(result.status), code + "_AUTH_OR_RATE_LIMIT_IS_NOT_DENIAL");
    h.reject(result, code);
    ensure(typeof expected === "string", code + "_EXPECTED_ERROR_REQUIRED");
    ensure(
      expected.startsWith("FORTUNE_")
        ? result.data?.message === expected
        : result.data?.code === expected,
      code + "_ERROR_KIND",
    );
  };
  const blocked = (code) => {
    throw Object.assign(new Error(code), { safeCode: code, blocked: true });
  };
  const receipt = (kind, key, extra = {}) => {
    state.records[kind].receipts[key] = {
      runId: h.runId,
      sourceFingerprint: h.proof.sourceFingerprint,
      checkedAt: new Date().toISOString(),
      ...extra,
    };
    save();
  };
  const resumeReceipt = (kind, key) => {
    const evidence = state.records[kind].receipts[key];
    if (!evidence) blocked("FORTUNE_DELETED_WITHOUT_OWNED_" + key.toUpperCase() + "_RECEIPT");
    proof.receiptsResumed.push({
      kind,
      key,
      firstRunId: evidence.runId,
      firstSourceFingerprint: evidence.sourceFingerprint,
      freshExecution: false,
    });
  };
  const isDeleted = async (kind) => {
    const entry = state.records[kind];
    if (!entry.id) return false;
    const rows = await h.handle
      .sql`SELECT owner_id FROM private.fortune_records WHERE id=${entry.id}`;
    ensure(!rows.length || rows[0].owner_id === state.owners[kind], "FORTUNE_OWNERSHIP_CHANGED");
    return rows.length === 0;
  };

  // Recover a response-lost UI create by the exact owned label. Never create a third fixture.
  for (const kind of kinds) {
    const entry = state.records[kind];
    if (entry.id) continue;
    const matching = (await list(kind)).items.filter((r) =>
      [entry.label, entry.label + " 수정"].includes(r.label),
    );
    ensure(matching.length <= 1, "FORTUNE_OWNED_RECORD_DUPLICATED");
    if (matching[0]) {
      entry.id = matching[0].id;
      save();
    }
  }
  const ownedIds = () => kinds.map((kind) => state.records[kind].id).filter(Boolean);
  const original = {};
  for (const table of [
    "public.bookings",
    "public.profiles",
    "public.consultation_notes",
    "private.inquiry_messages",
  ]) {
    original[table] = digest(
      (
        await h.handle.sql.unsafe(
          `SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text),'[]'::jsonb) data FROM ${table} x`,
        )
      )[0].data,
    );
  }
  const readOtherRecords = async () =>
    (
      await h.handle.sql`SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]'::jsonb) data
    FROM private.fortune_records r WHERE r.id IS DISTINCT FROM ${state.records.daily.id}::uuid
      AND r.id IS DISTINCT FROM ${state.records.compatibility.id}::uuid`
    )[0].data;
  const readOtherRequests = async () =>
    (
      await h.handle
        .sql`SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.owner_id,r.request_id),'[]'::jsonb) data
    FROM private.fortune_record_requests r WHERE r.record_id IS DISTINCT FROM ${state.records.daily.id}::uuid
      AND r.record_id IS DISTINCT FROM ${state.records.compatibility.id}::uuid`
    )[0].data;
  const otherRecordsBefore = digest(await readOtherRecords());
  const otherRequestsBefore = digest(await readOtherRequests());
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
  async function applicationClick(kind, locator, label) {
    const role = roleFor(kind),
      page = h.sessions.get(role).page;
    await h.fresh(role, "fortune-app:" + label);
    await hydrated(locator);
    await expect(locator).toBeEnabled();
    const pending = page.waitForRequest(
      (r) =>
        r.method() === "POST" &&
        new URL(r.url()).origin === h.target.appOrigin &&
        new URL(r.url()).pathname.startsWith("/_server") &&
        r.postData()?.includes("requestId"),
    );
    await locator.click();
    const request = await pending,
      response = await request.response();
    ensure(response?.ok(), "FORTUNE_APPLICATION_SUCCESS_RESPONSE_REQUIRED");
    await response.finished();
    const captured = {
      path: new URL(request.url()).pathname,
      contentType: request.headers()["content-type"],
      body: request.postData(),
    };
    ensure(
      !/access_token|refresh_token|Bearer\s/i.test(captured.body),
      "FORTUNE_CAPTURE_CONTAINS_SESSION",
    );
    state.records[kind].captures[label] = captured;
    proof.applicationMutations.push({
      kind,
      label,
      role,
      status: response.status(),
      bodySha256: digest(captured.body),
    });
    save();
    return captured;
  }
  async function appReplay(role, captured) {
    ensure(
      captured && captured.path.startsWith("/_server"),
      "FORTUNE_OWNED_APPLICATION_REQUEST_REQUIRED",
    );
    await h.fresh(role, "fortune_application_replay");
    const response = await fetch(h.target.appOrigin + captured.path, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(20000),
      headers: {
        "content-type": captured.contentType,
        "x-tsr-serverFn": "true",
        origin: h.target.appOrigin,
        authorization: "Bearer " + h.sessions.get(role).token,
      },
      body: captured.body,
    });
    h.proof.applicationRequests++;
    ensure(![401, 429].includes(response.status), "AUTH_OR_RATE_LIMIT_IS_NOT_PERMISSION_EVIDENCE");
    return response.text();
  }
  async function unavailableView(kind, viewer, input, mode, reload = false) {
    const entry = state.records[kind],
      page = h.sessions.get(viewer).page;
    await h.fresh(viewer, "fortune_unavailable_view:" + mode);
    const pending = page.waitForResponse((response) => {
      const request = response.request(),
        url = new URL(response.url());
      return (
        request.method() === "POST" &&
        url.origin === h.target.appOrigin &&
        url.pathname.startsWith("/_server") &&
        request.postData()?.includes(entry.id) &&
        !request.postData()?.includes("requestId")
      );
    });
    if (reload) await page.reload({ waitUntil: "domcontentloaded" });
    else await visit(viewer, routeFor(kind) + "?recordId=" + entry.id);
    const response = await pending;
    ensure(
      ![401, 429].includes(response.status()),
      "FORTUNE_VIEW_AUTH_OR_RATE_LIMIT_IS_NOT_DENIAL",
    );
    const body = await response.text();
    ensure(body.includes("이 기록을 열 수 없어요."), "FORTUNE_ACTUAL_VIEW_DOMAIN_DENIAL_REQUIRED");
    // useCommunityLoad intentionally masks non-authentication errors via safeReadError.
    // The generic UI notice alone is not permission evidence: the actual function
    // response above and caller-authenticated RPC checks must both identify NOT_FOUND.
    await expect(page.getByRole("alert")).toContainText(
      "정보를 불러오지 못했습니다. 잠시 후 다시 시도해주세요.",
    );
    await expect(page.getByTestId("fortune-record-detail")).toHaveCount(0);
    const shown = await page.locator("main").innerText();
    const privateValues = [
      input.label,
      ...input.people.flatMap((person) => [person.birthDate, person.birthTime].filter(Boolean)),
    ];
    for (const value of privateValues)
      ensure(
        !shown.includes(value) && !body.includes(value),
        "FORTUNE_UNAVAILABLE_VIEW_PRIVATE_INPUT_LEAK",
      );
    proof.unavailableReads ??= [];
    proof.unavailableReads.push({
      kind,
      viewer,
      mode,
      responseStatus: response.status(),
      actualFunctionNotFound: true,
      safeUiNotice: true,
      detailAbsent: true,
      privateInputAbsent: true,
    });
  }
  async function menu(kind, role = roleFor(kind)) {
    const page = await visit(role, "/play");
    await page
      .locator("main")
      .getByRole("link", { name: menuFor(kind), exact: true })
      .click();
    await page.waitForURL((url) => url.pathname === routeFor(kind));
    await expect(page.getByRole("heading", { name: titleFor(kind), exact: true })).toBeVisible();
    return page;
  }
  async function detail(kind) {
    const page = await menu(kind),
      entry = state.records[kind];
    ensure(entry.id, "FORTUNE_OWNED_RECORD_REQUIRED");
    const item = (await list(kind)).items.find((r) => r.id === entry.id);
    ensure(item, "FORTUNE_LIST_ITEM_REQUIRED");
    await page.getByTestId("fortune-record-row").filter({ hasText: item.label }).click();
    await page.waitForURL((url) => url.searchParams.get("recordId") === entry.id);
    await expect(page.getByTestId("fortune-record-detail")).toBeVisible();
    return page;
  }
  async function fill(page, input) {
    await page.getByLabel("기록 이름 (선택)", { exact: true }).fill(input.label);
    for (const [index, person] of input.people.entries()) {
      const name = index === 0 ? "본인" : "상대";
      await page.getByLabel(name + " 생년월일 (양력)", { exact: true }).fill(person.birthDate);
      await page
        .getByLabel(name + " 출생시각 모름", { exact: true })
        .setChecked(person.birthTime === null);
      if (person.birthTime !== null)
        await page.getByLabel(name + " 출생시각", { exact: true }).fill(person.birthTime);
      await page
        .getByRole("combobox", { name: name + " 성별 (선택)", exact: true })
        .selectOption(person.sex);
    }
    if (input.relationship)
      await page
        .getByRole("combobox", { name: "관계", exact: true })
        .selectOption(input.relationship);
    await page
      .getByLabel(
        input.people.length === 2
          ? "상대방의 동의를 받았으며 입력 정보를 내 기록으로 저장하는 데 동의해요."
          : "입력 정보를 내 기록으로 저장하는 데 동의해요.",
        { exact: true },
      )
      .check();
  }
  async function matchRequest(kind, label, payload) {
    const entry = state.records[kind],
      capture = entry.captures[label];
    ensure(capture, "FORTUNE_CAPTURE_REQUIRED");
    const rows = await h.handle.sql`SELECT request_id FROM private.fortune_record_requests
      WHERE owner_id=${state.owners[kind]} AND record_id=${entry.id} AND action='save'`;
    const matching = rows.filter((r) => capture.body.includes(r.request_id));
    ensure(matching.length === 1, "FORTUNE_APP_REQUEST_DB_MATCH_REQUIRED");
    entry.requests[label] = { ...payload, _request_id: matching[0].request_id };
    save();
  }
  async function assertRecord(kind, expected) {
    const record = await get(kind);
    ensure(
      digest(canonical(record.input)) === digest(canonical(expected)),
      "FORTUNE_SAVED_INPUT_MISMATCH",
    );
    ensure(
      record.resultStatus === "calculation_unavailable" && record.result === null,
      "FORTUNE_MUST_NOT_CLAIM_CALCULATION",
    );
    const [row] = await h.handle
      .sql`SELECT owner_id,kind,input,revision FROM private.fortune_records WHERE id=${record.id}`;
    ensure(
      row?.owner_id === state.owners[kind] &&
        row.kind === kind &&
        row.revision === record.revision &&
        digest(canonical(row.input)) === digest(canonical(expected)),
      "FORTUNE_DATABASE_INPUT_MISMATCH",
    );
    return record;
  }
  async function erased(kind) {
    const entry = state.records[kind];
    ensure(entry.id, "FORTUNE_DELETED_RECORD_ID_REQUIRED");
    const rows = await h.handle.sql`SELECT * FROM private.fortune_records WHERE id=${entry.id}`;
    ensure(rows.length === 0, "FORTUNE_BIRTH_INPUT_NOT_ERASED");
    const tombstones = await h.handle
      .sql`SELECT action,payload_hash FROM private.fortune_record_requests
      WHERE owner_id=${state.owners[kind]} AND record_id=${entry.id}`;
    ensure(
      tombstones.some((r) => r.action === "save") && tombstones.some((r) => r.action === "delete"),
      "FORTUNE_OWNED_TOMBSTONES_REQUIRED",
    );
    ensure(
      tombstones.filter((r) => r.action === "save").every((r) => r.payload_hash === null),
      "FORTUNE_BIRTH_DERIVED_HASH_NOT_ERASED",
    );
    ensure(!(await list(kind)).items.some((r) => r.id === entry.id), "FORTUNE_DELETED_LIST_LEAK");
    return tombstones;
  }

  try {
    for (const kind of kinds) {
      const role = roleFor(kind),
        entry = state.records[kind];
      await step(
        "fortune_" + kind + "_menu_create_actual_input_or_owned_resume",
        role,
        async () => {
          if (await isDeleted(kind)) {
            resumeReceipt(kind, "create");
            return;
          }
          if (!entry.id) {
            const [count] = await h.handle
              .sql`SELECT count(*)::integer count FROM private.fortune_records WHERE owner_id=${state.owners[kind]}`;
            if (count.count >= 100) blocked("FORTUNE_EXISTING_OWNER_RECORD_LIMIT");
            const page = await menu(kind),
              input = inputFor(kind);
            await hydrated(page.getByRole("button", { name: "입력 저장", exact: true }));
            await fill(page, input);
            await applicationClick(
              kind,
              page.getByRole("button", { name: "입력 저장", exact: true }),
              "create",
            );
            await expect
              .poll(
                async () => (await list(kind)).items.filter((r) => r.label === entry.label).length,
              )
              .toBe(1);
            entry.id = (await list(kind)).items.find((r) => r.label === entry.label).id;
            proof.recordsCreatedThisRun++;
            save();
            await matchRequest(kind, "create", {
              _id: null,
              _kind: kind,
              _input: input,
              _expected_revision: 0,
            });
            await assertRecord(kind, input);
            await expect(page.getByTestId("fortune-record-detail")).toContainText("해석 없음");
            receipt(kind, "create", { viaApplication: true, recordId: entry.id });
          } else {
            // Recovery requires the original UI request, not just a matching database row.
            if (!entry.requests.create && entry.captures.create)
              await matchRequest(kind, "create", {
                _id: null,
                _kind: kind,
                _input: inputFor(kind),
                _expected_revision: 0,
              });
            ensure(entry.requests.create, "FORTUNE_EXISTING_RECORD_WITHOUT_OWNED_UI_REQUEST");
            if (!entry.receipts.create)
              receipt(kind, "create", { recoveredOwnedUiRequest: true, recordId: entry.id });
            resumeReceipt(kind, "create");
          }
        },
      );
      await step(
        "fortune_" + kind + "_edit_cas_duplicate_and_persist_after_new_auth",
        role,
        async () => {
          if (await isDeleted(kind)) {
            resumeReceipt(kind, "edit_persistence");
            return;
          }
          ensure(entry.id, "FORTUNE_CREATE_PREREQUISITE");
          let page = await detail(kind),
            before = await get(kind);
          await page.getByRole("button", { name: "입력 수정", exact: true }).click();
          const input = inputFor(kind, true);
          await fill(page, input);
          await applicationClick(
            kind,
            page.getByRole("button", { name: "입력 저장", exact: true }),
            "edit",
          );
          await expect.poll(async () => (await get(kind)).revision).toBe(before.revision + 1);
          await matchRequest(kind, "edit", {
            _id: entry.id,
            _kind: kind,
            _input: input,
            _expected_revision: before.revision,
          });
          const saved = await assertRecord(kind, input);
          reject(
            await rpc(role, "fortune_record_save", {
              ...entry.requests.edit,
              _request_id: randomUUID(),
            }),
            "FORTUNE_STALE_UPDATE_DENIED",
            "FORTUNE_CONFLICT",
          );
          const duplicate = ok(
            await rpc(role, "fortune_record_save", entry.requests.edit),
            "FORTUNE_SAME_REQUEST_REPLAY",
          );
          ensure(
            duplicate.duplicate === true && duplicate.record.revision === saved.revision,
            "FORTUNE_DUPLICATE_MUST_NOT_UPDATE",
          );
          await page.reload();
          await expect(page.getByTestId("fortune-record-detail")).toContainText(input.label);
          for (const person of input.people)
            await expect(page.getByTestId("fortune-record-detail")).toContainText(person.birthDate);
          await h.sessions.get(role).context.close();
          await h.login(role);
          page = await detail(kind);
          await expect(page.getByTestId("fortune-record-detail")).toContainText(input.label);
          const reread = await assertRecord(kind, input);
          ensure(reread.revision === saved.revision, "FORTUNE_READ_CHANGED_REVISION");
          receipt(kind, "edit_persistence", {
            viaApplication: true,
            revision: saved.revision,
            reload: true,
            newAuthSession: true,
          });
        },
      );
      await step(
        "fortune_" + kind + "_foreign_customer_counselor_admin_read_write_delete_denied",
        role,
        async () => {
          if (await isDeleted(kind)) {
            resumeReceipt(kind, "permissions");
            return;
          }
          const current = await get(kind);
          ensure(entry.captures.edit, "FORTUNE_ACTUAL_EDIT_CAPTURE_REQUIRED");
          for (const outsider of h.roles.filter((candidate) => candidate !== role)) {
            const visible = await list(kind, outsider);
            ensure(
              visible.actorId === h.actorId(outsider) &&
                !visible.items.some((r) => r.id === entry.id),
              "FORTUNE_FOREIGN_LIST_LEAK",
            );
            reject(
              await rpc(outsider, "fortune_record_get", { _id: entry.id }),
              "FORTUNE_FOREIGN_READ_DENIED",
              "FORTUNE_NOT_FOUND",
            );
            reject(
              await rpc(outsider, "fortune_record_save", {
                ...entry.requests.edit,
                _expected_revision: current.revision,
                _request_id: randomUUID(),
              }),
              "FORTUNE_FOREIGN_UPDATE_DENIED",
              "FORTUNE_NOT_FOUND",
            );
            reject(
              await rpc(outsider, "fortune_record_delete", {
                _id: entry.id,
                _expected_revision: current.revision,
                _request_id: randomUUID(),
              }),
              "FORTUNE_FOREIGN_DELETE_DENIED",
              "FORTUNE_NOT_FOUND",
            );
            ensure(
              (await appReplay(outsider, entry.captures.edit)).includes("이 기록을 열 수 없어요."),
              "FORTUNE_FOREIGN_APPLICATION_WRITE_DENIAL_REQUIRED",
            );
            await unavailableView(kind, outsider, current.input, "foreign");
          }
          reject(
            await rpc(role, "fortune_record_save", {
              ...entry.requests.edit,
              _owner_id: state.owners[kind === "daily" ? "compatibility" : "daily"],
              _request_id: randomUUID(),
            }),
            "FORTUNE_OWNER_FIELD_TAMPER_DENIED",
            "PGRST202",
          );
          ensure(
            digest(await get(kind)) === digest(current),
            "FORTUNE_DENIED_ATTEMPT_CHANGED_RECORD",
          );
          receipt(kind, "permissions", {
            outsiderRoles: h.roles.filter((candidate) => candidate !== role),
            actualApplicationDenied: true,
          });
        },
      );
      await step("fortune_" + kind + "_mobile_desktop_large_font_capture", role, async () => {
        if (await isDeleted(kind)) {
          resumeReceipt(kind, "layout");
          return;
        }
        const page = await detail(kind);
        for (const width of [390, 1365]) {
          await page.setViewportSize({ width, height: 900 });
          await h.screenshot(role, "fortune-" + kind + "-" + width);
          ensure(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
            "FORTUNE_DETAIL_OVERFLOW",
          );
        }
        await page.getByRole("button", { name: "입력 수정", exact: true }).click();
        await page.setViewportSize({ width: 390, height: 900 });
        await page.evaluate(() => {
          document.documentElement.style.fontSize = "200%";
        });
        await h.screenshot(role, "fortune-" + kind + "-form-390-font200");
        ensure(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          "FORTUNE_LARGE_TEXT_FORM_OVERFLOW",
        );
        await page.evaluate(() => {
          document.documentElement.style.fontSize = "";
        });
        await page.getByRole("button", { name: "취소", exact: true }).click();
        receipt(kind, "layout", { widths: [390, 1365], font200: true, visuallyReviewed: false });
      });
      await step(
        "fortune_" + kind + "_owner_ui_delete_birth_data_and_save_hash_erasure",
        role,
        async () => {
          if (await isDeleted(kind)) {
            await erased(kind);
            if (!entry.receipts.delete && entry.captures.delete)
              receipt(kind, "delete", { recoveredOwnedUiRequest: true });
            resumeReceipt(kind, "delete");
            return;
          }
          const page = await detail(kind),
            before = await get(kind);
          // Finish the non-destructive scenarios before irreversible deletion of this fixture.
          for (const required of ["create", "edit_persistence", "permissions", "layout"])
            ensure(
              entry.receipts[required] &&
                (required === "create" || entry.receipts[required].runId === h.runId),
              "FORTUNE_PREDELETE_" + required.toUpperCase() + "_REQUIRED",
            );
          const confirmation = page.waitForEvent("dialog").then(async (dialog) => {
            ensure(
              dialog.type() === "confirm" &&
                dialog.message().includes("생년월일과 출생시각을 삭제"),
              "FORTUNE_DELETE_CONFIRMATION_REQUIRED",
            );
            await dialog.accept();
          });
          const [capture] = await Promise.all([
            applicationClick(
              kind,
              page.getByRole("button", { name: "기록 삭제", exact: true }),
              "delete",
            ),
            confirmation,
          ]);
          await expect(page.getByTestId("fortune-record-detail")).toHaveCount(0);
          const tombstones = await erased(kind);
          const deleteRequests = await h.handle
            .sql`SELECT request_id FROM private.fortune_record_requests
          WHERE owner_id=${state.owners[kind]} AND record_id=${entry.id} AND action='delete'`;
          const matching = deleteRequests.filter((row) => capture.body.includes(row.request_id));
          ensure(matching.length === 1, "FORTUNE_DELETE_APPLICATION_DB_REQUEST_MISMATCH");
          entry.requests.delete = {
            _id: entry.id,
            _expected_revision: before.revision,
            _request_id: matching[0].request_id,
          };
          receipt(kind, "delete", {
            viaApplication: true,
            birthRowsRemaining: 0,
            saveRequestHashesRemaining: 0,
            saveTombstones: tombstones.filter((r) => r.action === "save").length,
            deleteHashContainsOnlyRecordIdAndRevision: true,
          });
        },
      );
      await step(
        "fortune_" + kind + "_deleted_create_and_edit_replay_cannot_recreate",
        role,
        async () => {
          await erased(kind);
          const originalRequestsDigest = digest({
            captures: entry.captures,
            requests: entry.requests,
          });
          // Deleted fixtures skip creation/editing. Load the current real route so
          // the dev server registers its functions before replaying old captures.
          // This does not submit the form, replace a request, or recreate a record.
          const page = await menu(kind);
          const saveButton = page.getByRole("button", { name: "입력 저장", exact: true });
          await expect(saveButton).toBeVisible();
          await hydrated(saveButton);
          const currentList = await list(kind);
          ensure(
            currentList.actorId === state.owners[kind] &&
              !currentList.items.some((record) => record.id === entry.id),
            "FORTUNE_REPLAY_CURRENT_OWNER_AND_DELETED_LIST_REQUIRED",
          );
          ensure(
            digest({ captures: entry.captures, requests: entry.requests }) ===
              originalRequestsDigest,
            "FORTUNE_ORIGINAL_REPLAY_PAYLOAD_CHANGED_DURING_ROUTE_READINESS",
          );
          proof.deletedReplayRouteReadiness ??= [];
          proof.deletedReplayRouteReadiness.push({
            kind,
            role,
            route: routeFor(kind),
            authenticatedFormHydrated: true,
            originalRequestsDigest,
            originalBodyPathAndRequestIdsPreserved: true,
            formSubmissions: 0,
            timeoutMsUnchanged: 20000,
          });
          for (const operation of ["create", "edit"]) {
            ensure(
              entry.requests[operation] && entry.captures[operation],
              "FORTUNE_ORIGINAL_" + operation.toUpperCase() + "_REQUEST_REQUIRED",
            );
            reject(
              await rpc(role, "fortune_record_save", entry.requests[operation]),
              "FORTUNE_DELETED_RPC_REPLAY_DENIED",
              "FORTUNE_DELETED",
            );
            ensure(
              (await appReplay(role, entry.captures[operation])).includes("삭제한 기록이에요."),
              "FORTUNE_DELETED_APPLICATION_REPLAY_DENIAL_REQUIRED",
            );
          }
          reject(
            await rpc(role, "fortune_record_save", {
              ...entry.requests.edit,
              _request_id: randomUUID(),
            }),
            "FORTUNE_STALE_ID_SAVE_DENIED",
            "FORTUNE_NOT_FOUND",
          );
          if (entry.requests.delete) {
            const duplicate = ok(
              await rpc(role, "fortune_record_delete", entry.requests.delete),
              "FORTUNE_DELETE_REPLAY",
            );
            ensure(
              duplicate.deleted && duplicate.duplicate,
              "FORTUNE_DELETE_IDEMPOTENT_RECEIPT_REQUIRED",
            );
          }
          await erased(kind);
          ensure(
            digest({ captures: entry.captures, requests: entry.requests }) ===
              originalRequestsDigest,
            "FORTUNE_ORIGINAL_REPLAY_PAYLOAD_CHANGED_AFTER_REPLAY",
          );
          reject(
            await rpc(role, "fortune_record_get", { _id: entry.id }),
            "FORTUNE_DELETED_READ_DENIED",
            "FORTUNE_NOT_FOUND",
          );
          await unavailableView(kind, role, inputFor(kind, true), "deleted");
          await unavailableView(kind, role, inputFor(kind, true), "deleted_reload", true);
          proof.deletedRequestChecks.push({
            kind,
            createReplayDenied: true,
            editReplayDenied: true,
            applicationReplayDenied: true,
            recreatedRecords: 0,
            birthDerivedSaveHashes: 0,
            checkedThisRun: true,
          });
          receipt(kind, "deleted_replay", { newRecords: 0 });
        },
      );
    }
  } finally {
    await step("fortune_preserve_unrelated_data_and_owned_record_budget", "admin", async () => {
      for (const [table, expected] of Object.entries(original)) {
        const after = (
          await h.handle.sql.unsafe(
            `SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text),'[]'::jsonb) data FROM ${table} x`,
          )
        )[0].data;
        ensure(digest(after) === expected, "FORTUNE_OLD_DATA_CHANGED_" + table);
      }
      ensure(
        digest(await readOtherRecords()) === otherRecordsBefore,
        "FORTUNE_UNOWNED_RECORD_CHANGED",
      );
      ensure(
        digest(await readOtherRequests()) === otherRequestsBefore,
        "FORTUNE_UNOWNED_REQUEST_CHANGED",
      );
      ensure(
        ownedIds().length <= 2 && proof.recordsCreatedThisRun <= 2,
        "FORTUNE_OWNED_RECORD_BUDGET_EXCEEDED",
      );
      proof.oldDataPreserved = true;
      proof.recordIds = Object.fromEntries(kinds.map((kind) => [kind, state.records[kind].id]));
      proof.freshVsResumedEvidenceSeparated = true;
      save();
    });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    const flag = process.argv.indexOf("--config");
    h = await createHarness({
      configPath: flag >= 0 ? process.argv[flag + 1] : process.argv[2],
      label: "fortune",
      minimumSql: 133,
    });
    await h.ready();
    await runFortune(h);
  } catch (error) {
    if (h)
      await h.step("fortune_unexpected", "admin", async () => {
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
