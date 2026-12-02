import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { randomInt } from "node:crypto";
import { execFileSync } from "node:child_process";
import { app, createHarness, dependencies, digest, readPrivateJson } from "./isolated-harness.mjs";
import { restrictAndCheckFile } from "./bootstrap-media.mjs";

// This is real local Auth/RPC/REST plus the actual callback implementation.
// Only the two remote provider HTTP responses are synthetic fixtures. No remote
// Kakao login, consent, account or provider token is exercised or claimed.
export async function runKakaoProfiles(h) {
  const { ensure, expect } = h;
  const externalPath = (file, exists = true) => {
    ensure(typeof file === "string" && path.isAbsolute(file), "PRIVATE_ABSOLUTE_PATH_REQUIRED");
    const resolved = exists
      ? fs.realpathSync(file)
      : path.join(fs.realpathSync(path.dirname(file)), path.basename(file));
    const relative = path.relative(app, resolved);
    ensure(
      path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep),
      "PRIVATE_PATH_INSIDE_SOURCE",
    );
    return resolved;
  };
  const fixtureFile = externalPath(
    h.config.kakaoProfileReceiptFile ??
      path.join(h.config.outputDirectory, "kakao-profile-owned-fixture.json"),
    false,
  );
  const resumed = fs.existsSync(fixtureFile);
  const fixture = resumed
    ? readPrivateJson(fixtureFile)
    : {
        schemaVersion: 1,
        projectId: h.target.projectId,
        apiUrl: h.target.apiUrl,
        syntheticOnly: true,
        marker: "SYNTHETIC_KAKAO_PROFILE_" + h.runId,
        providerId: String(Date.now()) + String(randomInt(100000, 1000000)),
        userId: null,
        avatarPaths: [],
        raceCompleted: false,
      };
  ensure(
    fixture.schemaVersion === 1 &&
      fixture.syntheticOnly === true &&
      fixture.projectId === h.target.projectId &&
      fixture.apiUrl === h.target.apiUrl &&
      /^SYNTHETIC_KAKAO_PROFILE_/.test(fixture.marker) &&
      /^[1-9][0-9]{18}$/.test(fixture.providerId),
    "EXACT_SYNTHETIC_FIXTURE_REQUIRED",
  );
  const saveFixture = () => {
    fs.writeFileSync(fixtureFile, JSON.stringify(fixture, null, 2) + "\n", { mode: 0o600 });
    if (process.platform === "win32") {
      // Restrict this owned test file's DACL without requesting owner reassignment.
      const sid = execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
        ],
        { encoding: "utf8", windowsHide: true },
      ).trim();
      ensure(/^S-1-(?:\d+-)+\d+$/.test(sid), "CURRENT_USER_SID_REQUIRED");
      execFileSync("icacls.exe", [fixtureFile, "/inheritance:r", "/grant:r", `*${sid}:(F)`], {
        stdio: "pipe",
        windowsHide: true,
      });
    }
    restrictAndCheckFile(fixtureFile, false);
  };
  saveFixture();
  const keyFile = externalPath(h.target.serviceRoleKeyFile);
  const serviceKey = fs.readFileSync(keyFile, "utf8").trim();
  const publishableKey = readPrivateJson(h.config.accountsFile).publishableKey;
  ensure(
    JSON.parse(Buffer.from(serviceKey.split(".")[1], "base64url").toString()).role ===
      "service_role",
    "EXACT_LOCAL_SERVICE_KEY_REQUIRED",
  );
  const originalProfiles = await h.handle
    .sql`SELECT user_id,to_jsonb(p) body FROM public.profiles p WHERE user_id IS DISTINCT FROM ${fixture.userId}::uuid ORDER BY user_id`;
  const originalAuth = await h.handle
    .sql`SELECT id,email,raw_app_meta_data,raw_user_meta_data FROM auth.users WHERE id IS DISTINCT FROM ${fixture.userId}::uuid ORDER BY id`;
  const guardBefore = (
    await h.handle
      .sql`SELECT pg_get_functiondef('private.media_guard_profile_avatar()'::regprocedure) definition`
  )[0].definition;
  const policiesBefore = await h.handle
    .sql`SELECT * FROM pg_policies WHERE schemaname='storage' ORDER BY tablename,policyname`;
  const originalProfileHash = digest(originalProfiles),
    originalAuthHash = digest(originalAuth);
  const proof = (h.proof.kakaoProfile = {
    providerBoundary: "TWO_SYNTHETIC_HTTP_RESPONSES_ONLY",
    actualKakaoOAuth: "NOT_RUN",
    externalKakaoCalls: 0,
    actualLocalAuth: true,
    actualLocalRpcAndRest: true,
    databaseMocks: 0,
    fixtureResumed: resumed,
    newAccountsThisRun: 0,
    maximumNewAccounts: 1,
    actualMagicLinkSessions: 0,
    providerFixtureResponses: 0,
    callbackExecutions: 0,
    normalPhotoUploadsThisRun: 0,
    localRequests: {},
    cases: [],
    legacyExternalPhotoBranch: "NOT_RUN_ACTUAL_NO_BYPASS_FIXTURE",
    originalProfilesHashBefore: originalProfileHash,
  });
  let providerPhoto, browser, session, raceHook;
  const realFetch = globalThis.fetch;
  const oldEnv = Object.fromEntries(
    ["KAKAO_OAUTH_ORIGIN", "KAKAO_REST_API_KEY", "KAKAO_CLIENT_SECRET", "SUPABASE_URL"].map((k) => [
      k,
      process.env[k],
    ]),
  );
  const adminSymbol = Symbol.for("daon.e2e.kakao.real-local-admin");
  const previousAdmin = globalThis[adminSymbol];
  const guardedFetch = async (input, init) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    const method = String(
      init?.method ?? (input instanceof Request ? input.method : "GET"),
    ).toUpperCase();
    if (url.href === "https://kauth.kakao.com/oauth/token") {
      ensure(method === "POST", "PROVIDER_FIXTURE_METHOD");
      proof.providerFixtureResponses++;
      return Response.json({ access_token: "SYNTHETIC_PROVIDER_BOUNDARY_ONLY" });
    }
    if (url.href === "https://kapi.kakao.com/v2/user/me") {
      ensure(method === "GET", "PROVIDER_FIXTURE_METHOD");
      proof.providerFixtureResponses++;
      return Response.json({
        id: fixture.providerId,
        kakao_account: {
          profile: {
            nickname: "합성 카카오 사진 검사",
            ...(providerPhoto === undefined ? {} : { profile_image_url: providerPhoto }),
          },
        },
      });
    }
    ensure(
      url.origin === h.target.apiUrl && url.hostname === "127.0.0.1",
      "NONLOCAL_CALLBACK_FETCH_FORBIDDEN",
    );
    const createAccount = method === "POST" && url.pathname === "/auth/v1/admin/users";
    if (createAccount) {
      ensure(
        !fixture.userId && proof.newAccountsThisRun === 0,
        "SECOND_SYNTHETIC_ACCOUNT_FORBIDDEN",
      );
      const body = JSON.parse(
        typeof init?.body === "string" ? init.body : await input.clone().text(),
      );
      ensure(
        body.email === `kakao_${fixture.providerId}@users.invalid` &&
          body.app_metadata?.kakao_id === fixture.providerId,
        "OWNED_ACCOUNT_CREATION_ONLY",
      );
    }
    if (method === "PATCH" && url.pathname === "/rest/v1/profiles") {
      const body = JSON.parse(
        typeof init?.body === "string" ? init.body : await input.clone().text(),
      );
      ensure(
        fixture.userId &&
          url.searchParams.get("user_id") === "eq." + fixture.userId &&
          !Object.hasOwn(body, "avatar_url"),
        "CALLBACK_MUST_OMIT_AVATAR_COLUMN",
      );
      proof.callbackProfileColumns = Object.keys(body).sort();
    }
    const response = await realFetch(input, { ...init, redirect: "error" });
    h.proof.localApiRequests++;
    const key =
      method +
      " " +
      (url.pathname.startsWith("/auth/v1/admin/users/")
        ? "/auth/v1/admin/users/<owned>"
        : url.pathname);
    proof.localRequests[key] = (proof.localRequests[key] ?? 0) + 1;
    if (createAccount && response.ok) {
      const data = await response.clone().json();
      const user = data.user ?? data;
      ensure(
        user.id && user.email === `kakao_${fixture.providerId}@users.invalid`,
        "CREATED_ACCOUNT_IDENTITY_REQUIRED",
      );
      fixture.userId = user.id;
      proof.newAccountsThisRun++;
      saveFixture();
    }
    if (
      raceHook &&
      method === "GET" &&
      url.pathname === "/auth/v1/admin/users/" + fixture.userId &&
      response.ok
    ) {
      const run = raceHook;
      raceHook = null;
      await run();
    }
    return response;
  };
  const profile = async () =>
    (
      await h.handle
        .sql`SELECT user_id,kakao_id,avatar_url FROM public.profiles WHERE user_id=${fixture.userId}`
    )[0];
  async function fresh() {
    ensure(session?.token && fixture.userId, "REAL_OWNED_SESSION_REQUIRED");
    const response = await guardedFetch(h.target.apiUrl + "/auth/v1/user", {
      headers: { apikey: publishableKey, authorization: "Bearer " + session.token },
    });
    ensure(
      response.ok && (await response.json()).id === fixture.userId,
      "FRESH_REAL_AUTH_IDENTITY_REQUIRED",
    );
  }
  async function decodedPhoto() {
    await expect(session.page.getByRole("img", { name: "프로필", exact: true })).toBeVisible();
    await expect
      .poll(() =>
        session.page
          .getByRole("img", { name: "프로필", exact: true })
          .evaluate((img) => img.complete && img.naturalWidth > 0),
      )
      .toBe(true);
  }
  async function uploadPhoto(tag) {
    await fresh();
    await session.page.goto(h.target.appOrigin + "/mypage", { waitUntil: "domcontentloaded" });
    await expect(
      session.page.getByRole("button", { name: "프로필 사진 변경", exact: true }),
    ).toBeEnabled();
    const old = (await profile()).avatar_url;
    const bytes = await dependencies("sharp")({
      create: {
        width: 72,
        height: 48,
        channels: 3,
        background: tag === "race" ? "#17874c" : "#2b5bc2",
      },
    })
      .png()
      .toBuffer();
    await session.page
      .locator("input[type=file]")
      .setInputFiles({ name: `synthetic-kakao-${tag}.png`, mimeType: "image/png", buffer: bytes });
    await expect.poll(async () => (await profile()).avatar_url, { timeout: 30000 }).not.toBe(old);
    const saved = (await profile()).avatar_url;
    ensure(saved?.startsWith(fixture.userId + "/avatar-"), "NORMAL_UI_OWNED_AVATAR_REQUIRED");
    await decodedPhoto();
    const [grant] = await h.handle
      .sql`SELECT g.consumed_at,g.verified_at,g.sha256,g.byte_size,o.id object_id FROM private.media_upload_grants g JOIN storage.objects o ON o.bucket_id=g.bucket_id AND o.name=g.object_path WHERE g.owner_id=${fixture.userId} AND g.object_path=${saved} AND g.purpose='avatar'`;
    ensure(
      grant?.object_id && grant.consumed_at && grant.verified_at,
      "ACTUAL_VERIFIED_STORED_PHOTO_REQUIRED",
    );
    fixture.avatarPaths.push(saved);
    fixture.currentAvatar = saved;
    proof.normalPhotoUploadsThisRun++;
    saveFixture();
    return saved;
  }
  let callback;
  async function authenticate(name, photo) {
    providerPhoto = photo;
    const start = await callback.handleKakaoStart(
      new Request(h.target.appOrigin + "/api/public/auth/kakao/start?redirectTo=%2Fmypage"),
    );
    ensure(start.status === 302, "ACTUAL_START_REDIRECT_REQUIRED");
    const providerLocation = new URL(start.headers.get("location"));
    ensure(
      providerLocation.origin === "https://kauth.kakao.com" &&
        providerLocation.searchParams.get("state"),
      "SYNTHETIC_PROVIDER_STATE_REQUIRED",
    );
    const cookie = start.headers.get("set-cookie")?.split(";")[0];
    ensure(cookie, "ACTUAL_BROWSER_BINDING_REQUIRED");
    const result = await callback.handleKakaoCallback(
      new Request(
        h.target.appOrigin +
          "/api/public/auth/kakao/callback?code=synthetic-local-code&state=" +
          providerLocation.searchParams.get("state"),
        { headers: { cookie } },
      ),
    );
    proof.callbackExecutions++;
    const location = new URL(result.headers.get("location"), h.target.appOrigin);
    ensure(
      result.status === 302 &&
        location.origin === h.target.apiUrl &&
        location.pathname === "/auth/v1/verify",
      "ACTUAL_CALLBACK_MAGICLINK_REQUIRED",
    );
    const context = await browser.newContext({
      viewport: { width: 1365, height: 900 },
      locale: "ko-KR",
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    await context.route("**/*", (route) => {
      const u = new URL(route.request().url());
      if (![h.target.appOrigin, h.target.apiUrl].includes(u.origin)) {
        h.proof.networkBlocked.push({
          role: "owned_new_kakao",
          type: route.request().resourceType(),
        });
        return route.abort();
      }
      return route.continue();
    });
    await context.routeWebSocket("**/*", (socket) => {
      const u = new URL(socket.url());
      if (u.protocol === "ws:") u.protocol = "http:";
      return [h.target.appOrigin, h.target.apiUrl].includes(u.origin)
        ? socket.connectToServer()
        : socket.close();
    });
    context.on("response", (response) => {
      const u = new URL(response.url());
      if (u.origin === h.target.appOrigin && u.pathname.startsWith("/_server"))
        h.proof.applicationRequests++;
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.on("pageerror", () =>
      h.proof.pageErrors.push({ role: "owned_new_kakao", type: "PAGE_ERROR" }),
    );
    await page.goto(location.href, { waitUntil: "domcontentloaded" });
    await page.waitForURL((u) => u.origin === h.target.appOrigin && u.pathname === "/mypage");
    await expect
      .poll(async () =>
        page.evaluate(
          (uid) =>
            Object.keys(localStorage).some((k) => {
              try {
                const x = JSON.parse(localStorage.getItem(k));
                return x?.user?.id === uid && !!x.access_token;
              } catch {
                return false;
              }
            }),
          fixture.userId,
        ),
      )
      .toBe(true);
    const token = await page.evaluate((uid) => {
      for (const k of Object.keys(localStorage)) {
        try {
          const x = JSON.parse(localStorage.getItem(k));
          if (x?.user?.id === uid && x.access_token) return x.access_token;
        } catch {
          /* unrelated key */
        }
      }
      return null;
    }, fixture.userId);
    const prior = session;
    session = { context, page, token };
    await prior?.context.close();
    await fresh();
    h.proof.actualAuthLogins++;
    proof.actualMagicLinkSessions++;
    const row = await profile();
    ensure(
      row?.user_id === fixture.userId && row.kakao_id === fixture.providerId,
      "SAME_LOCAL_ACCOUNT_BOUND_REQUIRED",
    );
    proof.cases.push({ name, sameUserId: true, browserSessionFromActualMagicLink: true });
    return row;
  }
  try {
    globalThis.fetch = guardedFetch;
    globalThis[adminSymbol] = dependencies("@supabase/supabase-js").createClient(
      h.target.apiUrl,
      serviceKey,
      {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        global: { fetch: guardedFetch },
      },
    );
    Object.assign(process.env, {
      KAKAO_OAUTH_ORIGIN: h.target.appOrigin,
      KAKAO_REST_API_KEY: "synthetic-local-provider-client",
      KAKAO_CLIENT_SECRET: "synthetic-local-provider-secret",
      SUPABASE_URL: h.target.apiUrl,
    });
    const output = await dependencies("esbuild").build({
      entryPoints: [path.join(app, "src/server/kakao-oauth.server.ts")],
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
      plugins: [
        {
          name: "actual-local-auth-boundary",
          setup(build) {
            build.onResolve({ filter: /^@\/integrations\/supabase\/client\.server$/ }, () => ({
              path: "actual-local-admin",
              namespace: "actual-local-admin",
            }));
            build.onLoad({ filter: /.*/, namespace: "actual-local-admin" }, () => ({
              contents:
                'export const supabaseAdmin = globalThis[Symbol.for("daon.e2e.kakao.real-local-admin")];',
              loader: "js",
            }));
            build.onResolve({ filter: /^@\// }, (args) => ({
              path: path.join(app, "src", args.path.slice(2) + ".ts"),
            }));
          },
        },
      ],
    });
    const compiled = path.join(h.config.outputDirectory, `kakao-actual-callback-${h.runId}.mjs`);
    fs.writeFileSync(compiled, output.outputFiles[0].contents, { mode: 0o600 });
    callback = await import(pathToFileURL(compiled).href);
    const env = {};
    for (const [k, v] of Object.entries(process.env))
      if (
        /^(path|pathext|systemroot|windir|comspec|os|userprofile|localappdata|appdata|programfiles|programfiles\(x86\)|programdata|temp|tmp|tmpdir)$/i.test(
          k,
        )
      )
        env[k] = v;
    browser = await dependencies("playwright").chromium.launch({
      executablePath: h.config.browserExecutable,
      headless: true,
      env,
    });
    let successful = false;
    await h.step(
      "actual_callback_first_or_same_owned_account_and_local_auth",
      "anonymous",
      async () => {
        const row = await authenticate(
          resumed ? "resume_owned_account" : "first_new_account",
          "https://images.example.invalid/provider-first.png",
        );
        if (!fixture.avatarPaths.length)
          ensure(row.avatar_url === null, "NEW_ACCOUNT_MUST_NOT_IMPORT_PROVIDER_PHOTO");
        else ensure(row.avatar_url === fixture.currentAvatar, "RESUMED_OWNED_PHOTO_PRESERVED");
        successful = true;
      },
    );
    ensure(successful, "FIRST_ACTUAL_CALLBACK_PREREQUISITE");
    successful = false;
    await h.step(
      "owned_new_account_normal_photo_upload_actual_application",
      "anonymous",
      async () => {
        if (!fixture.avatarPaths.length) await uploadPhoto("initial");
        else {
          ensure(
            (await profile()).avatar_url === fixture.currentAvatar,
            "EXACT_PRIOR_PHOTO_REQUIRED",
          );
          await decodedPhoto();
          proof.uploadPreviouslyVerifiedNotRerun = true;
        }
        successful = true;
      },
    );
    ensure(successful, "NORMAL_PHOTO_PREREQUISITE");
    for (const [name, photo] of [
      ["provider_photo_changed", "https://images.example.invalid/provider-changed.png"],
      ["provider_photo_unchanged", "https://images.example.invalid/provider-changed.png"],
      ["provider_photo_missing", undefined],
      ["provider_photo_invalid", "javascript:invalid-photo"],
    ]) {
      successful = false;
      await h.step("actual_callback_" + name + "_preserves_custom_photo", "anonymous", async () => {
        const previous = (await profile()).avatar_url;
        const row = await authenticate(name, photo);
        ensure(
          row.avatar_url === previous && row.avatar_url === fixture.currentAvatar,
          "CUSTOM_PHOTO_CHANGED_BY_CALLBACK",
        );
        await decodedPhoto();
        await session.page.reload({ waitUntil: "domcontentloaded" });
        await decodedPhoto();
        await fresh();
        successful = true;
      });
      ensure(successful, "RELOGIN_PHOTO_PRESERVATION_PREREQUISITE");
    }
    await h.step(
      "actual_callback_identity_lookup_then_normal_photo_upload_race",
      "anonymous",
      async () => {
        if (fixture.raceCompleted) {
          proof.racePreviouslyVerifiedNotRerun = true;
          ensure(
            (await profile()).avatar_url === fixture.currentAvatar,
            "PRIOR_RACE_PHOTO_PRESERVED",
          );
          return;
        }
        const before = (await profile()).avatar_url;
        let raced = null;
        raceHook = async () => {
          raced = await uploadPhoto("race");
        };
        const row = await authenticate(
          "concurrent_normal_photo_after_real_identity_lookup",
          "https://images.example.invalid/provider-race.png",
        );
        ensure(
          raced && raced !== before && row.avatar_url === raced && !raceHook,
          "ACTUAL_UPLOAD_RACE_NOT_PRESERVED",
        );
        await decodedPhoto();
        fixture.raceCompleted = true;
        saveFixture();
        proof.race = {
          identityLookupReal: true,
          uploadThroughApplication: true,
          directDatabaseWrites: 0,
          uploadedPhotoSurvivedCallbackUpdate: true,
        };
      },
    );
  } finally {
    raceHook = null;
    await browser?.close();
    globalThis.fetch = realFetch;
    if (previousAdmin === undefined) delete globalThis[adminSymbol];
    else globalThis[adminSymbol] = previousAdmin;
    for (const [k, v] of Object.entries(oldEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await h.step("preexisting_auth_profiles_and_media_guards_unchanged", "anonymous", async () => {
      const profiles = await h.handle
        .sql`SELECT user_id,to_jsonb(p) body FROM public.profiles p WHERE user_id IS DISTINCT FROM ${fixture.userId}::uuid ORDER BY user_id`;
      const users = await h.handle
        .sql`SELECT id,email,raw_app_meta_data,raw_user_meta_data FROM auth.users WHERE id IS DISTINCT FROM ${fixture.userId}::uuid ORDER BY id`;
      const guard = (
        await h.handle
          .sql`SELECT pg_get_functiondef('private.media_guard_profile_avatar()'::regprocedure) definition`
      )[0].definition;
      const policies = await h.handle
        .sql`SELECT * FROM pg_policies WHERE schemaname='storage' ORDER BY tablename,policyname`;
      ensure(
        digest(profiles) === originalProfileHash &&
          digest(users) === originalAuthHash &&
          guard === guardBefore &&
          digest(policies) === digest(policiesBefore),
        "PREEXISTING_DATA_OR_GUARD_CHANGED",
      );
      proof.originalProfilesHashAfter = digest(profiles);
      proof.originalAuthCustomDataUnchanged = true;
      proof.mediaGuardAndPoliciesUnchanged = true;
      proof.ownedFixtureRetained = true;
      proof.realExternalKakaoOAuth = "NOT_RUN";
    });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    const i = process.argv.indexOf("--config");
    h = await createHarness({
      configPath: process.argv[i + 1],
      label: "kakao-profile",
      minimumSql: 130,
      launchBrowser: false,
    });
    await runKakaoProfiles(h);
  } catch (error) {
    if (h)
      await h.step("kakao_profile_unexpected", "anonymous", async () => {
        throw error;
      });
    else {
      console.log(
        JSON.stringify({
          status: "NOT_RUN",
          code: error.safeCode ?? error.code ?? "PREFLIGHT_FAILED",
          secretsPrinted: false,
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
