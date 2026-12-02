import { z } from "zod";

export const venueText = z
  .string()
  .refine((text) => Array.from(text).length <= 200 && !/[<>\p{Cc}]/u.test(text));
const scope = z.object({ counselorId: z.string().uuid(), actorId: z.string().uuid() }).strict();
export const venueScope = scope;
export const venueChange = z.discriminatedUnion("action", [
  scope
    .extend({
      revision: z.number().int().nonnegative(),
      action: z.literal("save"),
      draft: venueText,
    })
    .strict(),
  scope.extend({ revision: z.number().int().nonnegative(), action: z.literal("publish") }).strict(),
  scope
    .extend({ revision: z.number().int().nonnegative(), action: z.literal("withdraw") })
    .strict(),
]);
export const venueState = scope
  .extend({
    draft: venueText,
    published: venueText.refine((value) => value.trim().length > 0).nullable(),
    revision: z.number().int().nonnegative(),
  })
  .strict();
export type VenueScope = z.infer<typeof scope>;
export type VenueState = z.infer<typeof venueState>;
export type VenueAction = z.infer<typeof venueChange>["action"];
