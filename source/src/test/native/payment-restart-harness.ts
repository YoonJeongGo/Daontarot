import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { build } from "esbuild";

export async function runPaymentProcessRestart() {
  const source = process.cwd();
  const directory = path.resolve(
    source,
    "../.local/integration-2026-10-26/payment-restart",
    randomUUID(),
  );
  fs.mkdirSync(directory, { recursive: true });
  const worker = path.join(directory, "worker.cjs");
  await build({
    entryPoints: [path.join(source, "src/test/native/payment-restart.worker.ts")],
    outfile: worker,
    bundle: true,
    platform: "node",
    format: "cjs",
    packages: "external",
    logLevel: "silent",
  });
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_PATH: path.join(source, "node_modules") };
  for (const name of Object.keys(env))
    if (
      /(SUPABASE|LOVABLE|KAKAO|TOSS|RESEND|PAYMENT|WEBHOOK|DATABASE|^DB_|^PG(?:HOST|PORT|USER|PASSWORD|DATABASE|SERVICE|PASSFILE))/i.test(
        name,
      )
    )
      delete env[name];
  const launch = (mode: string, terminateAtCheckpoint: boolean) =>
    new Promise<{
      pid: number;
      code: number | null;
      signal: NodeJS.Signals | null;
      checkpoint: boolean;
    }>((resolve, reject) => {
      const child = spawn(process.execPath, [worker, mode, directory], {
        cwd: source,
        env,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      });
      let checkpoint = false;
      let stderr = "";
      const timeout = setTimeout(() => {
        child.kill("SIGKILL");
        reject(Error(`restart_child_${mode}_timeout`));
      }, 45_000);
      child.stdout?.on("data", () => {});
      child.stderr?.on("data", (chunk) => {
        stderr += chunk.toString();
      });
      child.on("message", (message) => {
        if (
          terminateAtCheckpoint &&
          (message as { checkpoint?: string }).checkpoint === "durable_receipt_and_lease"
        ) {
          checkpoint = true;
          child.kill("SIGKILL");
        }
      });
      child.on("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      child.on("close", (code, signal) => {
        clearTimeout(timeout);
        const result = { pid: child.pid ?? -1, code, signal, checkpoint };
        fs.writeFileSync(
          path.join(directory, `${mode}-exit.json`),
          JSON.stringify(result, null, 2),
        );
        if ((terminateAtCheckpoint && !checkpoint) || (!terminateAtCheckpoint && code !== 0))
          reject(Error(`restart_child_${mode}_failed: ${stderr.slice(0, 2000)}`));
        else resolve(result);
      });
    });
  const terminated = await launch("stage", true);
  const restarted = await launch("recover", false);
  const recovery = JSON.parse(fs.readFileSync(path.join(directory, "recovery.json"), "utf8"));
  return { directory, terminated, restarted, recovery };
}
