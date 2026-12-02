import { test } from "node:test";
import assert from "node:assert/strict";
import { loopbackOrigin, validateTarget } from "./isolated-harness.mjs";
const target = () => ({
  runtimeKind: "official-supabase-compose",
  endpointIdentityApproved: true,
  identityVerified: true,
  disposable: true,
  externalServicesDisabled: true,
  publishedBindingsVerifiedLoopback: true,
  projectId: "local-test",
  host: "127.0.0.1",
  port: 55432,
  apiUrl: "http://127.0.0.1:55431",
  appOrigin: "http://127.0.0.1:8080",
  expectedSystemIdentifier: "123456789",
  containerId: "a".repeat(64),
  containerName: "local-db",
});
test("only plain loopback origins are accepted", () => {
  assert.equal(loopbackOrigin("http://127.0.0.1:55431"), true);
  for (const value of [
    "https://remote.example",
    "http://0.0.0.0:55431",
    "http://localhost:55431",
    "http://127.0.0.1:55431/path",
    "http://127.0.0.1:55431?x=1",
    "http://127.0.0.1:55431#x",
    "http://actor@127.0.0.1:55431",
  ])
    assert.equal(loopbackOrigin(value), false);
});
test("target requires pinned DB and explicit isolated boundaries", () => {
  assert.doesNotThrow(() => validateTarget(target()));
  for (const field of [
    "endpointIdentityApproved",
    "identityVerified",
    "disposable",
    "externalServicesDisabled",
    "publishedBindingsVerifiedLoopback",
  ])
    assert.throws(
      () => validateTarget({ ...target(), [field]: false }),
      /ISOLATED_BOUNDARY_REQUIRED/,
    );
  assert.throws(
    () => validateTarget({ ...target(), containerId: "unverified" }),
    /PINNED_DATABASE_REQUIRED/,
  );
  assert.throws(
    () => validateTarget({ ...target(), host: "db.remote.example" }),
    /LOCAL_DB_REQUIRED/,
  );
  assert.throws(
    () => validateTarget({ ...target(), runtimeKind: "fixture" }),
    /OFFICIAL_COMPOSE_REQUIRED/,
  );
});
