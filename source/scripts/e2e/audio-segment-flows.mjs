import { createHarness, readPrivateJson } from "./isolated-harness.mjs";

// Read/playback only. Preparing a new allowlist row, both-party consent and a note is a
// separate explicit fixture plan. Never revive the original expired 24-hour note here.
export async function runAudioSegments(h) {
  const { ensure, expect, step, ok, rpc } = h;
  const input = h.config.audioSegments;
  const block = (code) => {
    throw Object.assign(new Error(code), { safeCode: code, blocked: true });
  };
  if (!input?.ownedNoteFixtureFile) block("OWNED_READY_AUDIO_SEGMENT_FIXTURE_REQUIRED");
  const fixture = readPrivateJson(input.ownedNoteFixtureFile);
  if (
    fixture.schemaVersion !== 1 ||
    fixture.syntheticOnly !== true ||
    fixture.purpose !== "audio-segments-local-v1" ||
    fixture.projectId !== h.target.projectId ||
    !/^[0-9a-f-]{36}$/.test(fixture.bookingId ?? "") ||
    !/^[0-9a-f-]{36}$/.test(fixture.noteId ?? "") ||
    !Number.isInteger(fixture.revision) ||
    fixture.revision < 1
  )
    block("PINNED_OWNED_AUDIO_SEGMENT_FIXTURE_REQUIRED");
  const proof = (h.proof.audioSegments = {
    executionKind: "EXISTING_OWNED_NOTE_READ_AND_NATIVE_PLAYBACK",
    businessWrites: 0,
    newAuthUsers: 0,
    passwordOrRoleChanges: 0,
    externalCalls: 0,
    originalAudioModified: false,
    syntheticAlignmentOnly: true,
    realStt: "NOT_RUN",
    original24HourExpiryAttribution: "UNRESOLVED_NO_NEW_CLAIM",
    realRevocationAndExpiryThisRun: "NOT_RUN_READ_ONLY_DRIVER",
    results: [],
    layouts: [],
  });
  const read = async (role) =>
    ok(await rpc(role, "get_audio_note", { _booking_id: fixture.bookingId }), "AUDIO_GET_FAILED");
  for (const role of ["customer_a", "assigned_counselor"]) {
    let before, page;
    await step("audio_segments_pinned_ready_note", role, async () => {
      before = await read(role);
      if (!before.available || before.note?.state !== "ready")
        block("OWNED_AUDIO_NOTE_NOT_READY_OR_EXPIRED");
      ensure(
        before.note.id === fixture.noteId &&
          before.note.revision === fixture.revision &&
          before.actorId === h.actorId(role),
        "AUDIO_NOTE_OR_ACTOR_MISMATCH",
      );
      page = await h.visit(role, "/audio-notes?bookingId=" + fixture.bookingId);
      await expect(page.getByTestId("audio-note-state")).toHaveText("연결됨");
    });
    if (!before?.available || !page) continue;
    await step("audio_segments_actual_bytes_and_keyboard_playback", role, async () => {
      const load = page.getByRole("button", { name: "음성 불러오기", exact: true });
      await load.focus();
      await load.press("Enter");
      const media = page.locator("audio");
      await expect(media).toHaveCount(1);
      await expect.poll(() => media.evaluate((a) => a.readyState)).toBeGreaterThanOrEqual(2);
      const segments = page.getByTestId("audio-segment");
      await expect(segments).toHaveCount(2);
      await expect(segments.nth(0)).toHaveAttribute("data-start-ms", "100");
      await expect(segments.nth(0)).toHaveAttribute("data-end-ms", "2100");
      await expect(segments.nth(1)).toHaveAttribute("data-start-ms", "2900");
      await expect(segments.nth(1)).toHaveAttribute("data-end-ms", "5200");
      const bytes = await media.evaluate(async (a) => {
        const content = await (await fetch(a.src)).arrayBuffer();
        return {
          bytes: content.byteLength,
          duration: a.duration,
          privateBlob: a.src.startsWith("blob:"),
          sha256: [...new Uint8Array(await crypto.subtle.digest("SHA-256", content))]
            .map((n) => n.toString(16).padStart(2, "0"))
            .join(""),
        };
      });
      ensure(
        bytes.bytes === 190766 &&
          bytes.privateBlob &&
          Math.abs(bytes.duration - 5.96) < 0.001 &&
          bytes.sha256 === "8f93f0a91603dcfa26dbaf5e1159aff85fd1e0034c1021cbe2a94072a1e5ed2b",
        "ORIGINAL_SYNTHETIC_WAV_CHANGED",
      );
      await segments.nth(0).focus();
      await page.keyboard.press("Enter");
      await expect.poll(() => media.evaluate((a) => a.currentTime)).toBeCloseTo(0.1, 2);
      await expect(segments.nth(0)).toHaveAttribute("aria-current", "true");
      await segments.nth(1).focus();
      await page.keyboard.press("Space");
      await expect.poll(() => media.evaluate((a) => a.currentTime)).toBeCloseTo(2.9, 2);
      await expect(segments.nth(1)).toHaveAttribute("aria-current", "true");
      ensure(await media.evaluate((a) => a.paused), "SEEK_UNEXPECTEDLY_STARTED_PLAYBACK");
      const slider = page.getByRole("slider", { name: "재생 위치", exact: true });
      await slider.focus();
      await slider.press("Home");
      for (let i = 0; i < 25; i++) await slider.press("ArrowRight");
      await expect.poll(() => media.evaluate((a) => a.currentTime)).toBeCloseTo(2.5, 2);
      await expect(page.locator('[data-testid="audio-segment"][aria-current="true"]')).toHaveCount(
        0,
      );
      await segments.nth(1).click();
      await page.getByRole("button", { name: "재생", exact: true }).click();
      await expect.poll(() => media.evaluate((a) => a.currentTime)).toBeGreaterThan(3);
      await page.getByRole("button", { name: "일시정지", exact: true }).click();
      ensure(await media.evaluate((a) => a.paused), "AUDIO_PAUSE_FAILED");
      await expect(segments.nth(1)).toHaveAttribute("aria-current", "true");
      await page.getByRole("button", { name: "재생", exact: true }).click();
      await expect.poll(() => media.evaluate((a) => a.ended), { timeout: 10000 }).toBe(true);
      await expect(page.locator('[data-testid="audio-segment"][aria-current="true"]')).toHaveCount(
        0,
      );
      proof.results.push({
        role,
        ...bytes,
        segments: 2,
        keyboardSeek: true,
        silentGapCleared: true,
        pauseRetainedPosition: true,
        nativeEndedCleared: true,
      });
    });
    await step("audio_segments_390px_200percent_and_note_preservation", role, async () => {
      await page.setViewportSize({ width: 390, height: 900 });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "32px";
      });
      const segment = page.getByTestId("audio-segment").nth(1);
      await page.keyboard.press("Tab");
      await segment.focus();
      await segment.scrollIntoViewIfNeeded();
      const layout = await segment.evaluate((button) => {
        const r = button.getBoundingClientRect();
        return {
          scrollWidth: document.documentElement.scrollWidth,
          width: innerWidth,
          buttonWidth: r.width,
          buttonHeight: r.height,
          focusVisible: button.matches(":focus-visible"),
          visible: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight,
        };
      });
      ensure(
        layout.scrollWidth <= layout.width + 1 &&
          layout.visible &&
          layout.buttonHeight >= 44 &&
          layout.focusVisible,
        "AUDIO_SEGMENT_LAYOUT_FAILED",
      );
      await h.screenshot(role, "segments-390-200-" + role);
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "";
      });
      const after = await read(role);
      ensure(
        JSON.stringify(after.note) === JSON.stringify(before.note),
        "AUDIO_NOTE_CHANGED_BY_PLAYBACK",
      );
      proof.layouts.push({ role, ...layout });
    });
  }
  return proof;
}

let h;
try {
  const i = process.argv.indexOf("--config");
  h = await createHarness({
    configPath: process.argv[i + 1],
    label: "audio-segments",
    minimumSql: 156,
  });
  if (!h.config.audioSegments?.ownedNoteFixtureFile)
    throw Object.assign(new Error("OWNED_READY_AUDIO_SEGMENT_FIXTURE_REQUIRED"), {
      blocked: true,
      safeCode: "OWNED_READY_AUDIO_SEGMENT_FIXTURE_REQUIRED",
    });
  await h.ready();
  await runAudioSegments(h);
} catch (error) {
  if (h)
    await h.step("audio_segments_precondition", "customer_a", async () => {
      throw error;
    });
  else {
    console.log(
      JSON.stringify({
        status: "BLOCKED",
        code: error.safeCode ?? error.code ?? "PREFLIGHT_FAILED",
      }),
    );
    process.exitCode = 1;
  }
} finally {
  if (h) {
    const proof = await h.finish();
    process.exitCode = proof.status === "PASS" ? 0 : 1;
  }
}
