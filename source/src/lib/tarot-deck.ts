import { kstParts } from "./booking-slots";

export const tarotDeck = [
  {
    name: "The Fool",
    title: "바보",
    meaning: "새로운 시작과 순수한 도약",
    reflection: "미뤄 두었던 일에서 부담 없이 해볼 수 있는 첫걸음을 골라 보세요.",
  },
  {
    name: "The Magician",
    title: "마법사",
    meaning: "의지와 창조적 실행력",
    reflection: "새로운 준비를 더하기 전에 이미 가진 도구로 할 수 있는 일을 찾아보세요.",
  },
  {
    name: "The High Priestess",
    title: "여사제",
    meaning: "직관과 숨겨진 진실",
    reflection: "결정을 서두르기 전에 마음에 걸리는 점 하나를 말이나 글로 정리해 보세요.",
  },
  {
    name: "The Empress",
    title: "여제",
    meaning: "풍요와 사랑의 결실",
    reflection: "돌봄이 필요한 곳에 시간을 조금 써 보세요. 나를 챙기는 일도 포함해요.",
  },
  {
    name: "The Emperor",
    title: "황제",
    meaning: "안정과 책임의 구조",
    reflection: "해야 할 일이 많다면 오늘 지킬 우선순위 하나부터 정해 보세요.",
  },
  {
    name: "The Lovers",
    title: "연인",
    meaning: "선택과 깊은 인연",
    reflection: "선택 앞에서 내가 소중하게 여기는 것과 실제 행동이 맞닿아 있는지 생각해 보세요.",
  },
  {
    name: "The Chariot",
    title: "전차",
    meaning: "결단력과 추진력",
    reflection: "여러 방향으로 마음이 갈린다면 지금 집중할 목표 하나를 골라 보세요.",
  },
  {
    name: "Strength",
    title: "힘",
    meaning: "내면의 용기와 부드러운 힘",
    reflection: "어려운 순간에 내게 건넬 말을, 가까운 사람에게 하듯 다정하게 골라 보세요.",
  },
  {
    name: "The Hermit",
    title: "은둔자",
    meaning: "성찰과 고요한 지혜",
    reflection: "잠깐 조용한 시간을 내어 오늘 마음에 남은 일을 한 가지 떠올려 보세요.",
  },
  {
    name: "Wheel of Fortune",
    title: "운명의 수레바퀴",
    meaning: "운명의 전환점",
    reflection: "계획이 달라졌다면 지금도 내가 선택할 수 있는 것이 무엇인지 살펴보세요.",
  },
  {
    name: "The Star",
    title: "별",
    meaning: "희망과 새로운 영감",
    reflection: "작게라도 기대되는 일을 하나 떠올리고 오늘 할 수 있는 준비를 골라 보세요.",
  },
  {
    name: "The Moon",
    title: "달",
    meaning: "직감을 따르되 환상에 주의",
    reflection: "혼란스러울 땐 확인한 사실과 마음속 추측을 따로 적어 보세요.",
  },
  {
    name: "The Sun",
    title: "태양",
    meaning: "밝은 결실과 기쁨",
    reflection: "오늘 잘한 일 하나를 알아차리고 그 기쁨을 잠시 누려 보세요.",
  },
  {
    name: "Judgement",
    title: "심판",
    meaning: "각성과 재평가",
    reflection: "지나간 선택 하나를 돌아보고, 다음에 달리 해볼 점을 정리해 보세요.",
  },
  {
    name: "The World",
    title: "세계",
    meaning: "완성과 통합",
    reflection: "마무리한 일을 하나 떠올리고 다음 단계에도 가져갈 배움을 적어 보세요.",
  },
] as const;

export function dailyTarotCard(now = new Date()) {
  const date = kstParts(now).dateKey;
  const day = Date.parse(`${date}T00:00:00Z`) / 86_400_000;
  const index = ((day % tarotDeck.length) + tarotDeck.length) % tarotDeck.length;
  return { date, card: tarotDeck[index] };
}
