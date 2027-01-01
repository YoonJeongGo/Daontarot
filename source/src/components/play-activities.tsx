import { useEffect, useRef, useState } from "react";
import { choiceContent, choiceResult, type ChoiceContent } from "@/lib/play-content";
import {
  moveTiles,
  placeTower,
  type Direction,
  type TileState,
  type TowerState,
  type ChoiceState,
} from "@/lib/play-engine";
import { Button } from "./ui/button";
import { supportPanel } from "./support-ui";

export function Tiles({
  value,
  onChange,
  disabled = false,
}: {
  value: TileState;
  onChange: (value: TileState) => void;
  disabled?: boolean;
}) {
  const start = useRef<{ x: number; y: number } | null>(null);
  const move = (direction: Direction) => {
    if (!disabled) onChange(moveTiles(value, direction));
  };
  return (
    <div className="space-y-4">
      <p>같은 숫자 두 개를 합쳐 2048을 만들어 보세요. 화살표 버튼·키보드·밀기로 움직여요.</p>
      <p role="status" aria-live="polite">
        점수 {value.score} ·{" "}
        {value.status === "playing"
          ? "진행 중"
          : value.status === "won"
            ? "2048을 완성했어요!"
            : "더 움직일 수 없어요. 새로 시작해 보세요."}
      </p>
      <div
        tabIndex={0}
        role="group"
        aria-label="2048 게임판. 화살표 키로 이동"
        className="mx-auto grid w-full max-w-sm touch-none grid-cols-4 gap-2 rounded-xl bg-muted p-2 focus-visible:outline-2 focus-visible:outline-primary"
        onKeyDown={(e) => {
          const directions: Record<string, Direction> = {
            ArrowLeft: "left",
            ArrowRight: "right",
            ArrowUp: "up",
            ArrowDown: "down",
            a: "left",
            d: "right",
            w: "up",
            s: "down",
          };
          if (directions[e.key]) {
            e.preventDefault();
            move(directions[e.key]);
          }
        }}
        onTouchStart={(e) => {
          const t = e.touches[0];
          start.current = { x: t.clientX, y: t.clientY };
        }}
        onTouchEnd={(e) => {
          if (!start.current) return;
          const t = e.changedTouches[0];
          const dx = t.clientX - start.current.x;
          const dy = t.clientY - start.current.y;
          start.current = null;
          if (Math.max(Math.abs(dx), Math.abs(dy)) < 25) return;
          move(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : dy > 0 ? "down" : "up");
        }}
      >
        {value.board.map((n, i) => (
          <span
            key={i}
            role="img"
            aria-label={`${Math.floor(i / 4) + 1}행 ${(i % 4) + 1}열 ${n || "빈칸"}`}
            className={`flex aspect-square min-w-0 items-center justify-center rounded-md border p-1 text-base font-bold sm:text-2xl ${n ? "bg-background" : "bg-muted"}`}
          >
            {n || ""}
          </span>
        ))}
      </div>
      <div className="flex flex-wrap justify-center gap-2" aria-label="숫자 이동">
        {(
          [
            ["left", "← 왼쪽"],
            ["up", "↑ 위"],
            ["down", "↓ 아래"],
            ["right", "→ 오른쪽"],
          ] as const
        ).map(([dir, label]) => (
          <Button
            key={dir}
            variant="outline"
            disabled={disabled || value.status !== "playing"}
            onClick={() => move(dir)}
          >
            {label}
          </Button>
        ))}
      </div>
    </div>
  );
}
export function Tower({
  value,
  onChange,
  disabled = false,
}: {
  value: TowerState;
  onChange: (value: TowerState) => void;
  disabled?: boolean;
}) {
  const [position, setPosition] = useState(0);
  const [auto, setAuto] = useState(false);
  const [reduced, setReduced] = useState(false);
  const phase = useRef(0);
  const top = value.blocks[value.blocks.length - 1];
  useEffect(() => {
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    const changed = () => {
      setReduced(media.matches);
      if (media.matches) setAuto(false);
    };
    changed();
    media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  }, []);
  useEffect(() => {
    if (!auto || reduced || disabled || value.status !== "playing") return;
    let frame = 0;
    let last = 0;
    const tick = (time: number) => {
      if (last) phase.current = (phase.current + Math.min(50, time - last) / 1600) % 2;
      last = time;
      setPosition((1 - Math.abs(phase.current - 1)) * (100 - top.width));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [auto, reduced, disabled, value.status, top.width]);
  const drop = () => {
    if (disabled || value.status !== "playing") return;
    onChange(placeTower(value, position));
    phase.current = 0;
    setPosition(0);
  };
  const nudge = (delta: number) => {
    setAuto(false);
    setPosition((p) => Math.max(0, Math.min(100 - top.width, p + delta)));
  };
  return (
    <div className="space-y-4">
      <p>
        블록을 움직여 아래 블록과 겹치게 놓으세요. 겹치지 않으면 끝나요. 최대 100층까지 쌓을 수
        있어요.
      </p>
      <p role="status">
        {value.blocks.length - 1}층 ·{" "}
        {value.status === "over"
          ? value.blocks.length >= 101
            ? "100층 완성!"
            : "블록이 비껴갔어요. 다시 도전해 보세요."
          : "왼쪽·오른쪽으로 움직인 뒤 놓기"}
      </p>
      <div
        tabIndex={0}
        role="group"
        aria-label="탑쌓기 게임판. 왼쪽 오른쪽 키와 스페이스로 조작"
        className="mx-auto w-full max-w-sm rounded-lg border p-3 focus-visible:outline-2 focus-visible:outline-primary"
        onKeyDown={(e) => {
          if (disabled || value.status !== "playing") return;
          if (["ArrowLeft", "ArrowRight", " "].includes(e.key)) e.preventDefault();
          if (e.key === "ArrowLeft") nudge(-2);
          if (e.key === "ArrowRight") nudge(2);
          if (e.key === " ") drop();
        }}
      >
        <div className="relative mb-4 h-7 rounded bg-muted" role="img" aria-label="놓을 블록">
          {value.status === "playing" && (
            <div
              className="absolute h-7 rounded bg-primary"
              style={{ left: `${position}%`, width: `${top.width}%` }}
            />
          )}
        </div>
        <div className="flex min-h-56 flex-col-reverse gap-1 overflow-hidden" aria-hidden="true">
          {value.blocks.slice(-12).map((block, index) => (
            <div
              className="h-4 shrink-0 rounded bg-foreground/70"
              key={index}
              style={{ marginLeft: `${block.left}%`, width: `${block.width}%` }}
            />
          ))}
        </div>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        <Button
          variant="outline"
          disabled={disabled || value.status !== "playing"}
          onClick={() => nudge(-2)}
        >
          ← 왼쪽
        </Button>
        <Button variant="gold" disabled={disabled || value.status !== "playing"} onClick={drop}>
          놓기
        </Button>
        <Button
          variant="outline"
          disabled={disabled || value.status !== "playing"}
          onClick={() => nudge(2)}
        >
          오른쪽 →
        </Button>
        <Button
          variant="outline"
          disabled={disabled || reduced || value.status !== "playing"}
          aria-pressed={auto}
          onClick={() => setAuto(!auto)}
        >
          {auto ? "자동 이동 멈추기" : "자동 이동 켜기"}
        </Button>
      </div>
      {reduced && <p className="text-sm">동작 줄이기 설정에 따라 방향 버튼으로 움직여요.</p>}
    </div>
  );
}
export function Choices({
  contentKey,
  value,
  onChange,
  disabled,
  content: frozenContent,
}: {
  contentKey: string;
  value: ChoiceState;
  onChange: (value: ChoiceState) => void;
  disabled: boolean;
  content?: ChoiceContent;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const requestedFocus = useRef<number | null>(null);
  useEffect(() => {
    if (requestedFocus.current !== value.answers.length) return;
    requestedFocus.current = null;
    const target = heading.current;
    if (!target) return;
    const headerBottom = document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
    target.style.scrollMarginTop = `max(6rem, ${Math.max(0, headerBottom) + 16}px)`;
    target.scrollIntoView?.({ block: "start" });
    target.focus({ preventScroll: true });
  }, [value.answers.length]);
  const choose = (answers: number[]) => {
    if (disabled) return;
    requestedFocus.current = answers.length;
    onChange({ answers });
  };
  const content = frozenContent ?? choiceContent[contentKey];
  if (!content) return <p>이 이야기를 불러올 수 없어요.</p>;
  const step = content.steps[value.answers.length];
  return (
    <div className={supportPanel}>
      <p>{content.description}</p>
      {step ? (
        <>
          <p className="text-sm text-muted-foreground">{value.answers.length + 1} / 3</p>
          <h2
            ref={heading}
            className="text-xl font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-gold"
            tabIndex={-1}
          >
            {step.question}
          </h2>
          <div className="grid gap-3">
            {step.options.map((option, index) => (
              <Button
                key={`${value.answers.length}:${index}`}
                variant="outline"
                disabled={disabled}
                onClick={() => choose([...value.answers, index])}
              >
                {option}
              </Button>
            ))}
          </div>
        </>
      ) : (
        <>
          <h2
            ref={heading}
            className="text-xl font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-gold"
            tabIndex={-1}
          >
            내가 고른 이야기
          </h2>
          <ol className="list-inside list-decimal space-y-3">
            {(frozenContent
              ? value.answers.map(
                  (answer, index) => content.steps[index]?.reflections[answer] ?? "",
                )
              : choiceResult(contentKey, value.answers)
            ).map((result, index) => (
              <li key={index}>{result}</li>
            ))}
          </ol>
        </>
      )}
      {value.answers.length > 0 && (
        <Button
          variant="outline"
          disabled={disabled}
          onClick={() => choose(value.answers.slice(0, -1))}
        >
          이전 선택으로
        </Button>
      )}
    </div>
  );
}
