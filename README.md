[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/Felix007241/nonogram-solver-entry/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/Felix007241/nonogram-solver-entry/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

# Nonogram Solver

A solver for paint-by-numbers (nonogram) puzzles, written from scratch in
plain JavaScript for Node 22 — no dependencies, no network, no clock. It
reads a set of 10 puzzles and writes one solved grid per puzzle.

## How it works

Four layers, each one doing what the one before cannot:

1. **Exact line solving.** Every row and column is solved by dynamic
   programming: a forward pass (which blocks fit in the first *i* cells)
   and a backward pass (which blocks fit from cell *i* on) tell, for each
   cell, whether it can be filled and whether it can be empty. A cell
   that can only be one way is forced; a line with no consistent
   placement kills the branch. The solver runs on flat scratch buffers
   shared across calls, so a line solve allocates nothing, and fillable
   cells are marked with a difference array instead of repainting every
   placement.
2. **Propagation.** The line solver runs over rows and columns until a
   fixed point. It is incremental: a probe that changes one cell only
   re-checks that cell's row and column, not the whole grid.
3. **Probing.** Unknown cells are tried both ways under propagation; when
   one value dies, the other is forced. A full probing pass (every
   unknown cell, re-tested only when its row or column changed) runs at
   the root of each puzzle, and a cheaper line probing runs at search
   nodes where the most constrained line is nearly decided. On the dense,
   randomly drawn puzzles this decides most of the grid on its own.
4. **Backtracking search.** When propagation and probing stall, the
   solver branches on a whole line — the row or column with the fewest
   unknown cells — trying each of its placements in turn (with a
   single-cell fallback when a line has too many placements to list).

The work budget is counted in line solves and search nodes, never in
wall-clock time, so two runs on the same set produce byte-identical
output. Each puzzle also has its own cap by size, so one hard puzzle
cannot eat the budget the rest of the set needs — a run past the wall
would score nothing at all.

## Results on the practice set

| Instance | Size | Result |
| --- | --- | --- |
| i001–i004 | 17–30 a side | solved |
| i005–i006 | 40–50 a side | solved |
| i007–i010 | 60–70 a side | not solved within budget |

6 of 10 solved — **600,000 points** in about 11 seconds on the practice
set (the house baseline, line-guess 1.0.0, scores 200,000 on the same
set). Two freshly drawn test sets of the same shape also scored 6/10 in
about 9–10 seconds each. The 60–70 puzzles resist this design: after
propagation nearly every cell is still unknown, probing forces almost
nothing, and the search tree is far too wide for the wall budget — the
solver answers them with a valid-format grid rather than risking the
whole run on them.

## Run it

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` reads `/input/<id>/puzzle.txt` (or `$MAKEFUN_INPUT_DIR`) for
every instance directory and writes `/output/<id>/solution.txt` (or
`$MAKEFUN_OUTPUT_DIR`): one line per row, `#` for a filled cell and `.`
for an empty one.

## License

MIT — see [LICENSE](LICENSE).

---

Built for the [nonogram solver bounty on make.fun](https://make.fun/bounty/nonogram-solver-01-run-20261202?ref=4b827v23).
