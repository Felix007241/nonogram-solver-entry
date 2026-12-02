// A nonogram (paint-by-numbers) solver, written from scratch.
//
// Approach: exact line solving by dynamic programming over each row and
// column, constraint propagation to a fixed point over the whole grid,
// probing (trying both values of unknown cells under propagation, and
// forcing the value whose opposite dies), and backtracking search when
// propagation and probing stall. The search branches on a whole line at
// a time: it takes the row or column with the fewest unknown cells,
// enumerates every placement of its clue that fits the cells known so
// far, and tries each one. All work is counted, not timed, so two runs
// on the same set produce byte-identical output.
//
// Speed matters: probing runs millions of line solves, so the line
// solver uses flat scratch buffers shared across calls (a line solve
// allocates nothing), marks fillable cells with a difference array
// instead of painting every placement, and propagation is incremental —
// a probe that changes one cell only re-checks that cell's row and
// column, not the whole grid.
//
// Interface: reads /input/<id>/puzzle.txt for every instance directory
// (or $MAKEFUN_INPUT_DIR), and writes /output/<id>/solution.txt
// (or $MAKEFUN_OUTPUT_DIR) with one line per row, '#' for a filled cell
// and '.' for an empty one. Node 22, standard library only.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

// puzzle.txt: "<width> <height>", then one clue line per row top to bottom,
// then one clue line per column left to right. A clue is block lengths
// separated by one space; an empty line's clue is "0".
function parsePuzzle(text) {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const first = lines[0].split(/\s+/).map(Number);
  const width = first[0];
  const height = first[1];
  const parseClue = (line) => {
    const parts = line.split(/\s+/).map(Number);
    return parts.length === 1 && parts[0] === 0 ? [] : parts;
  };
  const rows = [];
  for (let r = 0; r < height; r++) rows.push(parseClue(lines[1 + r]));
  const cols = [];
  for (let c = 0; c < width; c++) cols.push(parseClue(lines[1 + height + c]));
  return { width, height, rows, cols };
}

// ---------------------------------------------------------------------------
// Scratch buffers (shared, grown as needed, never allocated per line)
// ---------------------------------------------------------------------------

const scratch = {
  preEmpty: new Int32Array(128),
  preFilled: new Int32Array(128),
  pref: new Uint8Array(128 * 64),
  suff: new Uint8Array(128 * 64),
  canFill: new Uint8Array(128),
  canEmpty: new Uint8Array(128),
  diff: new Int32Array(129),
  line: new Int8Array(128),
  out: new Int8Array(128),
};

function ensureScratch(n, k) {
  if (scratch.preEmpty.length < n + 1) {
    scratch.preEmpty = new Int32Array(n + 1);
    scratch.preFilled = new Int32Array(n + 1);
    scratch.canFill = new Uint8Array(n);
    scratch.canEmpty = new Uint8Array(n);
    scratch.diff = new Int32Array(n + 1);
    scratch.line = new Int8Array(n);
    scratch.out = new Int8Array(n);
  }
  if (scratch.pref.length < (n + 1) * (k + 1)) {
    const size = (n + 1) * (k + 1);
    scratch.pref = new Uint8Array(size);
    scratch.suff = new Uint8Array(size);
  }
}

// ---------------------------------------------------------------------------
// Exact line solving
// ---------------------------------------------------------------------------
//
// For one line (an array of UNKNOWN / FILLED / EMPTY cells) and its clue
// (block lengths), work out every cell that is forced by the clue, using
// two dynamic programs:
//
//   pref[i][j] — the first j blocks fit inside the first i cells;
//   suff[i][j] — blocks j..end fit inside cells i..end.
//
// A cell can be filled when some block has a valid start covering it, and
// can be empty when some split of the blocks leaves it out. A cell that
// can only be one way is forced; a cell that can be neither means this
// branch is dead. Returns the solved line (a fresh Int8Array copy) or null.
function solveLine(cells, clue) {
  const n = cells.length;
  const k = clue.length;
  const w = k + 1;
  ensureScratch(n, k);
  const preEmpty = scratch.preEmpty;
  const preFilled = scratch.preFilled;
  const pref = scratch.pref;
  const suff = scratch.suff;
  const canFill = scratch.canFill;
  const canEmpty = scratch.canEmpty;
  const diff = scratch.diff;

  // Prefix counts of known-empty / known-filled cells, for O(1) range tests.
  preEmpty[0] = 0;
  preFilled[0] = 0;
  for (let i = 0; i < n; i++) {
    preEmpty[i + 1] = preEmpty[i] + (cells[i] === EMPTY ? 1 : 0);
    preFilled[i + 1] = preFilled[i] + (cells[i] === FILLED ? 1 : 0);
  }

  // pref[i][j]: first j blocks placed within the first i cells.
  pref.fill(0, 0, (n + 1) * w);
  pref[0] = 1;
  for (let i = 1; i <= n; i++) {
    pref[i * w] = pref[(i - 1) * w] && cells[i - 1] !== FILLED ? 1 : 0;
  }
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    for (let i = 1; i <= n; i++) {
      const base = i * w;
      const prev = base - w;
      let ok = 0;
      if (cells[i - 1] !== FILLED && pref[prev + j]) {
        ok = 1; // cell i-1 stays empty
      } else {
        const start = i - len;
        if (start >= 0 && preEmpty[i] - preEmpty[start] === 0) {
          if (start === 0) {
            if (j === 1) ok = 1;
          } else if (cells[start - 1] !== FILLED && pref[(start - 1) * w + j - 1]) {
            ok = 1; // block j-1 ends at i, separator cell start-1 empty
          }
        }
      }
      pref[base + j] = ok;
    }
  }
  if (!pref[n * w + k]) return null;

  // suff[i][j]: blocks j..k-1 placed within cells i..n-1.
  suff.fill(0, 0, (n + 1) * w);
  suff[n * w + k] = 1;
  for (let i = n - 1; i >= 0; i--) {
    suff[i * w + k] = cells[i] !== FILLED && suff[(i + 1) * w + k] ? 1 : 0;
  }
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    for (let i = n - 1; i >= 0; i--) {
      const base = i * w;
      const next = base + w;
      let ok = 0;
      if (cells[i] !== FILLED && suff[next + j]) {
        ok = 1; // cell i stays empty
      } else {
        const end = i + len;
        if (end <= n && preEmpty[end] - preEmpty[i] === 0) {
          if (end === n) {
            if (j === k - 1) ok = 1;
          } else if (cells[end] !== FILLED && suff[(end + 1) * w + j + 1]) {
            ok = 1; // block j starts at i, separator cell end empty
          }
        }
      }
      suff[base + j] = ok;
    }
  }

  // Which cells can be filled: covered by some valid start of some block.
  // A difference array marks each valid start's range in O(1).
  diff.fill(0, 0, n + 1);
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let start = 0; start + len <= n; start++) {
      const end = start + len;
      if (preEmpty[end] - preEmpty[start] !== 0) continue;
      if (start > 0 && cells[start - 1] === FILLED) continue;
      if (end < n && cells[end] === FILLED) continue;
      const before = start === 0 ? (j === 0 ? 1 : 0) : pref[(start - 1) * w + j];
      if (!before) continue;
      const after = end === n ? (j === k - 1 ? 1 : 0) : suff[(end + 1) * w + j + 1];
      if (!after) continue;
      diff[start]++;
      diff[end]--;
    }
  }
  let run = 0;
  for (let p = 0; p < n; p++) {
    run += diff[p];
    canFill[p] = run > 0 ? 1 : 0;
  }

  // Which cells can be empty: some split of the blocks leaves them out.
  canEmpty.fill(0, 0, n);
  for (let p = 0; p < n; p++) {
    if (cells[p] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (pref[p * w + j] && suff[(p + 1) * w + j]) {
        canEmpty[p] = 1;
        break;
      }
    }
  }

  const out = scratch.out;
  for (let p = 0; p < n; p++) {
    if (cells[p] === FILLED) {
      if (!canFill[p]) return null;
      out[p] = FILLED;
    } else if (cells[p] === EMPTY) {
      if (!canEmpty[p]) return null;
      out[p] = EMPTY;
    } else if (canFill[p] && !canEmpty[p]) {
      out[p] = FILLED;
    } else if (canEmpty[p] && !canFill[p]) {
      out[p] = EMPTY;
    } else if (!canFill[p] && !canEmpty[p]) {
      return null;
    } else {
      out[p] = UNKNOWN;
    }
  }
  return out.slice(0, n);
}

// ---------------------------------------------------------------------------
// Placement enumeration
// ---------------------------------------------------------------------------

// List every full assignment of one line that satisfies its clue and the
// cells already known (each an Int8Array of FILLED / EMPTY). Stops early
// and returns null when there are more than `cap` placements: the caller
// then falls back to branching on a single cell instead.
function enumeratePlacements(cells, clue, cap) {
  const n = cells.length;
  const k = clue.length;
  const w = k + 1;
  ensureScratch(n, k);
  const preEmpty = scratch.preEmpty;
  const preFilled = scratch.preFilled;
  const suff = scratch.suff;
  preEmpty[0] = 0;
  preFilled[0] = 0;
  for (let i = 0; i < n; i++) {
    preEmpty[i + 1] = preEmpty[i] + (cells[i] === EMPTY ? 1 : 0);
    preFilled[i + 1] = preFilled[i] + (cells[i] === FILLED ? 1 : 0);
  }
  // Suffix feasibility, as in solveLine, to prune dead prefixes early.
  suff.fill(0, 0, (n + 1) * w);
  suff[n * w + k] = 1;
  for (let i = n - 1; i >= 0; i--) {
    suff[i * w + k] = cells[i] !== FILLED && suff[(i + 1) * w + k] ? 1 : 0;
  }
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    for (let i = n - 1; i >= 0; i--) {
      const base = i * w;
      const next = base + w;
      let ok = 0;
      if (cells[i] !== FILLED && suff[next + j]) ok = 1;
      else {
        const end = i + len;
        if (end <= n && preEmpty[end] - preEmpty[i] === 0) {
          if (end === n) {
            if (j === k - 1) ok = 1;
          } else if (cells[end] !== FILLED && suff[(end + 1) * w + j + 1]) ok = 1;
        }
      }
      suff[base + j] = ok;
    }
  }

  const found = [];
  const assign = new Int8Array(n);
  let overflow = false;
  function dfs(j, pos) {
    if (overflow) return;
    if (j === k) {
      // Tail must be empty. pos can pass n when the last block ended
      // exactly at the line's end; then there is no tail left to check.
      const tail = Math.min(pos, n);
      if (preFilled[n] - preFilled[tail] !== 0) return;
      const full = assign.slice();
      for (let p = pos; p < n; p++) full[p] = EMPTY;
      found.push(full);
      if (found.length > cap) overflow = true;
      return;
    }
    const len = clue[j];
    for (let s = pos; s + len <= n; s++) {
      // Cells before this block stay empty, so none may be known filled.
      // The range only grows with s, so a filled cell ends the loop.
      if (preFilled[s] - preFilled[pos] !== 0) break;
      if (preEmpty[s + len] - preEmpty[s] !== 0) continue;
      const end = s + len;
      if (end < n && cells[end] === FILLED) continue;
      if (j === k - 1) {
        if (preFilled[n] - preFilled[end] !== 0) continue;
      } else if (end >= n || !suff[(end + 1) * w + j + 1]) {
        continue; // no cells left for the remaining blocks
      }
      for (let p = pos; p < s; p++) assign[p] = EMPTY;
      for (let p = s; p < end; p++) assign[p] = FILLED;
      if (end < n) assign[end] = EMPTY; // separator cell
      dfs(j + 1, end + 1);
      if (overflow) return;
    }
  }
  dfs(0, 0);
  return overflow ? null : found;
}

// ---------------------------------------------------------------------------
// Propagation (incremental)
// ---------------------------------------------------------------------------

// Run the line solver until nothing changes. `seeds` names the lines to
// start from: null means every line (a fresh grid), otherwise only the
// lines a change touched — the rest are already at a fixed point, and a
// changed cell re-queues its crossing line. Returns false when some line
// has no consistent placement (dead branch). `counter` counts line
// solves, for the deterministic work budget.
function propagate(grid, width, height, rowClues, colClues, counter, seeds, changed) {
  const total = width + height;
  const inQueue = new Uint8Array(total);
  const queue = [];
  const seed = (id) => {
    if (!inQueue[id]) {
      queue.push(id);
      inQueue[id] = 1;
    }
  };
  if (seeds === null || seeds === undefined) {
    for (let i = 0; i < total; i++) seed(i);
  } else {
    for (const id of seeds) seed(id);
  }
  const line = scratch.line;
  let head = 0;
  while (head < queue.length) {
    const id = queue[head++];
    inQueue[id] = 0;
    const isRow = id < height;
    const idx = isRow ? id : id - height;
    const len = isRow ? width : height;
    const clue = isRow ? rowClues[idx] : colClues[idx];
    let unknowns = 0;
    for (let p = 0; p < len; p++) {
      line[p] = isRow ? grid[idx * width + p] : grid[p * width + idx];
      if (line[p] === UNKNOWN) unknowns++;
    }
    if (unknowns === 0) continue; // nothing this line can still decide
    counter.lines++;
    const solved = solveLine(line.subarray(0, len), clue);
    if (solved === null) return false;
    for (let p = 0; p < len; p++) {
      const at = isRow ? idx * width + p : p * width + idx;
      if (grid[at] !== solved[p]) {
        grid[at] = solved[p];
        if (changed !== undefined) changed.push(at);
        // A changed cell forces the crossing line to be re-checked.
        seed(isRow ? height + p : p);
      }
    }
  }
  return true;
}

// The row or column with the fewest unknown cells (more than zero), as
// { isRow, idx, count }. The most constrained line first keeps the search
// tree small, and a line with few unknowns has few placements.
function mostConstrainedLine(grid, width, height) {
  let bestCount = Infinity;
  let best = null;
  for (let r = 0; r < height; r++) {
    let count = 0;
    for (let c = 0; c < width; c++) {
      if (grid[r * width + c] === UNKNOWN) count++;
    }
    if (count > 0 && count < bestCount) {
      bestCount = count;
      best = { isRow: true, idx: r, count };
    }
  }
  for (let c = 0; c < width; c++) {
    let count = 0;
    for (let r = 0; r < height; r++) {
      if (grid[r * width + c] === UNKNOWN) count++;
    }
    if (count > 0 && count < bestCount) {
      bestCount = count;
      best = { isRow: false, idx: c, count };
    }
  }
  return best;
}

// Line ids touched by a cell: its row and its column.
function linesOf(cell, width, height) {
  return [Math.floor(cell / width), height + (cell % width)];
}

// ---------------------------------------------------------------------------
// Probing
// ---------------------------------------------------------------------------

// Try one cell both ways under propagation. Returns FILLED when only
// filled survives, EMPTY when only empty survives, UNKNOWN when both
// survive, and null when neither survives (contradiction). Each trial
// only re-checks the cell's own row and column — the grid is at a fixed
// point everywhere else.
function probeCell(grid, width, height, rowClues, colClues, state, cell) {
  const seeds = linesOf(cell, width, height);
  const testFilled = grid.slice();
  testFilled[cell] = FILLED;
  const okFilled = propagate(testFilled, width, height, rowClues, colClues, state, seeds);
  const testEmpty = grid.slice();
  testEmpty[cell] = EMPTY;
  const okEmpty = propagate(testEmpty, width, height, rowClues, colClues, state, seeds);
  if (!okFilled && !okEmpty) return null;
  if (!okFilled) return EMPTY;
  if (!okEmpty) return FILLED;
  return UNKNOWN;
}

// Line probing: try both values of each unknown cell of the most
// constrained line. Cheap, and run at every search node. `touched`
// collects the cells this call forces, so the caller can re-propagate
// just their lines.
function probeLine(grid, width, height, rowClues, colClues, state, touched) {
  for (let round = 0; round < 6; round++) {
    const branch = mostConstrainedLine(grid, width, height);
    if (branch === null) return true;
    const len = branch.isRow ? width : height;
    const cells = [];
    for (let p = 0; p < len; p++) {
      const at = branch.isRow ? branch.idx * width + p : p * width + branch.idx;
      if (grid[at] === UNKNOWN) cells.push(at);
    }
    let forced = false;
    for (const cell of cells) {
      if (grid[cell] !== UNKNOWN) continue;
      const value = probeCell(grid, width, height, rowClues, colClues, state, cell);
      if (value === null) return false;
      if (value !== UNKNOWN) {
        grid[cell] = value;
        touched.push(cell);
        forced = true;
      }
      if (budgetOut(state)) {
        state.exhausted = true;
        return true;
      }
    }
    if (!forced) return true;
    const seeds = [];
    for (const cell of touched) {
      for (const id of linesOf(cell, width, height)) {
        if (!seeds.includes(id)) seeds.push(id);
      }
    }
    touched.length = 0;
    if (!propagate(grid, width, height, rowClues, colClues, state, seeds)) return false;
  }
  return true;
}

// Full probing: try both values of every unknown cell, until no test
// forces anything new. Far stronger than line probing — on the dense,
// randomly drawn puzzles it can decide most of the grid on its own —
// but far costlier, so it runs only at the root of each puzzle.
//
// A cell is only re-tested when its neighbourhood changed: a queue holds
// the cells still to test, and forcing a cell (directly, or by the
// propagation that follows) enqueues the still-unknown cells of its row
// and column. A cell whose row and column did not change cannot change
// its verdict, so this reaches the same fixed point as re-testing every
// cell every round, with far fewer tests.
function probeFull(grid, width, height, rowClues, colClues, state) {
  const inQueue = new Uint8Array(grid.length);
  const queue = [];
  const enqueueRowCol = (cell) => {
    const r = Math.floor(cell / width);
    const c = cell % width;
    for (let cc = 0; cc < width; cc++) {
      const at = r * width + cc;
      if (grid[at] === UNKNOWN && !inQueue[at]) {
        queue.push(at);
        inQueue[at] = 1;
      }
    }
    for (let rr = 0; rr < height; rr++) {
      const at = rr * width + c;
      if (grid[at] === UNKNOWN && !inQueue[at]) {
        queue.push(at);
        inQueue[at] = 1;
      }
    }
  };
  for (let cell = 0; cell < grid.length; cell++) {
    if (grid[cell] === UNKNOWN) {
      queue.push(cell);
      inQueue[cell] = 1;
    }
  }
  let head = 0;
  while (head < queue.length) {
    const cell = queue[head++];
    inQueue[cell] = 0;
    if (grid[cell] !== UNKNOWN) continue;
    const value = probeCell(grid, width, height, rowClues, colClues, state, cell);
    if (value === null) return false;
    if (value === UNKNOWN) continue;
    grid[cell] = value;
    // Re-propagate the forced cell's lines, and re-test the unknown
    // cells of every row and column the forcing touched.
    const changed = [cell];
    if (!propagate(grid, width, height, rowClues, colClues, state, linesOf(cell, width, height), changed)) {
      return false;
    }
    for (const at of changed) enqueueRowCol(at);
    if (budgetOut(state)) {
      state.exhausted = true;
      return true;
    }
  }
  return true;
}

// The deterministic work budget is spent when either the whole set's
// cap or the current puzzle's cap is reached.
function budgetOut(state) {
  return state.lines >= state.maxLines || state.lines >= state.puzzleMax;
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

// Depth-first search with propagation and probing at every node. `state`
// carries the deterministic work budget: the search stops once the budget
// is spent, and the caller then answers with the best grid it has (valid
// format, even if it does not satisfy every clue). `seeds` names the lines
// the grid's last change touched (null at the root: every line).
function search(grid, width, height, rowClues, colClues, state, depth, seeds) {
  if (!propagate(grid, width, height, rowClues, colClues, state, seeds)) return null;
  if (depth === 0) {
    if (!probeFull(grid, width, height, rowClues, colClues, state)) return null;
  } else {
    // Line probing only pays when the most constrained line is nearly
    // decided: on a loose grid it tests dozens of cells that both values
    // survive for, at hundreds of propagations a node, and forces almost
    // nothing. Skip it there and spend the work on branching instead.
    const head = mostConstrainedLine(grid, width, height);
    if (head !== null && head.count <= 16) {
      const touched = [];
      if (!probeLine(grid, width, height, rowClues, colClues, state, touched)) return null;
    }
  }
  if (state.exhausted) return null;
  const branch = mostConstrainedLine(grid, width, height);
  if (branch === null) return grid; // every cell decided: solved
  if (state.nodes >= state.maxNodes || budgetOut(state)) {
    state.exhausted = true;
    return null;
  }
  state.nodes++;

  // Branch on the whole line: try each of its placements in turn.
  const len = branch.isRow ? width : height;
  const clue = branch.isRow ? rowClues[branch.idx] : colClues[branch.idx];
  const cells = new Int8Array(len);
  for (let p = 0; p < len; p++) {
    cells[p] = branch.isRow
      ? grid[branch.idx * width + p]
      : grid[p * width + branch.idx];
  }
  const placements = enumeratePlacements(cells, clue, 256);
  if (placements !== null && placements.length > 1) {
    // The placement changes cells of one line; only the crossing lines
    // can be affected, so they seed the next propagation.
    const crossSeeds = [];
    for (let p = 0; p < len; p++) {
      crossSeeds.push(branch.isRow ? height + p : p);
    }
    for (const placement of placements) {
      const next = grid.slice();
      for (let p = 0; p < len; p++) {
        const at = branch.isRow ? branch.idx * width + p : p * width + branch.idx;
        next[at] = placement[p];
      }
      const found = search(next, width, height, rowClues, colClues, state, depth + 1, crossSeeds);
      if (found) return found;
      if (state.exhausted) return null;
    }
    return null;
  }

  // Fallback: the line has too many placements to list, so branch on its
  // first unknown cell instead, filled first.
  let cell = -1;
  for (let p = 0; p < len; p++) {
    if (cells[p] === UNKNOWN) {
      cell = branch.isRow ? branch.idx * width + p : p * width + branch.idx;
      break;
    }
  }
  for (const value of [FILLED, EMPTY]) {
    const next = grid.slice();
    next[cell] = value;
    const found = search(next, width, height, rowClues, colClues, state, depth + 1, linesOf(cell, width, height));
    if (found) return found;
    if (state.exhausted) return null;
  }
  return null;
}

// Solve one puzzle. Returns the solved grid, or the propagated grid with
// any leftover unknowns emptied when the work budget runs out. Each
// puzzle gets its own line-solve cap by size, on top of the set's cap.
function solvePuzzle(puzzle, state) {
  const { width, height, rows, cols } = puzzle;
  const side = Math.max(width, height);
  const cap = side <= 30 ? 100000 : side <= 50 ? 150000 : 50000;
  state.puzzleMax = state.lines + cap;
  const grid = new Int8Array(width * height);
  const solved = search(grid, width, height, rows, cols, state, 0, null);
  const final = solved ?? grid;
  for (let i = 0; i < final.length; i++) {
    if (final[i] === UNKNOWN) final[i] = EMPTY;
  }
  return final;
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------

function main() {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  // One deterministic work budget across the whole set, counted in search
// nodes and line solves — never in wall-clock time, so two runs agree.
// The global cap bounds the whole run's wall time; each puzzle also has
// its own cap by size, so one hard puzzle cannot eat the budget the
// others need (a run past the wall scores nothing at all).
const state = { nodes: 0, lines: 0, maxNodes: 200000, maxLines: 300000, puzzleMax: 300000, exhausted: false };
  const ids = readdirSync(inputDir).sort();
  for (const id of ids) {
    const puzzle = parsePuzzle(readFileSync(join(inputDir, id, 'puzzle.txt'), 'utf8'));
    const grid = solvePuzzle(puzzle, state);
    const lines = [];
    for (let r = 0; r < puzzle.height; r++) {
      let line = '';
      for (let c = 0; c < puzzle.width; c++) {
        line += grid[r * puzzle.width + c] === FILLED ? '#' : '.';
      }
      lines.push(line);
    }
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), lines.join('\n') + '\n');
  }
}

main();
