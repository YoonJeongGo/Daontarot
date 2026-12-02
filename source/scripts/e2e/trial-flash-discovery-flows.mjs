import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createHarness, readPrivateJson } from "./isolated-harness.mjs";
import { localLoginAtReturn, localLogoutPage } from "./local-login-return.mjs";

/** Root executes serially. Three new owned sales, at most five claims, existing
 * approved actors only. Real caller RPC/UI writes; SQL reads only. No clock,
 * cron, allowlist, old records or quotas are reset to manufacture a result. */
export async function runTrialFlashDiscovery(h) {
  const { ensure, expect, ok, rpc, visit } = h;
  const independent = h.config.trialDiscovery?.independentScenarios === true;
  if (independent)
    ensure(
      h.config.trialDiscovery.newDedicatedBudget === true &&
        h.config.trialDiscovery.maximumNewSales === 4 &&
        h.config.trialDiscovery.maximumNewClaims === 5 &&
        h.config.trialDiscovery.priorCheckpointsPreserved === true,
      "EXPLICIT_NEW_DEDICATED_BUDGET_REQUIRED",
    );
  const owner = "assigned_counselor",
    customer = "customer_a",
    other = "customer_b";
  const fixture = readPrivateJson(h.config.subscriptionFixtureFile),
    cid = fixture.counselorId;
  ensure(
    fixture.projectId === h.target.projectId &&
      fixture.syntheticOnly &&
      fixture.ownedNewFixture &&
      fixture.ownerRole === owner,
    "OWNED_PROFILE_REQUIRED",
  );
  const stateFile = path.join(
    h.config.outputDirectory,
    independent
      ? "trial-flash-independent-owned.local-secret.json"
      : "trial-flash-discovery-owned.local-secret.json",
  );
  let state = fs.existsSync(stateFile) ? readPrivateJson(stateFile) : null;
  if (state)
    ensure(
      state.projectId === h.target.projectId && state.counselorId === cid && state.syntheticOnly,
      "DISCOVERY_STATE_MISMATCH",
    );
  const proof = (h.proof.trialDiscovery = {
    originalRequirementIds: ["CM-0013-07", "CM-0036-03", "CM-0074-01", "CM-0075-01", "CM-0075-03"],
    actualSales: false,
    actualPayments: 0,
    bookingWrites: 0,
    directDatabaseWrites: 0,
    newAccounts: 0,
    newProfiles: 0,
    clockChanged: false,
    schedulerManuallyCalled: false,
    fixtureBudget: { sales: independent ? 4 : 3, claims: 5 },
    independentScenarios: independent,
    priorCheckpointBudgetUnchanged: true,
    notRun: [],
    responsive: [],
    sameRoundRealertPolicy: "BLOCKED_DECISION; no replacement or revived alert is generated",
  });
  const save = () =>
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  let chain = true;
  const phase = async (name, role, fn) => {
    const required =
      name === "trial_native_notification_bell_destination_and_distinct_job_runs"
        ? "trial_detail_favorite_subscription_claim_sold_out_cancel_and_relogin"
        : ![
              "trial_discovery_three_owned_drafts_and_publication",
              "trial_discovery_finish_preserve_records_restore_preferences",
            ].includes(name)
          ? "trial_discovery_three_owned_drafts_and_publication"
          : null;
    const dependencyMissing =
      independent && required && !state?.completedPhases?.includes(required);
    if ((!chain && !independent) || dependencyMissing || state?.completedPhases?.includes(name)) {
      proof.notRun.push({
        name,
        status: "NOT_RUN",
        reason: dependencyMissing
          ? `Required owned phase incomplete: ${required}`
          : chain || independent
            ? "Retained completed phase; no fresh execution claimed"
            : "Prior phase failed",
      });
      return;
    }
    let pass = false;
    await h.step(name, role, async () => {
      await fn();
      state.completedPhases.push(name);
      state.proof = proof;
      save();
      pass = true;
    });
    chain = pass;
  };
  const manager = async () => ok(await rpc(owner, "trial_flash_management"), "MANAGER_REQUIRED");
  const sale = async (id) => (await manager()).items.find((item) => item.id === id);
  const get = async (id) =>
    ok(
      await rpc("anonymous", "get_public_trial_flash_sale", { _id: id }),
      "PUBLIC_DETAIL_REQUIRED",
    );
  const publicCard = (page, id) =>
    page.locator(`[data-testid="trial-sale-card"][data-sale-id="${id}"]`);
  const events = async (id) =>
    h.handle
      .sql`SELECT id,sale_id,sequence,reason,created_at::text created_at_exact,processed_at::text processed_at_exact,suppressed FROM private.trial_flash_reopen_events WHERE sale_id=${id}::uuid ORDER BY created_at,id`;
  const counts = async (eventId) =>
    (
      await h.handle
        .sql`SELECT (SELECT count(*)::int FROM private.trial_flash_deliveries WHERE event_id=${eventId}::uuid) deliveries,(SELECT count(*)::int FROM public.notifications WHERE event_key=${"flash-inventory:" + eventId}) notifications`
    )[0];
  const subscription = async (role) =>
    ok(
      await rpc(role, "counselor_subscription_list", { _counselor_id: cid }),
      "SUBSCRIPTION_READ_REQUIRED",
    ).items.find((item) => item.kind === "flash_trial") ?? { active: false, revision: 0 };
  async function consent(role, active) {
    const s = await subscription(role);
    if (s.active === active) return;
    ok(
      await rpc(role, "counselor_subscription_set", {
        _counselor_id: cid,
        _kind: "flash_trial",
        _active: active,
        _revision: s.revision,
        _request_id: randomUUID(),
      }),
      "SUBSCRIPTION_WRITE_REQUIRED",
    );
  }
  async function publish(id, active) {
    const s = await sale(id);
    ensure(s, "OWNED_SALE_REQUIRED");
    if (s.published === active) return;
    ok(
      await rpc(owner, "trial_flash_publish", {
        _id: id,
        _publish: active,
        _expected_revision: s.revision,
        _request_id: randomUUID(),
      }),
      "OWNED_PUBLICATION_REQUIRED",
    );
  }
  async function counselor(active) {
    const view = ok(
      await rpc("admin", "publication_get", { _counselor_id: cid }),
      "REVIEWED_PUBLICATION_REQUIRED",
    );
    ensure(
      view.active === active || !active || view.missing.length === 0,
      "PROFILE_RESTORE_PREREQUISITES_REQUIRED",
    );
    if (view.active === active) return;
    const result = ok(
      await rpc("admin", "publication_set_state", {
        _counselor_id: cid,
        _active: active,
        _expected_revision: view.revision,
        _review_token: view.reviewToken,
        _reason: "격리 합성 특가 공개 경계 검사",
        _confirmed: true,
        _request_id: randomUUID(),
      }),
      "REVIEWED_PUBLICATION_WRITE_REQUIRED",
    );
    ensure(result.active === active, "PROFILE_PUBLICATION_MISMATCH");
  }
  async function claim(key, saleId) {
    if (state.claims[key]) return state.claims[key];
    ensure(Object.keys(state.claims).length < 5, "CLAIM_BUDGET_EXCEEDED");
    state.requests[key] ??= randomUUID();
    save();
    const result = ok(
      await rpc(customer, "trial_flash_claim", {
        _sale_id: saleId,
        _quantity: 1,
        _request_id: state.requests[key],
      }),
      "TRIAL_CLAIM_REQUIRED",
    );
    state.claims[key] = result.claim;
    save();
    return result.claim;
  }
  async function cancel(key) {
    const c = state.claims[key];
    ensure(c, "OWNED_CLAIM_REQUIRED");
    if (c.status === "cancelled") return;
    state.requests[key + ":cancel"] ??= randomUUID();
    save();
    const result = ok(
      await rpc(customer, "trial_flash_cancel", {
        _claim_id: c.id,
        _expected_revision: c.revision,
        _request_id: state.requests[key + ":cancel"],
      }),
      "TRIAL_CANCEL_REQUIRED",
    );
    state.claims[key] = result.claim;
    save();
  }
  async function nextMinuteWindow() {
    await expect
      .poll(
        async () =>
          Number(
            (
              await h.handle
                .sql`SELECT extract(second from clock_timestamp())::numeric AS second_value`
            )[0].second_value,
          ) < 8,
        { timeout: 65000, intervals: [1000] },
      )
      .toBe(true);
  }
  async function nativeRunsAfter(after) {
    let rows;
    await expect
      .poll(
        async () => {
          rows = await h.handle
            .sql`SELECT r.id,r.started_at::text started_at_exact,r.finished_at::text finished_at_exact,j.jobid::text job_id,d.runid::text job_run_id,d.start_time::text cron_started_at_exact,d.end_time::text cron_finished_at_exact
      FROM private.trial_flash_runs r JOIN cron.job j ON j.jobname='daon-trial-flash-inventory-v1' JOIN cron.job_run_details d ON d.jobid=j.jobid AND d.status='succeeded' AND d.start_time<=r.started_at AND d.end_time>=r.finished_at WHERE r.started_at>${after}::timestamptz AND r.finished_at IS NOT NULL ORDER BY r.started_at LIMIT 2`;
          return rows.length;
        },
        { timeout: 145000, intervals: [1000, 3000, 5000] },
      )
      .toBe(2);
    ensure(
      rows[0].id !== rows[1].id &&
        rows[0].job_run_id !== rows[1].job_run_id &&
        rows[0].job_id === rows[1].job_id,
      "DISTINCT_NATURAL_RUN_IDS_REQUIRED",
    );
    return rows;
  }
  async function responsive(page, id) {
    const card = publicCard(page, id);
    try {
      for (const [width, font] of [
        [360, 100],
        [390, 100],
        [768, 100],
        [1365, 100],
        [390, 200],
      ]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate((percent) => {
          document.documentElement.style.fontSize = percent === 100 ? "" : percent + "%";
        }, font);
        await expect(card).toBeVisible();
        await expect(card).toContainText(state.sales.main.title);
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
          .toBeLessThanOrEqual(1);
        const targets = [];
        for (const label of ["상세 보기", "찜하기", "알림 받기"]) {
          const link = card.getByRole("link", { name: label, exact: true });
          await link.scrollIntoViewIfNeeded();
          await link.focus();
          await expect(link).toBeFocused();
          const hit = await link.evaluate((el) => {
            const r = el.getBoundingClientRect(),
              p = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
            return {
              left: r.left,
              right: r.right,
              top: r.top,
              bottom: r.bottom,
              hittable: !!p && (p === el || el.contains(p)),
              visible:
                r.left >= -1 &&
                r.right <= innerWidth + 1 &&
                r.top >= -1 &&
                r.bottom <= innerHeight + 1,
            };
          });
          ensure(hit.hittable && hit.visible, "PUBLIC_CONTROL_BOUNDS_REQUIRED");
          targets.push({ label, ...hit });
        }
        await card.scrollIntoViewIfNeeded();
        const file = await h.screenshot("anonymous", `discovery-public-${width}-font${font}`);
        ensure((await card.count()) === 1, "CONTENT_CAPTURE_REQUIRED");
        proof.responsive.push({
          width,
          font,
          file: path.basename(file),
          automatic: true,
          visuallyReviewed: false,
          targets,
        });
      }
    } finally {
      await page.setViewportSize({ width: 1365, height: 900 });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "";
      });
    }
  }
  await h.step(
    "trial_discovery_preflight_owned_profile_and_current_participants",
    owner,
    async () => {
      const [profile] = await h.handle
        .sql`SELECT user_id,is_active,price_30min FROM public.tarotists WHERE id=${cid}::uuid`;
      ensure(
        profile?.user_id === h.actorId(owner) && profile.is_active && profile.price_30min >= 1200,
        "OWNED_ACTIVE_PROFILE_REQUIRED",
      );
      const publication = ok(
        await rpc("admin", "publication_get", { _counselor_id: cid }),
        "PUBLICATION_PREFLIGHT_REQUIRED",
      );
      proof.hiddenPublicationPrerequisites = {
        ready: publication.missing.length === 0,
        missing: publication.missing,
      };
      const participants = await h.handle.sql`SELECT user_id FROM private.trial_flash_participants`;
      for (const role of [owner, customer, other, "admin"])
        ensure(
          participants.some((p) => p.user_id === h.actorId(role)),
          "EXISTING_TRIAL_PARTICIPANT_REQUIRED",
        );
      const jobs = await h.handle
        .sql`SELECT jobid::text job_id,active,schedule,command FROM cron.job WHERE jobname='daon-trial-flash-inventory-v1'`;
      ensure(
        jobs.length === 1 &&
          jobs[0].active &&
          jobs[0].schedule === "* * * * *" &&
          jobs[0].command === "SELECT private.process_trial_flash_sales();",
        "NATURAL_TRIAL_JOB_REQUIRED",
      );
      if (!state) {
        state = {
          projectId: h.target.projectId,
          counselorId: cid,
          syntheticOnly: true,
          independentScenarios: independent,
          fixtureBudget: proof.fixtureBudget,
          createdAt: new Date().toISOString(),
          completedPhases: [],
          claims: {},
          requests: {},
          sales: {},
          initialConsent: {
            a: (await subscription(customer)).active,
            b: (await subscription(other)).active,
          },
        };
        for (const key of independent
          ? ["main", "unsub", "stop", "hidden"]
          : proof.hiddenPublicationPrerequisites.ready
            ? ["main", "stop", "hidden"]
            : ["main", "stop"])
          state.sales[key] = { title: `합성 공개 특가 ${key} ${h.runId}`, requestId: randomUUID() };
        save();
      }
      proof.job = jobs[0];
    },
  );
  if (h.proof.checks.some((c) => c.status === "FAIL")) return proof;
  await phase("trial_discovery_three_owned_drafts_and_publication", owner, async () => {
    for (const record of Object.values(state.sales)) {
      if (!record.id) {
        const previous = (await manager()).items.filter(
          (s) => s.title === record.title && s.counselorId === cid,
        );
        ensure(previous.length <= 1, "DUPLICATE_OWNED_SALE");
        if (previous[0]) {
          record.id = previous[0].id;
          save();
        } else {
          if (!record.startsAt) {
            const [clock] = await h.handle.sql`SELECT clock_timestamp() server_time`;
            const start = Math.ceil(new Date(clock.server_time).getTime() / 60000) * 60000 + 60000;
            record.startsAt = new Date(start).toISOString();
            record.endsAt = new Date(start + 30 * 60000).toISOString();
            save();
          }
          const created = ok(
            await rpc(owner, "trial_flash_save", {
              _sale_id: null,
              _previous_id: null,
              _counselor_id: cid,
              _title: record.title,
              _starts_at: record.startsAt,
              _ends_at: record.endsAt,
              _trial_price: 1200,
              _total_stock: 1,
              _per_user_limit: 1,
              _hold_minutes: 15,
              _expected_revision: 0,
              _request_id: record.requestId,
            }),
            "OWNED_DRAFT_REQUIRED",
          );
          record.id = created.sale.id;
          save();
        }
      }
      await publish(record.id, true);
    }
    await expect
      .poll(async () => (await get(state.sales.main.id)).sale.phase, {
        timeout: 150000,
        intervals: [1000, 3000, 5000],
      })
      .toBe("available");
  });
  await phase("trial_public_home_menu_catalog_cards_and_login_return", "anonymous", async () => {
    const page = await visit("anonymous", "/"),
      id = state.sales.main.id;
    const homeLink = page.getByRole("link", { name: "특가", exact: true });
    await expect(homeLink).toHaveCount(1);
    await homeLink.click();
    await expect(publicCard(page, id)).toBeVisible();
    await page.waitForFunction(() => {
      const button = document.querySelector('button[aria-label="전체 메뉴"]');
      const key = button && Object.keys(button).find((name) => name.startsWith("__reactProps$"));
      return key && typeof button[key].onClick === "function";
    });
    await page.getByRole("button", { name: "전체 메뉴", exact: true }).click();
    await page
      .getByRole("navigation", { name: "펼친 메뉴" })
      .getByRole("link", { name: "특가", exact: true })
      .click();
    await expect(publicCard(page, id)).toBeVisible();
    const result = await get(id),
      expectedKeys = [
        "id",
        "counselorId",
        "counselorName",
        "title",
        "photoUrl",
        "fields",
        "reviewCount",
        "productCode",
        "method",
        "durationMin",
        "startsAt",
        "endsAt",
        "referencePrice",
        "trialPrice",
        "discountPercent",
        "remaining",
        "phase",
        "testMode",
      ];
    ensure(
      JSON.stringify(Object.keys(result.sale).sort()) === JSON.stringify(expectedKeys.sort()),
      "MINIMAL_PUBLIC_PROJECTION_REQUIRED",
    );
    const managerView = await sale(id);
    ensure(
      result.sale.trialPrice === managerView.trialPrice &&
        result.sale.remaining === managerView.remaining,
      "PUBLIC_MANAGER_PRICE_AND_STOCK_MATCH_REQUIRED",
    );
    await expect(publicCard(page, id)).toContainText(
      `시험 가격 ${result.sale.trialPrice.toLocaleString("ko-KR")}원`,
    );
    proof.publicProjection = {
      fields: Object.keys(result.sale).sort(),
      serverTime: result.serverTime,
      remaining: result.sale.remaining,
      trialPrice: result.sale.trialPrice,
      referencePrice: result.sale.referencePrice,
      discountPercent: result.sale.discountPercent,
      reviewCount: result.sale.reviewCount,
    };
    await responsive(page, id);
    await page.goto(
      h.target.appOrigin + "/counselors?query=" + encodeURIComponent(result.sale.counselorName),
      { waitUntil: "domcontentloaded" },
    );
    await expect(page.locator(`a[href^="/trial-deals/"]`).first()).toBeVisible();
    await page.locator(`a[href^="/trial-deals/"]`).first().click();
    await expect(page.getByTestId("trial-sale-card")).toHaveCount(1);
    await page.goto(h.target.appOrigin + "/trial-deals?page=1", { waitUntil: "domcontentloaded" });
    await publicCard(page, id).getByRole("link", { name: "알림 받기", exact: true }).click();
    await page.waitForURL((u) => u.pathname === "/login");
    ensure(
      new URL(page.url()).searchParams.get("redirectTo") === `/trial-deals/${id}?page=1`,
      "DETAIL_LOGIN_RETURN_REQUIRED",
    );
    await localLoginAtReturn(h, page, customer);
    await page.waitForURL(
      (u) => u.pathname === `/trial-deals/${id}` && u.searchParams.get("page") === "1",
    );
    await expect(page.getByTestId("trial-claim-form")).toBeVisible();
    proof.loginReturn = { realAuthSession: true, externalKakao: false };
    await localLogoutPage(h, page);
  });
  await phase(
    "trial_detail_favorite_subscription_claim_sold_out_cancel_and_relogin",
    customer,
    async () => {
      const id = state.sales.main.id,
        page = await visit(customer, `/trial-deals/${id}?page=1`);
      const favorite = page.getByRole("region", { name: "선생님 찜" });
      const library = ok(await rpc(customer, "get_my_counselor_library"), "FAVORITE_READ_REQUIRED");
      const currentFavorite = library.favorites.some((row) => row.id === cid);
      state.initialFavorite ??= currentFavorite;
      save();
      await favorite
        .getByRole("button", { name: currentFavorite ? "찜 해제" : "찜하기", exact: true })
        .click();
      await expect(
        favorite.getByRole("button", {
          name: currentFavorite ? "찜하기" : "찜 해제",
          exact: true,
        }),
      ).toBeVisible();
      ensure(
        ok(
          await rpc(customer, "get_my_counselor_library"),
          "FAVORITE_COMMIT_REQUIRED",
        ).favorites.some((row) => row.id === cid) !== currentFavorite,
        "FAVORITE_UI_DB_MATCH_REQUIRED",
      );
      if (currentFavorite)
        await favorite.getByRole("button", { name: "찜하기", exact: true }).click();
      const row = page.getByTestId(`subscription-${cid}-flash_trial`);
      if ((await subscription(customer)).active)
        await row.getByRole("button", { name: "알림 해제", exact: true }).click();
      await row.getByRole("button", { name: "알림 신청", exact: true }).click();
      await expect(row.getByTestId("subscription-state")).toHaveText("신청 중");
      await consent(other, false);
      ensure(!state.normalUiAttempted, "ORIGINAL_UI_CLAIM_REQUIRES_REVIEW_BEFORE_RETRY");
      ensure(Object.keys(state.claims).length < 5, "CLAIM_BUDGET_EXCEEDED");
      state.normalUiAttempted = true;
      save();
      await page
        .getByTestId("trial-claim-form")
        .getByRole("button", { name: "시험 신청", exact: true })
        .click();
      await expect(page.getByRole("status").filter({ hasText: "1개를 확보했어요." })).toBeVisible();
      const rows = ok(
        await rpc(customer, "trial_flash_list", { _page: 1, _mine: true }),
        "OWNED_CLAIMS_READ_REQUIRED",
      ).items.filter((c) => c.saleId === id && c.status === "held");
      ensure(rows.length === 1, "ONE_UI_CLAIM_REQUIRED");
      state.claims.normal = rows[0];
      save();
      const guest = await visit("anonymous", "/trial-deals");
      await expect(
        guest.getByRole("region", { name: "매진 선생님" }).locator(`[data-sale-id="${id}"]`),
      ).toBeVisible();
      ensure((await get(id)).sale.remaining === 0, "PUBLIC_SOLD_OUT_MATCH_REQUIRED");
      await page.getByRole("link", { name: "내 신청 보기", exact: true }).click();
      const claimCard = page.locator(`[data-claim-id="${rows[0].id}"]`);
      await claimCard.getByRole("button", { name: "신청 취소", exact: true }).click();
      await expect(claimCard).toContainText("취소");
      state.claims.normal = { ...rows[0], status: "cancelled" };
      save();
      await page.reload();
      await expect(claimCard).toContainText("취소");
      await h.login(customer, h.sessions.get(customer));
      await visit(customer, "/trial-deals/mine");
      await expect(claimCard).toContainText("취소");
      ensure((await get(id)).sale.remaining === 1, "PUBLIC_RESTORED_STOCK_REQUIRED");
      proof.claim = { id: rows[0].id, status: "cancelled", stock: 1, reloginVerified: true };
    },
  );
  await phase(
    "trial_native_notification_bell_destination_and_distinct_job_runs",
    customer,
    async () => {
      const id = state.sales.main.id;
      let event;
      await expect
        .poll(
          async () => {
            event = (await events(id))[0];
            return !!event?.processed_at_exact;
          },
          { timeout: 90000, intervals: [1000, 3000, 5000] },
        )
        .toBe(true);
      ensure(
        !event.suppressed && (await counts(event.id)).deliveries === 1,
        "ONE_REAL_NOTIFICATION_REQUIRED",
      );
      const page = await visit(customer, "/trial-deals");
      await page.getByRole("button", { name: /^알림(?: \(읽지 않음 \d+개\))?$/ }).click();
      const item = page
        .locator(`a[href="/trial-deals/${id}"]`)
        .filter({ hasText: "시험 특가를 다시 신청할 수 있어요" });
      await expect(item).toHaveCount(1);
      await item.click();
      await page.waitForURL((u) => u.pathname === `/trial-deals/${id}`);
      await expect(publicCard(page, id)).toContainText("남은 수량 1개");
      const [read] = await h.handle
        .sql`SELECT read_at IS NOT NULL read,destination FROM public.notifications WHERE event_key=${"flash-inventory:" + event.id} AND user_id=${h.actorId(customer)}::uuid`;
      ensure(
        read?.read && read.destination === `/trial-deals/${id}`,
        "BELL_READ_AND_DESTINATION_REQUIRED",
      );
      const runs = await nativeRunsAfter(event.created_at_exact);
      ensure(
        (await counts(event.id)).deliveries === 1 && (await counts(event.id)).notifications === 1,
        "NO_RETRY_DUPLICATE_REQUIRED",
      );
      proof.notification = {
        eventId: event.id,
        bellClicked: true,
        currentStock: 1,
        runs,
        deliveryCounts: await counts(event.id),
      };
    },
  );
  await phase("trial_pending_unsubscribe_then_native_dispatch", customer, async () => {
    const id = state.sales[independent ? "unsub" : "main"].id;
    await consent(customer, true);
    await consent(other, false);
    await claim("unsub", id);
    await nextMinuteWindow();
    await cancel("unsub");
    const event = (await events(id)).at(-1);
    ensure(!event.processed_at_exact, "PENDING_EVENT_REQUIRED_BEFORE_UNSUBSCRIBE");
    await consent(customer, false);
    await expect
      .poll(
        async () => (await events(id)).find((e) => e.id === event.id)?.processed_at_exact != null,
        { timeout: 90000, intervals: [1000, 3000, 5000] },
      )
      .toBe(true);
    ensure(
      (await counts(event.id)).notifications === 0,
      "UNSUBSCRIBED_PENDING_EVENT_MUST_NOT_DELIVER",
    );
    proof.unsubscribedPending = { eventId: event.id, notifications: 0, naturalDispatch: true };
  });
  await phase(
    "trial_pending_stop_republish_with_active_consent_and_distinct_runs",
    customer,
    async () => {
      await consent(customer, true);
      await consent(other, false);
      await claim("stop", state.sales.stop.id);
      await nextMinuteWindow();
      await cancel("stop");
      const event = (await events(state.sales.stop.id)).at(-1);
      ensure(
        !event.processed_at_exact && (await subscription(customer)).active,
        "PENDING_ACTIVE_CONSENT_REQUIRED_BEFORE_STOP",
      );
      await publish(state.sales.stop.id, false);
      await publish(state.sales.stop.id, true);
      ensure(
        (await events(state.sales.stop.id)).at(-1).suppressed,
        "STOPPED_PENDING_EVENT_MUST_BE_SUPPRESSED",
      );
      const runs = await nativeRunsAfter(event.created_at_exact);
      ensure(
        (await counts(event.id)).notifications === 0 && (await counts(event.id)).deliveries === 0,
        "STOPPED_EVENT_MUST_NOT_REVIVE_ON_REPUBLISH",
      );
      proof.stoppedPending = { eventId: event.id, activeConsent: true, notifications: 0, runs };
    },
  );
  if ((chain || independent) && !proof.hiddenPublicationPrerequisites.ready) {
    await h.step(
      "trial_hidden_counselor_pending_and_hidden_restore_boundary",
      "admin",
      async () => {
        const error = new Error(
          "Owned synthetic profile cannot be safely republished through its current reviewed publication gate",
        );
        error.safeCode = "OWNED_PROFILE_REPUBLICATION_PREREQUISITE_MISSING";
        error.blocked = true;
        throw error;
      },
    );
    proof.notRun.push({
      name: "hidden_counselor_pending_and_hidden_stock_restore",
      status: "BLOCKED",
      reason:
        "Current owned profile lacks reviewed publication prerequisites; no profile or approval bypass performed",
      missing: proof.hiddenPublicationPrerequisites.missing,
    });
  } else {
    await phase(
      "trial_hidden_pending_and_exact_same_round_hidden_stock_restore",
      customer,
      async () => {
        await consent(customer, true);
        await consent(other, false);
        await claim("hidden", state.sales.hidden.id);
        await nextMinuteWindow();
        await cancel("hidden");
        const event = (await events(state.sales.hidden.id)).at(-1);
        ensure(
          !event.processed_at_exact && (await subscription(customer)).active,
          "PENDING_ACTIVE_CONSENT_REQUIRED_BEFORE_HIDE",
        );
        try {
          await counselor(false);
          if (independent) {
            const catalog = ok(
              await rpc("anonymous", "list_catalog_counselors", {
                _query: { query: (await sale(state.sales.hidden.id)).counselorName },
              }),
              "HIDDEN_CATALOG_READ_REQUIRED",
            );
            ensure(
              catalog.total === 0 && !catalog.items.some((row) => row.id === cid),
              "PRIVATE_COUNSELOR_CATALOG_COUNT_LEAK",
            );
            const hiddenPublic = await rpc("anonymous", "get_public_trial_flash_sale", {
              _id: state.sales.hidden.id,
            });
            ensure(
              !hiddenPublic.ok &&
                ![401, 429].includes(hiddenPublic.status) &&
                hiddenPublic.data?.message === "FLASH_UNAVAILABLE",
              "HIDDEN_PUBLIC_DETAIL_MUST_DENY",
            );
            const guest = await visit("anonymous", "/trial-deals");
            for (const row of Object.values(state.sales))
              await expect(publicCard(guest, row.id)).toHaveCount(0);
            const pub = ok(
              await rpc("anonymous", "browse_trial_flash_sales", { _page: 1 }),
              "HIDDEN_PUBLIC_LIST_REQUIRED",
            );
            ensure(!pub.items.some((row) => row.counselorId === cid), "HIDDEN_PUBLIC_PREVIEW_LEAK");
            proof.hiddenPublicBoundary = {
              catalogTotal: 0,
              publicDetailDenied: true,
              ownedPublicCardsAbsent: Object.keys(state.sales).length,
              browserChecked: true,
            };
          }
          ensure(
            (await events(state.sales.hidden.id)).at(-1).suppressed,
            "HIDDEN_PENDING_EVENT_MUST_BE_SUPPRESSED",
          );
        } finally {
          await counselor(true);
        }
        const runs = await nativeRunsAfter(event.created_at_exact);
        ensure(
          (await counts(event.id)).notifications === 0 && (await counts(event.id)).deliveries === 0,
          "HIDDEN_EVENT_MUST_NOT_DELIVER",
        );
        proof.hiddenPending = { eventId: event.id, activeConsent: true, notifications: 0, runs };
        const before = (await events(state.sales.stop.id)).length;
        await claim("hidden_restore", state.sales.stop.id);
        await publish(state.sales.stop.id, false);
        try {
          await counselor(false);
          await cancel("hidden_restore");
        } finally {
          await counselor(true);
        }
        await publish(state.sales.stop.id, true);
        ensure(
          (await get(state.sales.stop.id)).sale.remaining === 1,
          "SAME_ROUND_STOCK_RESTORED_REQUIRED",
        );
        ensure(
          (await events(state.sales.stop.id)).length === before,
          "SAME_ROUND_REPUBLISH_MUST_NOT_INVENT_ALERT",
        );
        proof.sameRoundBoundary = {
          soldOutStoppedHiddenRestoreRepublished: true,
          stock: 1,
          eventCountBefore: before,
          eventCountAfter: (await events(state.sales.stop.id)).length,
          realert: "BLOCKED_DECISION",
        };
      },
    );
  }
  await phase("trial_discovery_finish_preserve_records_restore_preferences", customer, async () => {
    for (const record of Object.values(state.sales)) await publish(record.id, false);
    await consent(customer, state.initialConsent.a);
    await consent(other, state.initialConsent.b);
    if (state.initialFavorite !== undefined)
      ok(
        await rpc(customer, "set_counselor_favorite", {
          _counselor_id: cid,
          _favorite: state.initialFavorite,
        }),
        "FAVORITE_RESTORE_REQUIRED",
      );
    state.completed = !h.proof.checks.some((check) => ["BLOCKED", "FAIL"].includes(check.status));
    state.completedAt = new Date().toISOString();
    save();
    proof.completed = state.completed;
    proof.retainedSales = Object.values(state.sales).map((row) => row.id);
    proof.retainedClaims = Object.values(state.claims).map((row) => row.id);
  });
  return proof;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    const i = process.argv.indexOf("--config");
    h = await createHarness({
      configPath: i >= 0 ? process.argv[i + 1] : process.argv[2],
      label: "trial-flash-discovery",
      minimumSql: 149,
    });
    await h.ready();
    await runTrialFlashDiscovery(h);
  } catch (error) {
    if (h)
      await h.step("trial_discovery_unexpected", "admin", async () => {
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
