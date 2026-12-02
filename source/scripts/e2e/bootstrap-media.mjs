// Explicit local-only setup. No Auth login, browser, application startup or key output.
import fs from "node:fs";
import path from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  app,
  dependencies,
  digest,
  ensure,
  readJson,
  validateTarget,
} from "./isolated-harness.mjs";

const outsideSource = (file) => {
  ensure(typeof file === "string" && path.isAbsolute(file), "ABSOLUTE_PRIVATE_FILE_REQUIRED");
  const resolved = fs.existsSync(file)
    ? fs.realpathSync(file)
    : path.join(fs.realpathSync(path.dirname(file)), path.basename(file));
  const relative = path.relative(app, resolved);
  ensure(
    path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep),
    "PRIVATE_FILE_INSIDE_SOURCE",
  );
  ensure(!fs.existsSync(file) || !fs.lstatSync(file).isSymbolicLink(), "PRIVATE_SYMLINK_FORBIDDEN");
  return resolved;
};
export function validateMediaKeyFile(value, target) {
  ensure(
    value?.schemaVersion === 1 &&
      value.syntheticOnly === true &&
      value.scope === "local-media-attestation" &&
      value.projectId === target.projectId &&
      value.apiUrl === target.apiUrl &&
      typeof value.keyHex === "string" &&
      /^[0-9a-f]{64}$/.test(value.keyHex),
    "MEDIA_KEY_FILE_TARGET_MISMATCH",
  );
}
export function restrictAndCheckFile(file, create) {
  if (process.platform === "win32") {
    const literal = "'" + file.replaceAll("'", "''") + "'";
    // .NET Framework ACL APIs avoid depending on PowerShell module auto-loading.
    const body = `$ErrorActionPreference='Stop';$p=${literal};$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User;${create ? "$acl=New-Object System.Security.AccessControl.FileSecurity;$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false);$rule=New-Object System.Security.AccessControl.FileSystemAccessRule($sid,'FullControl','Allow');$acl.AddAccessRule($rule);[System.IO.File]::SetAccessControl($p,$acl);" : ""}$actual=[System.IO.File]::GetAccessControl($p);$entries=@($actual.Access);$ok=$actual.AreAccessRulesProtected -and $entries.Count -eq 1 -and $entries[0].IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value -eq $sid.Value -and $entries[0].AccessControlType -eq 'Allow' -and -not $entries[0].IsInherited;[Console]::Write($(if($ok){'OWNER_ONLY'}else{'INVALID'}));`;
    const output = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(body, "utf16le").toString("base64"),
      ],
      { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"], timeout: 20000 },
    );
    ensure(output.trim() === "OWNER_ONLY", "MEDIA_FILE_ACL_NOT_PRIVATE");
  } else {
    if (create) fs.chmodSync(file, 0o600);
    const stat = fs.statSync(file);
    ensure(
      (stat.mode & 0o077) === 0 && stat.uid === process.getuid(),
      "MEDIA_FILE_MODE_NOT_PRIVATE",
    );
  }
}
export async function bootstrapMedia(configPath) {
  const config = readJson(outsideSource(configPath));
  ensure(
    config.schemaVersion === 1 &&
      config.syntheticOnly === true &&
      config.allowLocalWrites === true &&
      config.mediaApproval === true,
    "EXPLICIT_LOCAL_MEDIA_APPROVAL_REQUIRED",
  );
  const target = readJson(outsideSource(config.targetFile));
  validateTarget(target);
  ensure(
    target.projectId === config.expectedProjectId &&
      target.expectedSystemIdentifier === config.expectedSystemIdentifier,
    "CONFIG_TARGET_MISMATCH",
  );
  ensure(
    digest(fs.readFileSync(outsideSource(target.composeConfigProofFile))) ===
      target.composeConfigProofSha256,
    "COMPOSE_PROOF_CHANGED",
  );
  const keyFile = outsideSource(config.mediaKeyFile);
  const outputDirectory = outsideSource(config.outputDirectory);
  ensure(fs.statSync(outputDirectory).isDirectory(), "EXISTING_OUTPUT_DIRECTORY_REQUIRED");
  ensure(
    (path.isAbsolute(config.dockerExecutable) &&
      ["npipe:////./pipe/dockerDesktopLinuxEngine"].includes(config.dockerHost)) ||
      (path.isAbsolute(config.dockerExecutable) && /^unix:\/\/\/[^\s]+$/.test(config.dockerHost)),
    "EXPLICIT_LOCAL_DOCKER_REQUIRED",
  );
  const docker = (args) =>
    execFileSync(config.dockerExecutable, ["--host", config.dockerHost, ...args], {
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 20000,
    });
  const ids = docker([
    "ps",
    "--all",
    "--filter",
    `label=com.docker.compose.project=${target.projectId}`,
    "--format",
    "{{.ID}}",
  ])
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);
  ensure(ids.length === 10, "EXPECTED_TEN_ISOLATED_CONTAINERS");
  let pinned = false;
  const ports = [];
  for (const id of ids) {
    const [fullId, name, state, labels, bindings] = JSON.parse(
      docker([
        "inspect",
        "--format",
        "[{{json .Id}},{{json .Name}},{{json .State}},{{json .Config.Labels}},{{json .NetworkSettings.Ports}}]",
        id,
      ]),
    );
    ensure(
      labels["com.docker.compose.project"] === target.projectId &&
        state.Running &&
        state.Health?.Status === "healthy",
      "ISOLATED_SERVICE_UNHEALTHY",
    );
    for (const values of Object.values(bindings ?? {}))
      for (const binding of values ?? []) {
        ensure(binding.HostIp === "127.0.0.1", "PUBLIC_PORT_FORBIDDEN");
        ports.push(Number(binding.HostPort));
      }
    if (name === "/" + target.containerName) {
      ensure(fullId === target.containerId, "PINNED_CONTAINER_CHANGED");
      pinned = true;
    }
  }
  ensure(
    pinned &&
      Array.isArray(config.expectedPublishedPorts) &&
      JSON.stringify(ports.sort()) === JSON.stringify([...config.expectedPublishedPorts].sort()),
    "ISOLATED_PORT_SET_MISMATCH",
  );
  const sql = dependencies("postgres")({
    host: target.host,
    port: target.port,
    database: "postgres",
    username: "postgres",
    password: fs.readFileSync(outsideSource(target.passwordFile), "utf8").trim(),
    ssl: false,
    max: 1,
    prepare: false,
    connect_timeout: 5,
    idle_timeout: 0,
    onnotice: () => {},
  });
  const receipt = {
    startedAt: new Date().toISOString(),
    projectId: target.projectId,
    action: "APPROVED_LOCAL_MEDIA_KEY_BOOTSTRAP",
    status: "RUNNING",
    keyCreated: false,
    keyReused: false,
    databaseKeyInserted: false,
    ownerOnlyFile: false,
    actualAuthLogins: 0,
    externalCalls: 0,
    productionWrites: 0,
    secretsPrinted: false,
    phase: "database_identity",
  };
  try {
    const [identity] = await sql.unsafe(
      "SELECT system_identifier::text id,current_database() db,current_user AS actor FROM pg_control_system()",
    );
    ensure(
      identity.id === target.expectedSystemIdentifier &&
        identity.db === "postgres" &&
        identity.actor === "postgres",
      "DATABASE_IDENTITY_MISMATCH",
    );
    const ledger = await sql.unsafe(
      "SELECT ordinal,file,sha256 FROM daon_test_meta.applied_sql ORDER BY ordinal",
    );
    ensure(ledger.length >= 126, "MEDIA_SQL_126_REQUIRED");
    for (const [i, row] of ledger.entries()) {
      ensure(
        row.ordinal === i + 1 &&
          /^(?:supabase|drizzle)\/migrations\/[a-zA-Z0-9_-]+\.sql$/.test(row.file),
        "INVALID_SQL_LEDGER",
      );
      ensure(
        digest(fs.readFileSync(path.join(app, row.file))) === row.sha256,
        "APPLIED_SQL_CHANGED",
      );
    }
    ensure(
      ledger[125].file === "supabase/migrations/20261028120000_reference_media_attestations.sql",
      "ATTESTATION_SQL_NOT_APPLIED",
    );
    const acl = await sql.unsafe(
      "SELECT r.rolname,has_table_privilege(r.rolname,'private.media_attestation_keys','SELECT') OR has_table_privilege(r.rolname,'private.media_attestation_keys','INSERT') OR has_table_privilege(r.rolname,'private.media_attestation_keys','UPDATE') OR has_table_privilege(r.rolname,'private.media_attestation_keys','DELETE') AS exposed FROM pg_roles r WHERE r.rolname IN('anon','authenticated','service_role')",
    );
    ensure(acl.length === 3 && acl.every((r) => !r.exposed), "DATABASE_KEY_ACL_NOT_PRIVATE");
    receipt.phase = "key_transaction";
    await sql.begin(async (tx) => {
      await tx.unsafe(
        "SELECT pg_advisory_xact_lock(hashtextextended('daon:media-key-bootstrap',0))",
      );
      const existing = await tx.unsafe(
        "SELECT secret_hex,enabled FROM private.media_attestation_keys WHERE singleton FOR UPDATE",
      );
      let material;
      if (fs.existsSync(keyFile) && fs.statSync(keyFile).size > 0) {
        receipt.phase = "existing_file_acl";
        restrictAndCheckFile(keyFile, false);
        material = readJson(keyFile);
        validateMediaKeyFile(material, target);
        receipt.keyReused = true;
      } else {
        receipt.phase = "empty_file_acl";
        ensure(existing.length === 0, "EXISTING_DB_KEY_WITHOUT_MATCHING_PRIVATE_FILE");
        const resumedEmpty = fs.existsSync(keyFile);
        if (resumedEmpty) {
          restrictAndCheckFile(keyFile, false);
          ensure(fs.statSync(keyFile).size === 0, "EMPTY_MEDIA_BOOTSTRAP_FILE_REQUIRED");
        }
        const fd = fs.openSync(keyFile, resumedEmpty ? "r+" : "wx", 0o600);
        try {
          // Restrict the empty file BEFORE it receives any secret bytes.
          restrictAndCheckFile(keyFile, true);
          receipt.phase = "write_private_key_file";
          material = {
            schemaVersion: 1,
            projectId: target.projectId,
            apiUrl: target.apiUrl,
            syntheticOnly: true,
            scope: "local-media-attestation",
            keyHex: randomBytes(32).toString("hex"),
            createdAt: new Date().toISOString(),
          };
          fs.writeFileSync(fd, JSON.stringify(material, null, 2) + "\n");
          fs.fsyncSync(fd);
          receipt.keyCreated = true;
        } finally {
          fs.closeSync(fd);
        }
      }
      receipt.ownerOnlyFile = true;
      if (existing.length) {
        receipt.phase = "existing_db_key_match";
        ensure(
          existing.length === 1 &&
            /^[0-9a-f]{64}$/.test(existing[0].secret_hex) &&
            timingSafeEqual(
              Buffer.from(existing[0].secret_hex, "hex"),
              Buffer.from(material.keyHex, "hex"),
            ),
          "EXISTING_MEDIA_KEY_MISMATCH_NO_REKEY",
        );
        ensure(existing[0].enabled, "EXISTING_MEDIA_KEY_DISABLED_REVIEW_REQUIRED");
      } else {
        receipt.phase = "insert_db_key";
        await tx`INSERT INTO private.media_attestation_keys(singleton,secret_hex,enabled) VALUES(true,${material.keyHex},true)`;
        receipt.databaseKeyInserted = true;
      }
    });
    receipt.status = "PASS";
    receipt.phase = "complete";
    receipt.appliedSql = ledger.length;
  } catch (error) {
    receipt.status = "BLOCKED";
    receipt.code = error.safeCode ?? "MEDIA_BOOTSTRAP_FAILED";
    if (typeof error.code === "string" && /^[A-Z0-9_]{1,40}$/.test(error.code))
      receipt.systemCode = error.code;
  } finally {
    await sql.end();
    receipt.finishedAt = new Date().toISOString();
  }
  const receiptFile = path.join(
    outputDirectory,
    `media-bootstrap-${receipt.startedAt.replace(/[:.]/g, "-")}.json`,
  );
  fs.writeFileSync(receiptFile, JSON.stringify(receipt, null, 2) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
  return { ...receipt, receiptFile };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await bootstrapMedia(process.argv[2]);
    console.log(JSON.stringify(result));
    if (result.status !== "PASS") process.exitCode = 1;
  } catch (error) {
    console.log(
      JSON.stringify({
        status: "BLOCKED",
        code: error.safeCode ?? "MEDIA_BOOTSTRAP_PREFLIGHT_FAILED",
        secretsPrinted: false,
      }),
    );
    process.exitCode = 1;
  }
}
