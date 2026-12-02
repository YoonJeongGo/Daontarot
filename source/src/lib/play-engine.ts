export type Direction = "left" | "right" | "up" | "down";
export type TileState = { board: number[]; score: number; status: "playing" | "won" | "over" };
export type TowerState = { blocks: { left: number; width: number }[]; status: "playing" | "over" };
export type ChoiceState = { answers: number[] };
export type PlayState = TileState | TowerState | ChoiceState;

function spawn(board: number[], random: () => number) {
  const empty = board.map((n, i) => (n === 0 ? i : -1)).filter((i) => i >= 0);
  if (!empty.length) return board;
  const next = [...board];
  next[empty[Math.min(empty.length - 1, Math.floor(random() * empty.length))]] =
    random() < 0.9 ? 2 : 4;
  return next;
}
export function newTiles(random = Math.random): TileState {
  return {
    board: spawn(spawn(Array<number>(16).fill(0), random), random),
    score: 0,
    status: "playing",
  };
}
export function canMove(board: number[]) {
  return board.some(
    (n, i) => n === 0 || (i % 4 < 3 && board[i + 1] === n) || (i < 12 && board[i + 4] === n),
  );
}
export function moveTiles(state: TileState, direction: Direction, random = Math.random): TileState {
  if (state.status !== "playing") return state;
  const next = [...state.board];
  let score = state.score;
  for (let line = 0; line < 4; line++) {
    const indexes = Array.from({ length: 4 }, (_, n) => {
      if (direction === "left") return line * 4 + n;
      if (direction === "right") return line * 4 + 3 - n;
      if (direction === "up") return n * 4 + line;
      return (3 - n) * 4 + line;
    });
    const values = indexes.map((i) => state.board[i]).filter(Boolean);
    const merged: number[] = [];
    for (let i = 0; i < values.length; i++) {
      if (values[i] === values[i + 1]) {
        const value = values[i] * 2;
        merged.push(value);
        score += value;
        i++;
      } else merged.push(values[i]);
    }
    indexes.forEach((index, i) => {
      next[index] = merged[i] ?? 0;
    });
  }
  if (next.every((n, i) => n === state.board[i]))
    return canMove(next) ? state : { ...state, status: "over" };
  const board = spawn(next, random);
  return {
    board,
    score,
    status: board.some((n) => n >= 2048) ? "won" : canMove(board) ? "playing" : "over",
  };
}
export const newTower = (): TowerState => ({
  blocks: [{ left: 20, width: 60 }],
  status: "playing",
});
export function placeTower(state: TowerState, position: number): TowerState {
  if (state.status !== "playing" || !Number.isFinite(position)) return state;
  const top = state.blocks[state.blocks.length - 1];
  const left = Math.max(top.left, Math.max(0, Math.min(100 - top.width, position)));
  const right = Math.min(
    top.left + top.width,
    Math.max(0, Math.min(100 - top.width, position)) + top.width,
  );
  const width = Math.round((right - left) * 100) / 100;
  if (width < 0.1) return { ...state, status: "over" };
  const blocks = [...state.blocks, { left: Math.round(left * 100) / 100, width }];
  return { blocks, status: blocks.length >= 101 ? "over" : "playing" };
}
