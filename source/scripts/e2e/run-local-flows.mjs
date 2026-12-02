import { createHarness } from "./isolated-harness.mjs";

const value = (name) => {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
};
const suites = {
  "normal-use": { file: "normal-use-flows.mjs", run: "runNormalUse", minimumSql: 120 },
  notes: {
    file: "consultation-note-flows.mjs",
    run: "runConsultationNotes",
    minimumSql: 120,
    options: { complete: false },
  },
  "notes-complete": {
    file: "consultation-note-flows.mjs",
    run: "runConsultationNotes",
    minimumSql: 120,
    options: { complete: true },
  },
  intents: { file: "intents-flows.mjs", run: "runIntents", minimumSql: 124 },
  "qna-search": { file: "qna-search-flows.mjs", run: "runQnaSearch", minimumSql: 122 },
  "news-attachments": {
    file: "news-attachments-flows.mjs",
    run: "runNewsAttachments",
    minimumSql: 128,
  },
  "ai-conversations": {
    file: "ai-conversation-flows.mjs",
    run: "runAiConversations",
    minimumSql: 130,
  },
};
let h;
try {
  const name = value("--suite"),
    suite = suites[name];
  if (!suite)
    throw Object.assign(new Error("KNOWN_SUITE_REQUIRED"), { safeCode: "KNOWN_SUITE_REQUIRED" });
  const module = await import("./" + suite.file);
  if (typeof module[suite.run] !== "function")
    throw Object.assign(new Error("SUITE_ENTRY_REQUIRED"), { safeCode: "SUITE_ENTRY_REQUIRED" });
  h = await createHarness({
    configPath: value("--config"),
    label: name,
    minimumSql: suite.minimumSql,
  });
  await h.ready();
  await module[suite.run](h, suite.options);
} catch (error) {
  if (h)
    await h.step("suite_unexpected", "admin", async () => {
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
