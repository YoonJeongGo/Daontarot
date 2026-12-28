import { lazy, Suspense, type ComponentType } from "react";

type ReadingProps = { children: string };

function PlainReading({ children }: ReadingProps) {
  return <span className="whitespace-pre-wrap">{children}</span>;
}

// Fetch the parser only once a reading exists. A failed chunk download must
// never hide the user's reading or force another AI request.
const Markdown = lazy<ComponentType<ReadingProps>>(() =>
  import("react-markdown").catch(() => ({ default: PlainReading })),
);

export function ReadingText({ children }: ReadingProps) {
  return (
    <Suspense fallback={<PlainReading>{children}</PlainReading>}>
      <Markdown>{children}</Markdown>
    </Suspense>
  );
}
