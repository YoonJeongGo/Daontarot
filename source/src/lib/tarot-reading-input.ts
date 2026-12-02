import { z } from "zod";

export const tarotCardSchema = z.object({
  position: z.string().trim().min(1).max(32),
  name: z.string().trim().min(1).max(100),
  meaning: z.string().trim().min(1).max(500),
});
export const tarotReadingShape = {
  requestId: z
    .string()
    .uuid()
    .describe(
      "A new UUID for an intentional reading; reuse exactly this ID and payload for retries.",
    ),
  question: z.string().trim().min(2).max(1000),
  cards: z.array(tarotCardSchema).length(3),
};
export const tarotReadingSchema = z.object(tarotReadingShape).superRefine(({ cards }, context) => {
  if (
    new Set(cards.map((card) => card.position)).size !== 3 ||
    new Set(cards.map((card) => card.name)).size !== 3
  ) {
    context.addIssue({
      code: "custom",
      message: "서로 다른 위치와 카드 3장이 필요합니다.",
      path: ["cards"],
    });
  }
});
export type TarotReadingInput = z.infer<typeof tarotReadingSchema>;
