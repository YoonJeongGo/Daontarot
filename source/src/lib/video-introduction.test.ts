import { describe, expect, it } from "vitest";
import { choiceContentVersions, type PlayCatalogItem } from "./play-content";
import { resolvePublicVideoChoiceIntroduction, type VideoItem } from "./videos";

const id = "10000000-0000-4000-8000-000000000001";
const video: VideoItem = {
  id,
  title: "직접 만든 영상 소개",
  introduction: "게시된 영상의 안내",
  mediaPath: "/test-media/daon-synthetic-video.webm",
  durationMs: 11817,
  isTest: true,
  publishedRevision: 4,
  publicationRevision: 7,
  choiceContentKey: "relationship",
  choiceContentVersion: 1,
  choiceAvailable: true,
};
const item: PlayCatalogItem = {
  key: "relationship",
  title: "공개된 관계 선택",
  introduction: "내가 바라는 관계를 살펴보는 선택 이야기",
  category: "reflection",
  engine: "choice",
  sortOrder: 0,
};

describe("public linked video introduction", () => {
  it("uses the matching public title and immutable version rather than video or private result text", () => {
    expect(resolvePublicVideoChoiceIntroduction(video, [item])).toEqual({
      key: "relationship",
      version: 1,
      title: item.title,
      introduction: item.introduction,
      description: choiceContentVersions[1].relationship.description,
      stepCount: 3,
      requiresLogin: true,
    });
  });
  it("follows a different published choice without reusing the former title or description", () => {
    const forest: PlayCatalogItem = { ...item, key: "forest-story", title: "공개된 숲 이야기" };
    const result = resolvePublicVideoChoiceIntroduction(
      { ...video, choiceContentKey: forest.key, publicationRevision: 8 },
      [item, forest],
    );
    expect(result).toMatchObject({ key: forest.key, title: forest.title });
    expect(result?.description).toBe(choiceContentVersions[1][forest.key].description);
  });
  it.each<Partial<VideoItem>>([
    { id: "../admin/videos" },
    { choiceAvailable: false },
    { choiceAvailable: undefined },
    { choiceContentKey: null },
    { choiceContentKey: "https://outside.invalid" },
    { choiceContentKey: "tower" },
    { choiceContentVersion: null },
    { choiceContentVersion: 2 },
    { choiceContentVersion: 1.5 },
    { publicationRevision: undefined },
    { publicationRevision: 0 },
    { publishedRevision: 0 },
  ])("does not present an invalid, unavailable or unknown published link: %j", (change) => {
    expect(resolvePublicVideoChoiceIntroduction({ ...video, ...change }, [item])).toBeNull();
  });
  it.each<PlayCatalogItem[]>([
    [],
    [{ ...item, key: "forest-story" }],
    [item, { ...item, title: "충돌하는 공개 제목" }],
    [{ ...item, engine: "unavailable" }],
    [{ ...item, engine: "questions" }],
    [{ ...item, enabled: false }],
    [{ ...item, visible: false }],
    [{ ...item, availability: "provider_unconfigured" }],
    [{ ...item, title: "" }],
  ])("requires an unambiguous executable public catalog item: %j", (...items) => {
    expect(resolvePublicVideoChoiceIntroduction(video, items)).toBeNull();
  });
  it("accepts explicit ready flags without leaking registry metadata", () => {
    const result = resolvePublicVideoChoiceIntroduction(video, [
      { ...item, enabled: true, visible: true, availability: "ready", revision: 5 },
    ]);
    expect(result).toMatchObject({ title: item.title, requiresLogin: true });
    expect(result).not.toHaveProperty("revision");
    expect(result).not.toHaveProperty("enabled");
    expect(result).not.toHaveProperty("result");
  });
});
