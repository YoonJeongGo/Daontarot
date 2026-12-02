import { describe, expect, it } from "vitest";
import { canMove, moveTiles, newTiles, newTower, placeTower, type TileState } from "./play-engine";
import { choiceContent, choiceResult, playStateSchema } from "./play-content";
const board = (row: number[]): TileState => ({
  board: [...row, ...Array<number>(16 - row.length).fill(0)],
  score: 0,
  status: "playing",
});
describe("Daon play engines", () => {
  it("starts with two tiles and merges each source tile once", () => {
    expect(newTiles(() => 0).board.filter(Boolean)).toEqual([2, 2]);
    const next = moveTiles(board([2, 2, 2, 2]), "left", () => 0.99);
    expect(next.board.slice(0, 4)).toEqual([4, 4, 0, 0]);
    expect(next.score).toBe(8);
  });
  it("does not spawn on an unchanged move and respects vertical direction", () => {
    const current = board([2, 4]);
    expect(moveTiles(current, "left")).toBe(current);
    const next = moveTiles(board([2, 0, 0, 0, 2]), "down", () => 0);
    expect(next.board[12]).toBe(4);
    expect(next.score).toBe(4);
  });
  it("detects a win and a genuinely blocked board", () => {
    expect(moveTiles(board([1024, 1024]), "left", () => 0).status).toBe("won");
    const full = [2, 4, 2, 4, 4, 2, 4, 2, 2, 4, 2, 4, 4, 2, 4, 2];
    expect(canMove(full)).toBe(false);
    expect(moveTiles(board(full), "right").status).toBe("over");
    expect(canMove([...full.slice(0, 15), 0])).toBe(true);
  });
  it("cuts the overhanging tower block and ends on a miss", () => {
    const first = placeTower(newTower(), 40);
    expect(first.blocks[1]).toEqual({ left: 40, width: 40 });
    expect(placeTower(first, 0).status).toBe("over");
    let tower = newTower();
    for (let i = 0; i < 100; i++) tower = placeTower(tower, 20);
    expect(tower.blocks).toHaveLength(101);
    expect(tower.status).toBe("over");
  });
  it("shares a finite authored choice flow with no invented provider response", () => {
    expect(Object.keys(choiceContent)).toHaveLength(4);
    for (const [key, content] of Object.entries(choiceContent)) {
      expect(content.steps).toHaveLength(3);
      expect(choiceResult(key, [0, 1, 2])).toHaveLength(3);
      expect(playStateSchema.parse({ answers: [0, 1, 2] })).toEqual({ answers: [0, 1, 2] });
    }
  });
  it("rejects arbitrary text, malformed state, null status and impossible dimensions", () => {
    for (const state of [
      { answers: [0], secret: "x" },
      { answers: [3] },
      { ...newTiles(), status: null },
      { blocks: [{ left: 90, width: 20 }], status: "playing" },
      { ...newTiles(), board: Array(16).fill(3) },
    ])
      expect(playStateSchema.safeParse(state).success).toBe(false);
  });
});
