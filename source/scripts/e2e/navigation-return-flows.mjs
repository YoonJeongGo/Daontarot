import path from "node:path";
import { createHarness, digest } from "./isolated-harness.mjs";

/** Read-only application navigation; existing official Auth accounts only. */
export async function runNavigationReturns(h) {
  const { ensure, expect, step, visit } = h;
  const proof = (h.proof.navigationReturns = {
    menuTransitions: [],
    loginReturns: [],
    adminDenials: [],
    applicationWritesPlanned: 0,
    newAccounts: 0,
    externalKakao: "NOT_RUN",
    authentication: "Existing real local Auth sessions; password login performed by harness.ready",
    sessionTransfer: "Existing tokens stay in process memory and the owned temporary browser only",
    omitted: [
      "Opening video players and inquiry rooms is covered by their integration harnesses; it may write playback/read cursors",
    ],
  });
  const tables = [
    "private.fortune_records",
    "private.fortune_record_requests",
    "private.play_sessions",
    "private.video_progress",
    "private.benefit_wallets",
    "private.benefit_attendance",
    "private.benefit_coupons",
    "private.benefit_gifts",
    "private.inquiry_messages",
    "private.support_requests",
  ];
  async function snapshot() {
    const result = {};
    for (const table of tables) {
      const [row] = await h.handle.sql.unsafe(
        `SELECT count(*)::int count,COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb) data FROM ${table} t`,
      );
      result[table] = { count: row.count, digest: digest(row.data) };
    }
    return result;
  }
  const before = await snapshot();
  const personal = [
    ["출석·혜택", "/benefits", "내 혜택"],
    ["선물함", "/gifts", "선물함"],
    ["운세 기록", "/fortune", "운세 기록"],
    ["궁합 기록", "/compatibility", "궁합 기록"],
    ["시청 기록", "/videos/history", "내 시청 기록"],
    ["문의 채팅", "/messages", "상담사 문의"],
  ];
  const play = [
    ["출석·혜택", "/benefits", "내 혜택"],
    ["영상", "/videos", "다온 영상"],
    ["운세", "/fortune", "운세 기록"],
    ["궁합", "/compatibility", "궁합 기록"],
    ["선물함", "/gifts", "선물함"],
  ];
  const admin = [
    ["혜택 관리", "/admin/benefits", "혜택 관리"],
    ["선물 이력", "/admin/benefit-gifts", "선물 관리"],
    ["영상 관리", "/admin/videos", "영상 관리"],
  ];
  try {
    for (const [role, origin, entries] of [
      ["customer_a", "/mypage", personal],
      ["customer_a", "/play", play],
      ["admin", "/admin", admin],
    ]) {
      await step("navigation_menu_" + role + "_" + origin.replaceAll("/", ""), role, async () => {
        for (const [name, destination, heading] of entries) {
          const page = await visit(role, origin);
          await page.locator("main").getByRole("link", { name, exact: true }).click();
          await page.waitForURL((url) => url.pathname.replace(/\/$/, "") === destination);
          await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
          proof.menuTransitions.push({ role, origin, destination, viaMenu: true });
        }
      });
    }
    await step("navigation_new_admin_pages_deny_all_nonadmin_roles", "customer_a", async () => {
      for (const role of [...h.roles.filter((r) => r !== "admin"), "anonymous"]) {
        for (const [, destination] of admin) {
          const page = await visit(role, destination);
          await expect(page.locator("main").getByRole("alert")).toContainText(/권한|관리자만/);
          await expect(page.locator("main form")).toHaveCount(0);
          proof.adminDenials.push({ role, destination, noEditor: true });
        }
      }
    });
    const [daily] = await h.handle
      .sql`SELECT id FROM private.fortune_records WHERE owner_id=${h.actorId("customer_a")} AND kind='daily' ORDER BY created_at LIMIT 1`;
    const [compatibility] = await h.handle
      .sql`SELECT id FROM private.fortune_records WHERE owner_id=${h.actorId("customer_a")} AND kind='compatibility' ORDER BY created_at LIMIT 1`;
    const [story] = await h.handle
      .sql`SELECT s.id,s.content_key FROM private.play_sessions s JOIN private.play_catalog c ON c.key=s.content_key WHERE s.owner_id=${h.actorId("customer_a")} AND s.deleted_at IS NULL AND c.enabled AND c.visible AND c.key IN ('relationship','forest-story','night-story','small-luck','tower','2048') ORDER BY s.created_at LIMIT 1`;
    const absentId = "00000000-0000-4000-8000-000000000001";
    const returns = [
      { destination: "/benefits" },
      { destination: "/gifts" },
      { destination: "/videos/history" },
      { destination: "/messages" },
      { destination: "/fortune?recordId=" + (daily?.id ?? absentId), savedRecordExists: !!daily },
      {
        destination: "/compatibility?recordId=" + (compatibility?.id ?? absentId),
        savedRecordExists: !!compatibility,
      },
      {
        destination: `/play/${story?.content_key ?? "forest-story"}?recordId=${story?.id ?? absentId}`,
        savedRecordExists: !!story,
      },
      { destination: "/play/2048" },
      { destination: "/play" },
    ];
    await h.fresh("customer_a", "navigation_session_transfer_source");
    const tokens = await h.sessions.get("customer_a").page.evaluate(async () => {
      const { supabase } = await import("/src/integrations/supabase/client.ts");
      const { data } = await supabase.auth.getSession();
      return data.session
        ? { access_token: data.session.access_token, refresh_token: data.session.refresh_token }
        : null;
    });
    ensure(tokens, "REAL_EXISTING_AUTH_SESSION_REQUIRED");
    const guest = h.sessions.get("anonymous").page;
    for (const item of returns) {
      await step(
        "navigation_actual_auth_return_" + item.destination.split("?")[0].replaceAll("/", "_"),
        "customer_a",
        async () => {
          // Clear only this harness's own temporary guest browser; never revoke another session.
          await guest.goto(h.target.appOrigin + "/login", { waitUntil: "domcontentloaded" });
          await guest.evaluate(() => {
            localStorage.clear();
            sessionStorage.clear();
          });
          await guest.goto(h.target.appOrigin + item.destination, {
            waitUntil: "domcontentloaded",
          });
          const link = guest
            .locator("main")
            .getByRole("link", { name: /^(로그인|로그인 후 확인)$/ });
          await expect(link).toHaveCount(1);
          const href = await link.getAttribute("href");
          ensure(
            new URL(href, h.target.appOrigin).searchParams.get("redirectTo") === item.destination,
            "LOGIN_LINK_LOST_DESTINATION",
          );
          await link.click();
          await guest.waitForURL((url) => url.pathname === "/login");
          const actor = await guest.evaluate(async (session) => {
            const { supabase } = await import("/src/integrations/supabase/client.ts");
            const result = await supabase.auth.setSession(session);
            if (result.error) return null;
            const verified = await supabase.auth.getUser();
            return verified.error ? null : verified.data.user?.id;
          }, tokens);
          ensure(actor === h.actorId("customer_a"), "REAL_AUTH_TRANSFER_IDENTITY_MISMATCH");
          const expected = new URL(item.destination, h.target.appOrigin);
          await guest.waitForURL(
            (url) =>
              url.pathname === expected.pathname &&
              url.searchParams.get("recordId") === expected.searchParams.get("recordId"),
          );
          proof.loginReturns.push({
            ...item,
            anonymousLinkVerified: true,
            realAuthIdentityVerified: true,
            destinationPreserved: true,
            savedContentsClaimed: false,
          });
        },
      );
    }
    await step(
      "navigation_invalid_return_destinations_stay_in_application",
      "customer_a",
      async () => {
        for (const destination of [
          "//untrusted.invalid",
          "/play/unknown",
          "/play/../fortune",
          "/play/%2e%2e/fortune",
        ]) {
          const page = await visit(
            "customer_a",
            "/login?redirectTo=" + encodeURIComponent(destination),
          );
          await page.waitForURL(
            (url) => url.origin === h.target.appOrigin && url.pathname === "/mypage",
          );
        }
        proof.invalidReturnsRejected = 4;
      },
    );
  } finally {
    await step("navigation_business_records_remain_unchanged", "customer_a", async () => {
      const after = await snapshot();
      ensure(digest(before) === digest(after), "READ_ONLY_NAVIGATION_CHANGED_RECORDS");
      proof.recordSnapshotsEqual = true;
      proof.applicationWritesObserved = 0;
    });
  }
}

export async function main(configPath) {
  let h;
  try {
    h = await createHarness({ configPath, label: "navigation-returns", minimumSql: 134 });
    await h.ready();
    await runNavigationReturns(h);
  } catch (error) {
    if (h)
      await h.step("navigation_unexpected", "customer_a", async () => {
        throw error;
      });
    else {
      console.log(
        JSON.stringify({
          status: "NOT_RUN",
          code: error.safeCode ?? "HARNESS_PREFLIGHT_FAILED",
          secretsPrinted: false,
        }),
      );
      return false;
    }
  } finally {
    if (h) await h.finish();
  }
  return h?.proof.status === "PASS";
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  process.exitCode = (await main(process.argv[process.argv.indexOf("--config") + 1])) ? 0 : 1;
}
