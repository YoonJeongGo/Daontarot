import { describe, expect, it } from "vitest";
import {
  choiceContent,
  choiceContentVersions,
  choiceResult,
  playSessionSchema,
  videoChoiceSaveSchema,
} from "./play-content";
import {
  videoChoiceContextInputSchema,
  videoChoiceLinkSaveSchema,
  videoChoiceOptionsSchema,
} from "./videos";

const id = "12345678-1234-4000-8000-123456789abc";
const videoId = "22345678-1234-4000-8000-123456789abc";
const input = {
  id: null,
  key: "forest-story",
  state: { answers: [0, 1, 2] },
  revision: 0,
  requestId: id,
  videoId,
  videoPublicationRevision: 3,
  contentVersion: 1,
  executionId: id,
};
const record = () => ({
  id,
  contentKey: "forest-story",
  state: { answers: [0, 1, 2] },
  revision: 1,
  createdAt: "2026-11-02T00:00:00Z",
  updatedAt: "2026-11-02T00:00:00Z",
  choice: {
    key: "forest-story",
    version: 1,
    content: choiceContent["forest-story"],
    completed: true,
    result: choiceResult("forest-story", [0, 1, 2]),
  },
  videoOrigin: {
    videoId,
    publicationRevision: 3,
    executionId: id,
    contentVersion: 1,
    available: true,
    title: "숲 영상",
  },
});
describe("video choice immutable contract", () => {
  it("keeps four authored definitions and derives different results from actual answers", () => {
    expect(choiceContentVersions[1]).toEqual(choiceContent);
    expect(Object.keys(choiceContent)).toEqual([
      "relationship",
      "forest-story",
      "night-story",
      "small-luck",
    ]);
    for (const key of Object.keys(choiceContent)) {
      expect(choiceResult(key, [0, 1, 2])).toHaveLength(3);
      expect(choiceResult(key, [0, 0, 0])).not.toEqual(choiceResult(key, [2, 2, 2]));
      expect(choiceResult(key, [1])).toEqual([choiceContent[key].steps[0].reflections[1]]);
    }
  });
  it("accepts partial and completed answer arrays but never client result or identity claims", () => {
    expect(videoChoiceSaveSchema.parse(input)).toEqual(input);
    expect(videoChoiceSaveSchema.parse({ ...input, state: { answers: [] } }).state.answers).toEqual(
      [],
    );
    for (const changed of [
      { state: { answers: [3] } },
      { state: { answers: [0, 1, 2, 0] } },
      { state: { answers: [1.5] } },
      { state: { answers: [0], result: ["가짜 결과"] } },
      { state: { answers: [0], completed: true } },
      { key: "ai-chat" },
      { key: "https://outside.invalid" },
      { contentVersion: 2 },
      { executionId: "arbitrary" },
      { videoPublicationRevision: 0 },
      { ownerId: id },
      { result: ["가짜 결과"] },
      { id, revision: 0 },
      { id: null, revision: 1 },
    ])
      expect(videoChoiceSaveSchema.safeParse({ ...input, ...changed }).success).toBe(false);
  });
  it("checks canonical result, completion, snapshot wording and origin version", () => {
    expect(playSessionSchema.parse(record()).choice?.result).toEqual(
      choiceResult("forest-story", [0, 1, 2]),
    );
    const original = record();
    for (const changed of [
      { ...original, choice: { ...original.choice, result: ["가짜 결과"] } },
      { ...original, choice: { ...original.choice, completed: false } },
      { ...original, contentKey: "night-story" },
      { ...original, videoOrigin: { ...original.videoOrigin, contentVersion: 2 } },
      {
        ...original,
        choice: {
          ...original.choice,
          content: { ...original.choice.content, description: "바뀐 설명" },
        },
      },
    ])
      expect(playSessionSchema.safeParse(changed).success).toBe(false);
    expect(
      playSessionSchema.parse({
        ...original,
        state: { answers: [1] },
        choice: { ...original.choice, completed: false, result: choiceResult("forest-story", [1]) },
      }).choice?.completed,
    ).toBe(false);
  });
  it("keeps owned unavailable snapshots readable and accepts JSONB property ordering", () => {
    const original = record();
    const reordered = {
      steps: original.choice.content.steps.map((step) => ({
        reflections: step.reflections,
        options: step.options,
        question: step.question,
      })),
      description: original.choice.content.description,
    };
    const parsed = playSessionSchema.parse({
      ...original,
      videoOrigin: { ...original.videoOrigin, available: false, title: null },
      choice: { ...original.choice, content: reordered },
    });
    expect(parsed.videoOrigin?.available).toBe(false);
    expect(parsed.choice?.content).toEqual(original.choice.content);
    const { choice: _choice, videoOrigin: _origin, ...legacy } = original;
    expect(playSessionSchema.parse(legacy).state).toEqual(legacy.state);
  });
  it("uses real key/version choices and rejects arbitrary links, duplicate candidates or changed authored text", () => {
    const option = {
      key: "forest-story",
      title: "숲 이야기",
      introduction: "소개",
      contentVersion: 1,
      content: choiceContent["forest-story"],
    };
    expect(videoChoiceOptionsSchema.parse({ items: [option] }).items).toHaveLength(1);
    expect(videoChoiceOptionsSchema.safeParse({ items: [option, option] }).success).toBe(false);
    expect(
      videoChoiceOptionsSchema.safeParse({
        items: [{ ...option, content: { ...option.content, description: "임의 내용" } }],
      }).success,
    ).toBe(false);
    const link = {
      videoId,
      choiceContentKey: "forest-story",
      revision: 2,
      reason: "선택 연결 변경",
      requestId: id,
    };
    expect(
      videoChoiceLinkSaveSchema.parse({ ...link, choiceContentKey: null }).choiceContentKey,
    ).toBeNull();
    expect(videoChoiceLinkSaveSchema.safeParse({ ...link, choiceContentKey: "ai" }).success).toBe(
      false,
    );
    expect(
      videoChoiceContextInputSchema.parse({ videoId, key: "forest-story" }).recordId,
    ).toBeNull();
    expect(
      videoChoiceContextInputSchema.safeParse({ videoId, key: "forest-story", actorId: id })
        .success,
    ).toBe(false);
  });
});
