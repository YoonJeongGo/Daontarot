import { readPrivateJson } from "./isolated-harness.mjs";
import { randomUUID } from "node:crypto";

export async function verifyLocalEmailFailure(h, page, role) {
  const before = page.url();
  h.ensure(
    new URL(before).origin === h.target.appOrigin && new URL(before).pathname === "/login",
    "OWNED_LOGIN_PAGE_REQUIRED",
  );
  const actor = readPrivateJson(h.config.accountsFile).accounts[role];
  h.ensure(
    actor.userId === h.actorId(role) && actor.email.endsWith(".invalid"),
    "SYNTHETIC_ACCOUNT_REQUIRED",
  );
  await page.getByRole("button", { name: "이메일로 로그인", exact: true }).click();
  const form = page.getByRole("form", { name: "이메일 로그인", exact: true });
  if (await form.getByRole("button", { name: "이전 · 이메일 수정", exact: true }).isVisible())
    await form.getByRole("button", { name: "이전 · 이메일 수정", exact: true }).click();
  await form.getByLabel("이메일", { exact: true }).fill(actor.email);
  await form.getByRole("button", { name: "다음", exact: true }).click();
  await form
    .getByLabel("비밀번호", { exact: true })
    .fill("invalid-synthetic-attempt-" + randomUUID());
  const responsePromise = page.waitForResponse(
    (r) =>
      new URL(r.url()).origin === h.target.apiUrl &&
      new URL(r.url()).pathname === "/auth/v1/token" &&
      r.request().method() === "POST",
  );
  const [response] = await Promise.all([
    responsePromise,
    form.getByRole("button", { name: "이메일 로그인", exact: true }).click(),
  ]);
  const result = await response.json();
  h.proof.localAuthNegativeResponse = {
    httpStatus: response.status(),
    fields: Object.keys(result),
    errorCode: typeof result.error_code === "string" ? result.error_code : null,
    code: typeof result.code === "number" || typeof result.code === "string" ? result.code : null,
    knownGenericMessage: ["Invalid login credentials", "invalid_credentials"].includes(result.msg)
      ? result.msg
      : null,
  };
  h.ensure(
    response.status() === 400 && result.code === "invalid_credentials",
    "EXACT_LOCAL_AUTH_BAD_PASSWORD_REQUIRED",
  );
  await h
    .expect(form.getByRole("alert"))
    .toHaveText("로그인하지 못했어요. 이메일과 비밀번호를 확인해 주세요.");
  await h.expect(form.getByRole("alert")).toBeFocused();
  await h.expect(form.getByLabel("비밀번호", { exact: true })).toHaveValue("");
  await h.expect(form.getByLabel("이메일", { exact: true })).toHaveValue(actor.email);
  h.ensure(page.url() === before, "FAILED_LOGIN_CHANGED_DESTINATION");
  const sessionAbsent = await page.evaluate(async () => {
    const { supabase } = await import("/src/integrations/supabase/client.ts");
    return !(await supabase.auth.getSession()).data.session;
  });
  h.ensure(sessionAbsent, "FAILED_LOGIN_CREATED_SESSION");
  h.proof.expectedLocalAuthFailures = (h.proof.expectedLocalAuthFailures ?? 0) + 1;
}

// Test-only driver for the product's existing-account email form and actual
// local Auth server. It never injects a session or substitutes a fake user.
// Credentials remain in memory and are never returned in the proof.
export async function localLoginAtReturn(h, page, role) {
  h.ensure(new URL(page.url()).origin === h.target.appOrigin, "OWNED_LOCAL_PAGE_REQUIRED");
  h.ensure(new URL(page.url()).pathname === "/login", "LOGIN_RETURN_PAGE_REQUIRED");
  const credentials = readPrivateJson(h.config.accountsFile);
  const actor = credentials.accounts[role];
  h.ensure(
    credentials.projectId === h.target.projectId &&
      actor?.email.endsWith(".invalid") &&
      actor.userId === h.actorId(role),
    "OWNED_LOCAL_AUTH_ACCOUNT_REQUIRED",
  );
  await h
    .expect(page.getByRole("button", { name: "카카오로 시작하기", exact: true }))
    .toBeVisible();
  await page.waitForFunction(() => {
    const el = document.querySelector('button[aria-label="카카오로 시작하기"]');
    const key = el && Object.keys(el).find((k) => k.startsWith("__reactProps$"));
    return key && typeof el[key].onClick === "function";
  });
  const form = page.getByRole("form", { name: "이메일 로그인", exact: true });
  if (!(await form.isVisible()))
    await page.getByRole("button", { name: "이메일로 로그인", exact: true }).click();
  if (await form.getByRole("button", { name: "이전 · 이메일 수정", exact: true }).isVisible())
    await form.getByRole("button", { name: "이전 · 이메일 수정", exact: true }).click();
  await form.getByLabel("이메일", { exact: true }).fill(actor.email);
  await form.getByRole("button", { name: "다음", exact: true }).click();
  await form.getByLabel("비밀번호", { exact: true }).fill(actor.password);
  const authResponse = page.waitForResponse(
    (r) =>
      new URL(r.url()).origin === h.target.apiUrl &&
      new URL(r.url()).pathname === "/auth/v1/token" &&
      r.request().method() === "POST",
  );
  const [response] = await Promise.all([
    authResponse,
    form.getByRole("button", { name: "이메일 로그인", exact: true }).click(),
  ]);
  h.ensure(response.ok(), "REAL_LOCAL_AUTH_RETURN_FAILED");
  const result = await response.json();
  const checkedUserId = await page.evaluate(async () => {
    const { supabase } = await import("/src/integrations/supabase/client.ts");
    const checked = await supabase.auth.getUser();
    return checked.error ? null : checked.data.user?.id;
  });
  h.ensure(
    result.user?.id === actor.userId && checkedUserId === actor.userId,
    "REAL_LOCAL_AUTH_RETURN_IDENTITY_REQUIRED",
  );
  h.proof.actualAuthLogins++;
  h.proof.browserAuthTransitions ??= [];
  h.proof.browserAuthTransitions.push({
    from: "anonymous",
    to: role,
    method: "PRODUCT_EMAIL_LOGIN_FORM",
    checkedAt: new Date().toISOString(),
  });
  h.proof.freshIdentityChecks.push({
    role,
    purpose: "login-return-local-auth",
    matched: true,
    checkedAt: new Date().toISOString(),
  });
}

export async function localLogoutPage(h, page) {
  h.ensure(new URL(page.url()).origin === h.target.appOrigin, "OWNED_LOCAL_PAGE_REQUIRED");
  const result = await page.evaluate(async () => {
    const { supabase } = await import("/src/integrations/supabase/client.ts");
    const { error } = await supabase.auth.signOut({ scope: "local" });
    const checked = await supabase.auth.getSession();
    return !error && !checked.error && checked.data.session === null;
  });
  h.ensure(result, "OWNED_LOCAL_SESSION_SIGNOUT_FAILED");
  h.proof.browserAuthTransitions ??= [];
  h.proof.browserAuthTransitions.push({
    to: "anonymous",
    method: "LOCAL_SESSION_SIGNOUT",
    checkedAt: new Date().toISOString(),
  });
}
