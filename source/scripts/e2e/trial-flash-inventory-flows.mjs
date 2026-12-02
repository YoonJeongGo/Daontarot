import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fromJSON } from "seroval";
import { createHarness, dependencies, readPrivateJson } from "./isolated-harness.mjs";

const localTime = (iso) =>
  new Date(new Date(iso).getTime() + 9 * 3600000).toISOString().slice(0, 16);
/** Sequential root execution only. Existing approved participants/profile; new owned trial
 * sales/claims only. SQL reads evidence except a disclosed, bounded native advisory
 * lock used to coordinate the end-boundary check. UI/RPC writes use actual caller roles. */
export async function runTrialFlashInventory(h) {
  const { ensure, expect, ok, rpc, step, visit } = h;
  const fixture = readPrivateJson(h.config.subscriptionFixtureFile),
    owner = "assigned_counselor",
    customer = "customer_a",
    other = "customer_b";
  ensure(
    fixture.projectId === h.target.projectId &&
      fixture.syntheticOnly &&
      fixture.ownedNewFixture &&
      fixture.ownerRole === owner,
    "OWNED_PROFILE_REQUIRED",
  );
  const cid = fixture.counselorId,
    statePath = path.join(h.config.outputDirectory, "trial-flash-owned-flow.local-secret.json");
  let state = fs.existsSync(statePath) ? readPrivateJson(statePath) : null;
  if (state)
    ensure(
      state.projectId === h.target.projectId &&
        state.counselorId === cid &&
        state.syntheticOnly === true,
      "TRIAL_STATE_MISMATCH",
    );
  const proof = (h.proof.trialFlash = {
    originalRequirementIds: ["CM-0013-07", "CM-0036-03", "CM-0074-01", "CM-0075-01", "CM-0075-03"],
    actualSales: false,
    actualPayments: 0,
    bookingWrites: 0,
    directDatabaseWrites: 0,
    clockChanged: false,
    newAccounts: 0,
    newProfiles: 0,
    activities: [],
    notRun: [],
  });
  // Stop dependent writes after the first failed phase. Completed phases retain their
  // original receipt; a resume never presents skipped UI actions as fresh execution.
  let chainOpen = true;
  const saveState = () =>
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  const phase = async (name, role, action) => {
    if (!chainOpen) {
      proof.notRun.push({
        scenario: name,
        status: "NOT_RUN",
        reason: "Prior phase failed; dependent writes were not attempted.",
      });
      return;
    }
    if (state?.completedPhases?.includes(name)) {
      proof.notRun.push({
        scenario: name,
        status: "NOT_RUN",
        reason: "Retained completed phase from the same owned state; no fresh execution claimed.",
      });
      return;
    }
    let passed = false;
    await step(name, role, async () => {
      await action();
      state.completedPhases ??= [];
      state.completedPhases.push(name);
      state.proof = {
        reopenReplay: proof.reopenReplay,
        expiry: proof.expiry,
        nextRound: proof.nextRound,
        boundary: proof.boundary,
        originalRequestRecovery: proof.originalRequestRecovery,
        cancellation: proof.cancellation,
      };
      saveState();
      passed = true;
    });
    chainOpen = passed;
  };
  const deny = (r, code) =>
    ensure(
      !r.ok &&
        ![401, 429].includes(r.status) &&
        (r.data?.message === code || r.data?.code === code),
      "EXACT_DOMAIN_DENIAL_REQUIRED_" + code,
    );
  const manager = async () =>
    ok(await rpc(owner, "trial_flash_management"), "MANAGER_READ_REQUIRED");
  const sale = async (id) => (await manager()).items.find((s) => s.id === id);
  const card = (page, id) =>
    page.locator(`[data-testid="managed-trial-sale"][data-sale-id="${id}"]`);
  const sub = async (role) =>
    ok(
      await rpc(role, "counselor_subscription_list", { _counselor_id: cid }),
      "SUBSCRIPTION_READ_REQUIRED",
    ).items.find((s) => s.kind === "flash_trial") ?? { active: false, revision: 0 };
  const claimRow = async (id) =>
    (
      await h.handle
        .sql`SELECT id,status,quantity,snapshot,revision,expires_at::text AS expires_at_exact,ended_at::text AS ended_at_exact FROM private.trial_flash_claims WHERE id=${id}::uuid`
    )[0];
  const events = async (id) =>
    await h.handle
      .sql`SELECT id,sale_id,round_no,sequence,reason,created_at::text AS created_at_exact,processed_at::text AS processed_at_exact,suppressed FROM private.trial_flash_reopen_events WHERE sale_id=${id}::uuid ORDER BY created_at,id`;
  const deliveryCounts = async (eventId) =>
    (
      await h.handle.sql`SELECT
    (SELECT count(*)::int FROM private.trial_flash_deliveries WHERE event_id=${eventId}::uuid) AS deliveries,
    (SELECT count(*)::int FROM public.notifications WHERE event_key=${"flash-inventory:" + eventId} AND user_id=${h.actorId(customer)}::uuid) AS a,
    (SELECT count(*)::int FROM public.notifications WHERE event_key=${"flash-inventory:" + eventId} AND user_id=${h.actorId(other)}::uuid) AS b`
    )[0];
  async function responsiveContent({ page, role, kind, content, ready, controls }) {
    proof.responsive ??= {
      validationVersion: 2,
      loadingOnlyCapturesAreEvidence: false,
      captures: [],
    };
    try {
      for (const [width, fontPercent] of [
        [360, 100],
        [390, 100],
        [768, 100],
        [1365, 100],
        [390, 200],
      ]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate((percent) => {
          document.documentElement.style.fontSize = percent === 100 ? "" : percent + "%";
        }, fontPercent);
        await ready();
        await expect(page.getByText("계정 확인 중", { exact: true })).toHaveCount(0);
        await expect(content).toHaveCount(1);
        await content.scrollIntoViewIfNeeded();
        await expect(content).toBeVisible();
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
          .toBeLessThanOrEqual(1);
        const cardBounds = await content.evaluate((element) => {
          const r = element.getBoundingClientRect();
          return {
            left: r.left,
            right: r.right,
            width: r.width,
            viewportWidth: innerWidth,
            scrollWidth: element.scrollWidth,
            clientWidth: element.clientWidth,
          };
        });
        ensure(
          cardBounds.width > 0 &&
            cardBounds.left >= -1 &&
            cardBounds.right <= width + 1 &&
            cardBounds.scrollWidth <= cardBounds.clientWidth + 1,
          "OWNED_TRIAL_CONTENT_HORIZONTAL_BOUNDS_REQUIRED",
        );
        const hitTargets = [];
        for (const control of controls()) {
          await expect(control.locator).toHaveCount(1);
          await control.locator.scrollIntoViewIfNeeded();
          await expect(control.locator).toBeVisible();
          if (control.enabled) await expect(control.locator).toBeEnabled();
          await control.locator.focus();
          await expect(control.locator).toBeFocused();
          const hit = await control.locator.evaluate((element) => {
            const r = element.getBoundingClientRect(),
              at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return {
              left: r.left,
              top: r.top,
              right: r.right,
              bottom: r.bottom,
              width: r.width,
              height: r.height,
              withinViewport:
                r.width > 0 &&
                r.height > 0 &&
                r.left >= -1 &&
                r.top >= -1 &&
                r.right <= innerWidth + 1 &&
                r.bottom <= innerHeight + 1,
              hittable: !!at && (at === element || element.contains(at)),
            };
          });
          ensure(
            hit.withinViewport && hit.hittable,
            "TRIAL_CONTROL_MUST_BE_FOCUSABLE_AND_HITTABLE",
          );
          hitTargets.push({ name: control.name, ...hit });
        }
        await page.evaluate(() => window.scrollTo(0, 0));
        await ready();
        const contentBefore = await content.innerText();
        const file = await h.screenshot(role, `trial-${kind}-content-${width}-font${fontPercent}`);
        // Do not poll a missing card back into existence after taking a loading-only
        // capture. A reload at capture time invalidates this check immediately.
        ensure(
          (await content.count()) === 1 &&
            (await page.getByText("계정 확인 중", { exact: true }).count()) === 0,
          "CAPTURE_MUST_CONTAIN_CURRENT_OWNED_CONTENT",
        );
        ensure(
          (await content.innerText()) === contentBefore,
          "CAPTURE_CONTENT_CHANGED_DURING_CAPTURE",
        );
        proof.responsive.captures.push({
          kind,
          width,
          fontPercent,
          actualOwnedContent: true,
          contentText: contentBefore,
          cardBounds,
          hitTargets,
          file: path.basename(file),
          visuallyReviewed: false,
        });
      }
    } finally {
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "";
      });
    }
  }
  async function terminalClaimResponsive() {
    const owned = state.claims.find((c) => c.role === customer);
    ensure(owned?.id, "OWNED_TERMINAL_CLAIM_REQUIRED_FOR_LAYOUT");
    const expected = await claimRow(owned.id);
    ensure(
      expected && ["cancelled", "expired"].includes(expected.status),
      "TERMINAL_CLAIM_CONTENT_REQUIRED",
    );
    const page = await visit(customer, "/trial-deals/mine");
    const row = page.locator(`[data-testid="trial-claim-card"][data-claim-id="${owned.id}"]`);
    const status = expected.status === "cancelled" ? "취소" : "만료";
    const ready = async () => {
      await expect(row).toHaveCount(1);
      await expect(
        row.getByRole("heading", { name: expected.snapshot.title, exact: true }),
      ).toBeVisible();
      await expect(row).toContainText(
        `신청 당시 ${Number(expected.snapshot.trialPrice).toLocaleString("ko-KR")}원`,
      );
      await expect(row).toContainText(status);
      await expect(row).toContainText("현재 공개되지 않은 특가예요.");
      await expect(row.getByRole("button", { name: "신청 취소", exact: true })).toHaveCount(0);
    };
    await responsiveContent({
      page,
      role: customer,
      kind: "terminal-history",
      content: row,
      ready,
      controls: () =>
        ["시험 특가", "내 신청", "알림 구독", "마이페이지"].map((name) => ({
          name,
          locator: page
            .getByRole("navigation", { name: "시험 특가 메뉴" })
            .getByRole("link", { name, exact: true }),
        })),
    });
    proof.activities.push({
      kind: "read_existing_terminal_claim_responsive_content",
      claimId: owned.id,
      mutations: 0,
    });
  }
  async function toggle(role, active) {
    if ((await sub(role)).active === active) return;
    const page = await visit(role, "/counselors/" + cid),
      row = page.getByTestId(`subscription-${cid}-flash_trial`);
    await row
      .getByRole("button", { name: active ? "알림 신청" : "알림 해제", exact: true })
      .click();
    await expect(row.getByTestId("subscription-state")).toHaveText(
      active ? "신청 중" : "신청 안 함",
    );
    ensure((await sub(role)).active === active, "CONSENT_UI_DB_MISMATCH");
  }
  async function publication(id, published) {
    const current = await sale(id);
    ensure(current, "OWNED_SALE_REQUIRED");
    if (current.published === published) return;
    const page = await visit(owner, "/counselor-trial-deals"),
      row = card(page, id);
    if (published) await row.getByRole("checkbox").check();
    await row.getByRole("button", { name: published ? "게시" : "게시 중지", exact: true }).click();
    await expect.poll(async () => (await sale(id))?.published).toBe(published);
  }
  async function createOrEdit(which, edit = false, next = false) {
    const record = state[which],
      current = record.id ? await sale(record.id) : null;
    if (current && !edit) return current;
    if (!record.id) {
      const matches = (await manager()).items.filter(
        (s) => s.counselorId === cid && s.title === record.title,
      );
      ensure(matches.length <= 1, "DUPLICATE_OWNED_SALE");
      if (matches[0]) {
        record.id = matches[0].id;
        saveState();
        return matches[0];
      }
      // Preflight can fail before any creation was attempted. In that case only,
      // preserve the unused plan and prepare a future first window. Never change
      // an existing sale, an attempted creation, or the dedicated boundary window.
      const [clock] = await h.handle.sql`SELECT clock_timestamp() server_time`;
      if (new Date(record.startsAt).getTime() <= new Date(clock.server_time).getTime()) {
        ensure(
          which === "first" && !record.creationAttempted,
          "ORIGINAL_PLANNED_WINDOW_ELAPSED_REVIEW_REQUIRED",
        );
        const duration = new Date(record.endsAt).getTime() - new Date(record.startsAt).getTime();
        record.unusedPlans ??= [];
        record.unusedPlans.push({
          startsAt: record.startsAt,
          endsAt: record.endsAt,
          reason:
            "Preflight failed before any creation attempt; manager query confirmed no owned sale.",
        });
        const start = Math.ceil(new Date(clock.server_time).getTime() / 60000) * 60000 + 60000;
        record.startsAt = new Date(start).toISOString();
        record.endsAt = new Date(start + duration).toISOString();
        saveState();
      }
    }
    const page = await visit(owner, "/counselor-trial-deals");
    if (next)
      await card(page, state.first.id)
        .getByRole("button", { name: "다음 회차", exact: true })
        .click();
    if (edit)
      await card(page, record.id).getByRole("button", { name: "수정", exact: true }).click();
    const form = page.getByTestId("trial-sale-editor");
    if (!next && !edit)
      await form.getByRole("combobox", { name: "선생님", exact: true }).selectOption(cid);
    await form.getByLabel("제목", { exact: true }).fill(record.title);
    if (!edit) {
      await form.getByLabel("시작", { exact: true }).fill(localTime(record.startsAt));
      await form.getByLabel("종료", { exact: true }).fill(localTime(record.endsAt));
    }
    await form.getByLabel("시험 가격", { exact: true }).fill(edit ? "1500" : String(record.price));
    await form.getByLabel("총수량", { exact: true }).fill(String(record.stock));
    await form.getByLabel("1인 최대 수량", { exact: true }).fill("1");
    await form.getByLabel("확보 시간(분)", { exact: true }).fill("1");
    if (!edit) {
      record.creationAttempted = true;
      saveState();
    }
    await form.getByRole("button", { name: edit ? "수정 저장" : "초안 저장", exact: true }).click();
    await expect
      .poll(
        async () =>
          (await manager()).items.filter(
            (s) =>
              s.counselorId === cid &&
              s.title === record.title &&
              s.trialPrice === (edit ? 1500 : record.price),
          ).length,
      )
      .toBe(1);
    const found = (await manager()).items.find(
      (s) => s.counselorId === cid && s.title === record.title,
    );
    record.id = found.id;
    saveState();
    return found;
  }
  const waitAvailable = async (id) =>
    await expect
      .poll(
        async () =>
          ok(await rpc(customer, "trial_flash_get", { _id: id }), "PUBLISHED_SALE_READ_REQUIRED")
            .sale.phase,
        { timeout: 150000, intervals: [1000, 3000, 5000] },
      )
      .toBe("available");
  async function waitEvent(id, count) {
    await expect
      .poll(async () => (await events(id)).filter((e) => e.processed_at_exact).length, {
        timeout: 150000,
        intervals: [1000, 3000, 5000],
      })
      .toBe(count);
    return (await events(id))[count - 1];
  }
  async function correlatedRun(eventId) {
    let found;
    await expect
      .poll(
        async () => {
          found = await h.handle
            .sql`SELECT r.id,r.started_at::text AS started_at_exact,r.finished_at::text AS finished_at_exact,r.processed,r.delivered,
        d.jobid::text AS job_id,d.runid::text AS job_run_id,d.start_time::text AS cron_started_at_exact,d.end_time::text AS cron_finished_at_exact
        FROM private.trial_flash_reopen_events e JOIN private.trial_flash_runs r ON r.started_at=e.processed_at
        JOIN cron.job j ON j.jobname='daon-trial-flash-inventory-v1' JOIN cron.job_run_details d ON d.jobid=j.jobid
        AND d.status='succeeded' AND d.start_time<=r.started_at AND d.end_time>=r.finished_at
        WHERE e.id=${eventId}::uuid AND r.finished_at IS NOT NULL`;
          return found.length;
        },
        { timeout: 15000, intervals: [100, 250, 1000] },
      )
      .toBe(1);
    return found[0];
  }

  let ready = false;
  await step("trial_inventory_existing_identity_gate_and_scheduler_preflight", owner, async () => {
    await h.fresh(owner, "trial_inventory_current_manager");
    const [profile] = await h.handle
      .sql`SELECT user_id,is_active,price_30min FROM public.tarotists WHERE id=${cid}::uuid`;
    ensure(
      profile?.user_id === h.actorId(owner) && profile.is_active && profile.price_30min >= 1600,
      "OWNED_SUPPORTED_PRODUCT_REQUIRED",
    );
    const [gate] = await h.handle
      .sql`SELECT allow_test FROM private.trial_flash_settings WHERE singleton`;
    ensure(gate?.allow_test, "ISOLATED_TRIAL_GATE_REQUIRED");
    const participants = await h.handle
      .sql`SELECT user_id FROM private.trial_flash_participants ORDER BY user_id`;
    const expectedParticipants = [
      customer,
      other,
      owner,
      "admin",
      "ops_viewer",
      "unrelated_counselor",
    ]
      .map((role) => h.actorId(role))
      .sort();
    ensure(
      JSON.stringify(participants.map((p) => p.user_id).sort()) ===
        JSON.stringify(expectedParticipants),
      "DEDICATED_SIX_SYNTHETIC_PARTICIPANTS_REQUIRED",
    );
    const jobs = await h.handle
      .sql`SELECT jobid::text AS job_id,command,schedule,active FROM cron.job WHERE jobname='daon-trial-flash-inventory-v1'`;
    ensure(
      jobs.length === 1 &&
        jobs[0].active &&
        jobs[0].schedule === "* * * * *" &&
        jobs[0].command === "SELECT private.process_trial_flash_sales();",
      "TRIAL_CRON_REQUIRED",
    );
    if (!state) {
      const [clock] = await h.handle.sql`SELECT now() server_time`;
      const start = Math.ceil(new Date(clock.server_time).getTime() / 60000) * 60000 + 60000;
      state = {
        schemaVersion: 1,
        projectId: h.target.projectId,
        counselorId: cid,
        syntheticOnly: true,
        first: {
          id: null,
          title: "합성 재고 상담 " + h.runId.slice(0, 19),
          startsAt: new Date(start).toISOString(),
          endsAt: new Date(start + 20 * 60000).toISOString(),
          price: 1200,
          stock: 1,
        },
        second: null,
        consentA: (await sub(customer)).active,
        consentB: (await sub(other)).active,
        claims: [],
        completed: false,
      };
      saveState();
    }
    proof.scheduler = jobs[0];
    proof.supportedProduct = {
      method: "booking",
      durationMin: 30,
      referencePrice: profile.price_30min,
    };
    const listResponse = await rpc(customer, "trial_flash_list", { _page: 1, _mine: false });
    if (!listResponse.ok)
      proof.preflightListFailure = {
        httpStatus: listResponse.status,
        errorCode:
          typeof listResponse.data?.code === "string" &&
          /^[A-Z0-9_]{1,32}$/.test(listResponse.data.code)
            ? listResponse.data.code
            : "UNCLASSIFIED_RESPONSE",
        payloadOmitted: true,
      };
    const currentList = ok(listResponse, "TRIAL_LIST_REQUIRED");
    if (currentList.total === 0) {
      const emptyPage = await visit(customer, "/trial-deals");
      await expect(emptyPage.getByText("게시된 특가가 없어요.", { exact: true })).toBeVisible();
      proof.emptyListObserved = true;
    } else {
      proof.notRun.push({
        scenario: "empty_trial_list",
        status: "NOT_RUN",
        reason:
          "Existing published trial sales preserved; no deletion or hiding to manufacture empty state.",
      });
    }
    if (state.proof) Object.assign(proof, state.proof);
    ready = true;
  });
  if (!ready) return proof;
  if (state.completed) {
    await step(
      "trial_completed_owned_stock_history_recheck_no_fresh_work_claim",
      customer,
      async () => {
        for (const record of [state.first, state.second, state.boundarySale].filter(Boolean)) {
          ensure(record.id && !(await sale(record.id)).published, "OWNED_SALE_CLEANUP_REQUIRED");
          deny(await rpc(customer, "trial_flash_get", { _id: record.id }), "FLASH_UNAVAILABLE");
        }
        for (const c of state.claims)
          ensure(
            ["cancelled", "expired"].includes((await claimRow(c.id)).status),
            "OWNED_CLAIM_MUST_BE_TERMINAL",
          );
        proof.notRun.push({
          scenario: "fresh_inventory_sales_claims_natural_reopen",
          status: "NOT_RUN",
          reason: "Owned completed records re-read; no new sale/claim/cron execution claimed.",
        });
      },
    );
    await step(
      "trial_completed_current_owned_terminal_content_responsive_and_control_hits",
      customer,
      terminalClaimResponsive,
    );
    return proof;
  }
  await phase(
    "trial_manager_actual_UI_draft_publication_and_nonmanager_denials",
    owner,
    async () => {
      const adminPage = await visit("admin", "/admin");
      await adminPage.getByRole("link", { name: "시험 특가 관리", exact: true }).click();
      await expect(adminPage.getByTestId("trial-sale-editor")).toBeVisible();
      await createOrEdit("first");
      if (!(await sale(state.first.id)).published)
        deny(await rpc(customer, "trial_flash_get", { _id: state.first.id }), "FLASH_UNAVAILABLE");
      for (const role of [customer, other, "ops_viewer", "unrelated_counselor"])
        deny(
          await rpc(role, "trial_flash_publish", {
            _id: state.first.id,
            _publish: true,
            _expected_revision: (await sale(state.first.id)).revision,
            _request_id: randomUUID(),
          }),
          "FLASH_FORBIDDEN",
        );
      await toggle(customer, true);
      await toggle(other, true);
      await toggle(other, false);
      await publication(state.first.id, true);
      await waitAvailable(state.first.id);
      ensure(
        (await events(state.first.id)).length === 0,
        "INITIAL_CLOCK_OPENING_IS_NOT_STOCK_REOPENING",
      );
    },
  );
  await phase(
    "trial_customer_UI_hold_snapshot_server_price_and_exact_request_retry",
    customer,
    async () => {
      // Recover a previously committed UI request before even considering a new
      // click. This is authoritative DB recovery, not an invented payload capture.
      const recovered = await h.handle
        .sql`SELECT r.request_id,r.target_id,c.status,c.quantity,c.snapshot->>'trialPrice' AS snapshot_price,
        r.created_at::text AS created_at_exact FROM private.trial_flash_requests r JOIN private.trial_flash_claims c ON c.id=r.target_id
        WHERE r.actor_id=${h.actorId(customer)}::uuid AND r.payload=jsonb_build_array('claim',${state.first.id}::uuid,1)
        AND c.owner_id=r.actor_id AND c.sale_id=${state.first.id}::uuid ORDER BY r.created_at,r.request_id`;
      ensure(recovered.length <= 1, "AMBIGUOUS_ORIGINAL_CLAIM_RECOVERY");
      if (recovered.length === 1) {
        ensure(
          !state.firstClaimRequest || state.firstClaimRequest === recovered[0].request_id,
          "ORIGINAL_REQUEST_ID_MISMATCH",
        );
        state.firstClaimRequest = recovered[0].request_id;
        state.firstClaimId = recovered[0].target_id;
        state.originalClaimRecovered = true;
        saveState();
        proof.originalRequestRecovery = {
          method: "READ_ONLY_AUTHORITATIVE_DATABASE",
          requestId: recovered[0].request_id,
          claimId: recovered[0].target_id,
          originalCreatedAtExact: recovered[0].created_at_exact,
          actualUIRequestPayloadRecovered: false,
          reconstructedFakePayload: false,
          newClaimsCreated: 0,
        };
        proof.notRun.push({
          scenario: "fresh_first_UI_claim_payload_capture",
          status: "NOT_RUN",
          reason:
            "Earlier UI POST committed, but payload capture failed; reuse its authoritative stored request UUID without a new claim.",
        });
      } else {
        ensure(
          !state.firstClaimId && !state.firstClaimRequest,
          "PARTIAL_UI_CLAIM_REQUIRES_OWNED_REVIEW_NO_NEW_CLAIM",
        );
        const page = await visit(customer, "/mypage");
        await page.getByRole("link", { name: "시험 특가", exact: true }).click();
        const detailLink = () =>
          page
            .locator(`[data-testid="trial-sale-card"][data-sale-id="${state.first.id}"]`)
            .getByRole("link", { name: state.first.title, exact: true });
        await detailLink().click();
        await expect(page.getByTestId("trial-claim-form")).toBeVisible();
        await page.goBack({ waitUntil: "domcontentloaded" });
        await expect(detailLink()).toBeVisible();
        await detailLink().click();
        await expect(page.getByTestId("trial-sale-card")).toContainText("신청 가능");
        await page.getByLabel("수량", { exact: true }).focus();
        await page.keyboard.press("Tab");
        await expect(page.getByRole("button", { name: "시험 신청", exact: true })).toBeFocused();
        const pending = page.waitForRequest(
          (r) =>
            r.method() === "POST" &&
            r.url().startsWith(h.target.appOrigin + "/_server") &&
            r.postData()?.includes(state.first.id) &&
            r.postData()?.includes('"quantity"'),
        );
        const [request] = await Promise.all([pending, page.keyboard.press("Enter")]);
        const decoded = fromJSON(JSON.parse(request.postData()));
        ensure(
          decoded?.data?.saleId === state.first.id &&
            decoded.data.quantity === 1 &&
            typeof decoded.data.requestId === "string" &&
            /^[0-9a-f-]{36}$/i.test(decoded.data.requestId),
          "ACTUAL_UI_REQUEST_ID_REQUIRED",
        );
        state.firstClaimRequest = decoded.data.requestId;
        state.firstClaimCapture = {
          data: decoded.data,
          runId: h.runId,
          sourceFingerprint: h.proof.sourceFingerprint,
        };
        saveState();
        const response = await request.response();
        ensure(response?.ok(), "ACTUAL_UI_CLAIM_RESPONSE_REQUIRED");
        await response.finished();
        await expect(page.getByRole("status").filter({ hasText: "1개를 확보" })).toBeVisible();
      }
      const original = ok(
        await rpc(customer, "trial_flash_claim", {
          _sale_id: state.first.id,
          _quantity: 1,
          _request_id: state.firstClaimRequest,
        }),
        "SAME_UI_REQUEST_REPLAY_REQUIRED",
      ).claim;
      ensure(
        original.snapshot.trialPrice === 1200 && original.quantity === 1,
        "SERVER_PRICE_SNAPSHOT_REQUIRED",
      );
      state.firstClaimId = original.id;
      if (!state.claims.some((c) => c.id === original.id))
        state.claims.push({ id: original.id, role: customer });
      state.firstClaimExpired = original.status === "expired";
      ensure(
        original.status === "held" || state.firstClaimExpired,
        "ORIGINAL_CLAIM_STATE_REQUIRED",
      );
      saveState();
      ensure(
        (await sale(state.first.id)).remaining === (state.firstClaimExpired ? 1 : 0),
        "RETRY_MUST_NOT_CONSUME_STOCK_AGAIN",
      );
      deny(
        await rpc(other, "trial_flash_cancel", {
          _claim_id: original.id,
          _expected_revision: original.revision,
          _request_id: randomUUID(),
        }),
        "FLASH_FORBIDDEN",
      );
      deny(
        await rpc(customer, "trial_flash_claim", {
          _sale_id: state.first.id,
          _quantity: 1,
          _price: 1,
          _request_id: randomUUID(),
        }),
        "PGRST202",
      );
      proof.activities.push({
        kind: state.originalClaimRecovered
          ? "authoritative_DB_request_recovery_then_identical_UUID_RPC_retry"
          : "new_UI_claim_then_identical_UUID_RPC_retry",
        quantity: 1,
        snapshotPrice: 1200,
      });
    },
  );
  await phase(
    "trial_manager_price_revision_preserves_original_snapshot_and_terminal_owner_history",
    customer,
    async () => {
      await createOrEdit("first", true);
      ensure(
        (await claimRow(state.firstClaimId)).snapshot.trialPrice === 1200,
        "OLD_SNAPSHOT_REPRICED",
      );
      const page = await visit(customer, "/trial-deals/mine"),
        row = page.locator(
          `[data-testid="trial-claim-card"][data-claim-id="${state.firstClaimId}"]`,
        );
      await expect(row).toContainText("신청 당시 1,200원");
      if (!state.firstClaimExpired) {
        ensure(
          (await claimRow(state.firstClaimId)).status === "held",
          "ORIGINAL_HOLD_STILL_REQUIRED",
        );
        await row.getByRole("button", { name: "신청 취소", exact: true }).click();
        await expect
          .poll(async () => (await claimRow(state.firstClaimId)).status)
          .toBe("cancelled");
        proof.cancellation = {
          claimId: state.firstClaimId,
          method: "ACTUAL_OWNER_UI",
          role: customer,
        };
      } else {
        ensure(
          (await claimRow(state.firstClaimId)).status === "expired",
          "EXPIRED_ORIGINAL_MUST_NOT_BE_RESTORED",
        );
        proof.notRun.push({
          scenario: "cancel_already_expired_original_claim",
          status: "NOT_RUN",
          reason:
            "Natural expiry preserved. Planned remaining race winner will exercise normal UI cancellation.",
        });
      }
      ensure((await sale(state.first.id)).remaining === 1, "CANCEL_MUST_RESTORE_EXACT_STOCK");
      await h.login(customer, h.sessions.get(customer));
      await visit(customer, "/trial-deals/mine");
      await expect(
        h.sessions
          .get(customer)
          .page.locator(`[data-testid="trial-claim-card"][data-claim-id="${state.firstClaimId}"]`),
      ).toContainText(state.firstClaimExpired ? "만료" : "취소");
    },
  );
  await phase("trial_real_reopen_event_and_two_distinct_natural_cron_runs", customer, async () => {
    const e = await waitEvent(state.first.id, 1);
    ensure(e.reason === "stock_restored" && !e.suppressed, "REAL_INVENTORY_TRANSITION_REQUIRED");
    const first = await correlatedRun(e.id);
    if (state.firstClaimExpired) {
      const expired = await claimRow(state.firstClaimId);
      const [natural] = await h.handle
        .sql`SELECT c.status='expired' AND c.ended_at>=c.expires_at AND
        EXISTS(SELECT 1 FROM private.trial_flash_audit a JOIN private.trial_flash_runs r ON r.started_at=a.created_at
          WHERE a.claim_id=c.id AND a.action='expire' AND r.id=${first.id}::uuid) AS verified,
        (SELECT count(*)::int FROM private.trial_flash_audit WHERE claim_id=c.id AND action='expire') AS expires_once
        FROM private.trial_flash_claims c WHERE c.id=${state.firstClaimId}::uuid`;
      ensure(
        natural?.verified && natural.expires_once === 1,
        "EXACT_NATIVE_ORIGINAL_EXPIRY_RUN_REQUIRED",
      );
      proof.expiry = {
        claimId: state.firstClaimId,
        recoveredOriginal: true,
        expiresAtExact: expired.expires_at_exact,
        endedAtExact: expired.ended_at_exact,
        eventId: e.id,
        run: first,
        readOnlyEvidence: true,
      };
    }

    ensure(
      (await deliveryCounts(e.id)).a === 1 && (await deliveryCounts(e.id)).b === 0,
      "CURRENT_CONSENT_DELIVERY_REQUIRED",
    );
    let second;
    await expect
      .poll(
        async () => {
          ensure((await sale(state.first.id)).published, "PUBLISHED_SALE_REQUIRED_DURING_REPLAY");
          [second] = await h.handle
            .sql`SELECT r.id,r.started_at::text AS started_at_exact,r.finished_at::text AS finished_at_exact,d.jobid::text AS job_id,d.runid::text AS job_run_id
        FROM private.trial_flash_runs r JOIN cron.job j ON j.jobname='daon-trial-flash-inventory-v1'
        JOIN cron.job_run_details d ON d.jobid=j.jobid AND d.status='succeeded' AND d.start_time<=r.started_at AND d.end_time>=r.finished_at
        WHERE r.id<>${first.id}::uuid AND r.started_at>(SELECT started_at FROM private.trial_flash_runs WHERE id=${first.id}::uuid)
        AND r.finished_at IS NOT NULL ORDER BY r.started_at LIMIT 1`;
          return !!second;
        },
        { timeout: 90000, intervals: [1000, 3000, 5000] },
      )
      .toBe(true);
    ensure(
      second.id !== first.id &&
        second.job_run_id !== first.job_run_id &&
        second.job_id === first.job_id,
      "DISTINCT_NATIVE_RUNS_REQUIRED",
    );
    ensure(
      (await deliveryCounts(e.id)).deliveries === 1 && (await events(state.first.id)).length === 1,
      "DUPLICATE_REOPEN_DELIVERY",
    );
    const [timeline] = await h.handle
      .sql`SELECT count(*)::int stopped FROM private.trial_flash_audit WHERE sale_id=${state.first.id}::uuid AND action='stop'
      AND created_at >= (SELECT started_at FROM private.trial_flash_runs WHERE id=${first.id}::uuid)
      AND created_at <= (SELECT finished_at FROM private.trial_flash_runs WHERE id=${second.id}::uuid)`;
    ensure(timeline.stopped === 0, "PUBLISHED_REPLAY_TIMELINE_REQUIRED");
    state.firstEventId = e.id;
    proof.reopenReplay = {
      eventId: e.id,
      first,
      second,
      deliveries: 1,
      targetPublishedThroughout: true,
    };
    await toggle(customer, false);
    await toggle(customer, true);
    await toggle(other, true);
    ensure((await deliveryCounts(e.id)).b === 0, "RESUBSCRIBE_MUST_NOT_REPLAY_OLD_EVENT");
  });
  await phase(
    "trial_last_unit_parallel_callers_one_winner_and_terminal_stock_restores_once",
    customer,
    async () => {
      ensure(!state.raceAttempted, "PARTIAL_PARALLEL_CLAIM_REQUIRES_OWNED_REVIEW_NO_NEW_CLAIM");
      state.raceAttempted = true;
      state.raceRequestIds = [randomUUID(), randomUUID()];
      saveState();
      const attempts = await Promise.all(
        [customer, other].map(async (role, index) => ({
          role,
          result: await rpc(role, "trial_flash_claim", {
            _sale_id: state.first.id,
            _quantity: 1,
            _request_id: state.raceRequestIds[index],
          }),
        })),
      );
      state.raceResults = attempts;
      saveState();
      ensure(
        attempts.filter((x) => x.result.ok).length === 1,
        "ATOMIC_LAST_UNIT_REQUIRES_ONE_WINNER",
      );
      deny(attempts.find((x) => !x.result.ok).result, "FLASH_UNAVAILABLE");
      const win = attempts.find((x) => x.result.ok),
        c = win.result.data.claim;
      ensure(
        c.snapshot.trialPrice === 1500 && c.quantity === 1,
        "NEW_REVISION_SERVER_PRICE_REQUIRED",
      );
      if (!state.claims.some((existing) => existing.id === c.id))
        state.claims.push({ id: c.id, role: win.role });
      saveState();
      if (state.firstClaimExpired) {
        const page = await visit(win.role, "/trial-deals/mine");
        const row = page.locator(`[data-testid="trial-claim-card"][data-claim-id="${c.id}"]`);
        await expect(row).toContainText("신청 당시 1,500원");
        await row.getByRole("button", { name: "신청 취소", exact: true }).click();
        await expect.poll(async () => (await claimRow(c.id)).status).toBe("cancelled");
        await h.login(win.role, h.sessions.get(win.role));
        await visit(win.role, "/trial-deals/mine");
        await expect(
          h.sessions
            .get(win.role)
            .page.locator(`[data-testid="trial-claim-card"][data-claim-id="${c.id}"]`),
        ).toContainText("취소");
        proof.cancellation = {
          claimId: c.id,
          role: win.role,
          method: "ACTUAL_OWNER_UI",
          afterParallelRace: true,
        };
      } else {
        // Read-only SQL polling leaves expiry to the natural scheduled processor.
        await expect
          .poll(async () => (await claimRow(c.id)).status, {
            timeout: 150000,
            intervals: [1000, 3000, 5000],
          })
          .toBe("expired");
        const [natural] = await h.handle
          .sql`SELECT ended_at>=expires_at AS verified FROM private.trial_flash_claims WHERE id=${c.id}::uuid`;
        ensure(natural?.verified, "NATURAL_EXPIRY_REQUIRED");
      }
      const e = await waitEvent(state.first.id, 2);
      const run = await correlatedRun(e.id);
      ensure(
        (await deliveryCounts(e.id)).a === 1 && (await deliveryCounts(e.id)).b === 1,
        "RESUBSCRIBED_CURRENT_EVENT_REQUIRED",
      );
      ensure((await sale(state.first.id)).remaining === 1, "EXPIRY_MUST_RESTORE_STOCK_ONCE");
      const oldCounts = await deliveryCounts(state.firstEventId);
      ensure(
        oldCounts.a === 1 && oldCounts.b === 0,
        "LATER_CRON_MUST_NOT_REPLAY_OLD_EVENT_ON_RESUBSCRIBE",
      );
      if (!state.firstClaimExpired) {
        const expired = await claimRow(c.id);
        proof.expiry = {
          claimId: c.id,
          winner: win.role,
          expiresAtExact: expired.expires_at_exact,
          endedAtExact: expired.ended_at_exact,
          eventId: e.id,
          run,
        };
      } else proof.cancellation.reopen = { eventId: e.id, run };
    },
  );
  await phase("trial_next_round_distinct_event_and_hidden_target_guards", owner, async () => {
    await publication(state.first.id, false);
    deny(await rpc(customer, "trial_flash_get", { _id: state.first.id }), "FLASH_UNAVAILABLE");
    deny(
      await rpc(customer, "trial_flash_claim", {
        _sale_id: state.first.id,
        _quantity: 1,
        _request_id: randomUUID(),
      }),
      "FLASH_UNAVAILABLE",
    );
    if (!state.second) {
      const [clock] = await h.handle.sql`SELECT now() server_time`;
      const start = Math.ceil(new Date(clock.server_time).getTime() / 60000) * 60000 + 60000;
      state.second = {
        id: null,
        title: state.first.title + " 다음 회차",
        startsAt: new Date(start).toISOString(),
        endsAt: new Date(start + 15 * 60000).toISOString(),
        price: 1600,
        stock: 2,
      };
      saveState();
    }
    await createOrEdit("second", false, true);
    await publication(state.second.id, true);
    await waitAvailable(state.second.id);
    const e = await waitEvent(state.second.id, 1);
    ensure(e.reason === "new_round" && e.round_no === 2, "DISTINCT_SALE_ROUND_EVENT_REQUIRED");
    ensure(
      (await deliveryCounts(e.id)).a === 1 && (await deliveryCounts(e.id)).b === 1,
      "NEW_ROUND_CURRENT_CONSENT_REQUIRED",
    );
    proof.nextRound = { eventId: e.id, run: await correlatedRun(e.id), round: 2 };
    const page = await visit(customer, "/trial-deals/" + state.second.id);
    const shownSale = page.locator(
      `[data-testid="trial-sale-card"][data-sale-id="${state.second.id}"]`,
    );
    await responsiveContent({
      page,
      role: customer,
      kind: "available-sale",
      content: shownSale,
      ready: async () => {
        await expect(
          shownSale.getByRole("heading", { name: state.second.title, exact: true }),
        ).toBeVisible();
        await expect(shownSale).toContainText("1,600원");
        await expect(shownSale).toContainText("신청 가능");
        await expect(page.getByTestId("trial-claim-form")).toBeVisible();
        await expect(page.getByRole("button", { name: "시험 신청", exact: true })).toBeEnabled();
      },
      controls: () => [
        { name: "수량", locator: page.getByLabel("수량", { exact: true }), enabled: true },
        {
          name: "시험 신청",
          locator: page.getByRole("button", { name: "시험 신청", exact: true }),
          enabled: true,
        },
        {
          name: "선생님 보기",
          locator: shownSale.getByRole("link", { name: "선생님 보기", exact: true }),
        },
      ],
    });
    await publication(state.second.id, false);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByRole("alert")).toContainText("지금 신청할 수 없는 시험 특가예요.");
    await expect(page.getByTestId("trial-sale-card")).toHaveCount(0);
    await toggle(customer, state.consentA);
    await toggle(other, state.consentB);
  });
  await phase(
    "trial_actual_Auth_request_waits_on_bounded_native_lock_then_rejects_ended_sale",
    customer,
    async () => {
      // A third owned, initially unpublished sale has its original one-minute window.
      // Never edit its timestamps to fit the test or recreate it on a retry.
      if (!state.boundarySale) {
        const [clock] = await h.handle.sql`SELECT clock_timestamp() server_time`;
        const start = Math.ceil(new Date(clock.server_time).getTime() / 60000) * 60000 + 60000;
        state.boundarySale = {
          id: null,
          title: state.first.title + " 종료 경계",
          startsAt: new Date(start).toISOString(),
          endsAt: new Date(start + 60000).toISOString(),
          price: 1200,
          stock: 1,
        };
        saveState();
      }
      await createOrEdit("boundarySale");
      const id = state.boundarySale.id;
      const [window] = await h.handle
        .sql`SELECT clock_timestamp()<ends_at-interval '8 seconds' enough_time FROM private.trial_flash_sales WHERE id=${id}::uuid`;
      ensure(window?.enough_time, "ORIGINAL_BOUNDARY_WINDOW_ELAPSED_NO_RECREATE_OR_BACKDATE");
      await publication(id, true);
      await waitAvailable(id);
      await h.fresh(customer, "trial_boundary_actual_customer");
      await expect
        .poll(
          async () => {
            const [row] = await h.handle
              .sql`SELECT extract(epoch FROM ends_at-clock_timestamp())::float8 seconds_left FROM private.trial_flash_sales WHERE id=${id}::uuid`;
            return row.seconds_left;
          },
          { timeout: 90000, intervals: [100, 250, 500] },
        )
        .toBeLessThanOrEqual(4);
      state.boundaryRequestId ??= randomUUID();
      saveState();
      const boundarySql = dependencies("postgres")({
        host: h.target.host,
        port: h.target.port,
        database: "postgres",
        username: "postgres",
        password: fs.readFileSync(h.target.passwordFile, "utf8").trim(),
        ssl: false,
        max: 1,
        prepare: false,
        connect_timeout: 5,
        idle_timeout: 0,
        connection: { application_name: "daon-trial-inventory-boundary" },
        onnotice: () => {},
      });
      let pendingRequest, pendingResult, waiting, lockedAt, releasedAt;
      try {
        await boundarySql.begin(async (tx) => {
          await tx`SET LOCAL statement_timeout='12s'`;
          await tx`SET LOCAL idle_in_transaction_session_timeout='12s'`;
          await tx`SELECT pg_advisory_xact_lock(hashtextextended('trial-flash-inventory',0))`;
          const [edge] =
            await tx`SELECT clock_timestamp()::text AS locked_at_exact,ends_at::text AS ends_at_exact,clock_timestamp()<ends_at AS before_end FROM private.trial_flash_sales WHERE id=${id}::uuid`;
          ensure(edge?.before_end, "BOUNDARY_LOCK_MUST_START_BEFORE_ORIGINAL_END");
          lockedAt = edge.locked_at_exact;
          // HTTP/PostgREST uses the real Auth session. The privileged connection only
          // holds the lock, reads native wait evidence, and waits for real elapsed time.
          pendingRequest = rpc(customer, "trial_flash_claim", {
            _sale_id: id,
            _quantity: 1,
            _request_id: state.boundaryRequestId,
          }).then(
            (result) => ({ result }),
            (error) => ({ error }),
          );
          await expect
            .poll(
              async () => {
                await tx`SELECT pg_stat_clear_snapshot()`;
                const rows =
                  await tx`SELECT pid,xact_start::text AS transaction_started_at_exact,wait_event,wait_event_type,
            xact_start<(SELECT ends_at FROM private.trial_flash_sales WHERE id=${id}::uuid) AS transaction_started_before_end
            FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND wait_event='advisory'
            AND query LIKE '%trial_flash_claim%' AND xact_start>=${lockedAt}::timestamptz`;
                if (rows.length === 1) waiting = rows[0];
                return rows.length;
              },
              { timeout: 2500, intervals: [25, 50, 100] },
            )
            .toBe(1);
          ensure(
            waiting.transaction_started_before_end,
            "ACTUAL_CALL_TRANSACTION_MUST_START_BEFORE_END",
          );
          await tx`SELECT pg_sleep(greatest(0,extract(epoch FROM ends_at-clock_timestamp())+0.2)) FROM private.trial_flash_sales WHERE id=${id}::uuid`;
          const [edgeAfter] =
            await tx`SELECT clock_timestamp()::text AS release_at_exact,clock_timestamp()>=ends_at AS after_end FROM private.trial_flash_sales WHERE id=${id}::uuid`;
          ensure(edgeAfter.after_end, "REAL_END_TIME_MUST_ELAPSE");
          releasedAt = edgeAfter.release_at_exact;
        });
        pendingResult = await pendingRequest;
        if (pendingResult.error) throw pendingResult.error;
        deny(pendingResult.result, "FLASH_UNAVAILABLE");
      } finally {
        // begin() commits/rolls back, releasing the xact lock even on assertions/errors;
        // close this separate connection regardless of the actual Auth request outcome.
        await boundarySql.end({ timeout: 3 });
        if (pendingRequest && !pendingResult) await pendingRequest;
      }
      const [unchanged] = await h.handle.sql`SELECT f.held_stock,
      (SELECT count(*)::int FROM private.trial_flash_claims WHERE sale_id=f.id) AS claims,
      (SELECT count(*)::int FROM private.trial_flash_requests WHERE request_id=${state.boundaryRequestId}::uuid) AS successful_requests,
      starts_at::text AS starts_at_exact,ends_at::text AS ends_at_exact FROM private.trial_flash_sales f WHERE f.id=${id}::uuid`;
      ensure(
        unchanged.held_stock === 0 && unchanged.claims === 0 && unchanged.successful_requests === 0,
        "ENDED_WAITING_REQUEST_MUST_NOT_HOLD_STOCK",
      );
      const cron = await h.handle
        .sql`SELECT d.jobid::text AS job_id,d.runid::text AS job_run_id,d.status,d.start_time::text AS started_at_exact,d.end_time::text AS ended_at_exact
      FROM cron.job j JOIN cron.job_run_details d ON d.jobid=j.jobid WHERE j.jobname='daon-trial-flash-inventory-v1'
      AND d.start_time>=${lockedAt}::timestamptz-interval '1 second' AND d.start_time<=${releasedAt}::timestamptz+interval '1 second' ORDER BY d.start_time`;
      proof.boundary = {
        coordination: "ADMIN_LOCK_COORDINATION",
        dataWrites: 0,
        clockChanges: 0,
        actualRequest: "Authenticated HTTP RPC trial_flash_claim",
        result: "FLASH_UNAVAILABLE",
        lockedAtExact: lockedAt,
        releasedAtExact: releasedAt,
        waiting,
        originalWindow: unchanged,
        cronRunsObservedInBoundaryWindow: cron,
      };
      await publication(id, false);
    },
  );
  if (chainOpen && h.proof.checks.every((c) => c.status === "PASS")) {
    state.completed = true;
    state.completedAt = new Date().toISOString();
    saveState();
  }
  return proof;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    const i = process.argv.indexOf("--config");
    h = await createHarness({
      configPath: i >= 0 ? process.argv[i + 1] : process.argv[2],
      label: "trial-flash-inventory",
      minimumSql: 147,
    });
    await h.ready();
    await runTrialFlashInventory(h);
  } catch (error) {
    if (h)
      await h.step("trial_inventory_unexpected", "admin", async () => {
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
