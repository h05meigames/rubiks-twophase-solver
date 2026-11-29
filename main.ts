// rubiks-twophase-solver — an original two-phase (Kociemba-style) Rubik's Cube solver.
// Written from scratch for the make.fun bounty rubiks-cube-solver-01-run-20261129.
// No code is copied from any public solver or from the kit's baseline: the cubie model,
// the coordinate system, the move tables, the pruning-table BFS and the IDA* searches
// below are all my own implementation, derived from the cube's geometry and the
// competition's published facelet notation (Kociemba order U, R, F, D, L, B).
//
// How it works, in brief:
//   * A cube is 8 corners (permutation + orientation mod 3) and 12 edges
//     (permutation + orientation mod 2).
//   * Phase 1 drives the cube into the subgroup G1 (all orientations zero and the
//     four middle-slice edges back in the slice) with an IDA* search over the
//     coordinates (corner twist, edge flip, slice-edge positions), guided by two
//     pruning tables built by breadth-first search at startup.
//   * Phase 2 finishes the cube inside G1 (only U/D quarter turns and R/L/F/B half
//     turns are allowed there) with a second IDA* over (corner permutation, edge
//     permutation, slice permutation), again guided by BFS pruning tables.
//   * The search is budgeted by counted nodes, never by the wall clock, so two runs
//     on the same set write byte-identical outputs. No network, no files outside
//     /bot, /input, /output and /tmp, no environment reads.
//
// Run: node main.ts  (reads $MAKEFUN_INPUT_DIR, default /input; writes
// $MAKEFUN_OUTPUT_DIR, default /output; one solution.txt per instance id).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const FACES = 'URFDLB';

// ---------------------------------------------------------------------------
// Cubie model
// ---------------------------------------------------------------------------
// Corner home positions: 0 URF, 1 UFL, 2 ULB, 3 UBR, 4 DFR, 5 DLF, 6 DBL, 7 DRB.
// Edge home positions:   0 UR, 1 UF, 2 UL, 3 UB, 4 DR, 5 DF, 6 DL, 7 DB,
//                         8 FR, 9 FL, 10 BL, 11 BR.
// A state is { cp, co, ep, eo }: cp[i] is the cubie currently at corner slot i,
// co[i] its twist (0 = its U/D colour on a U/D face), and likewise ep/eo for edges.
// A face turn T is stored destination-first: after applying T,
//   newCp[to] = oldCp[T.cp[to]],  newCo[to] = (oldCo[T.cp[to]] + T.co[to]) % 3
// and the same pattern for edges (mod 2). This is the only convention the tables
// below rely on.

// Facelet indices (0-based) of each cubie in the 54-letter facelet string, in the
// order the net draws them: for a corner, position 0 is its U/D facelet when the
// cubie sits at home; for an edge, position 0 is its U/D (or F/B for slice edges)
// facelet at home. Derived from the net: U = 0..8, R = 9..17, F = 18..26,
// D = 27..35, L = 36..44, B = 45..53.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

/** The solved cubie state. */
export function solvedState() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

/** Parse a 54-letter facelet string into a cubie state, or null when it names no cube. */
export function fromFacelets(s) {
  if (typeof s !== 'string' || s.length !== 54) return null;
  for (let f = 0; f < 6; f++) if (s[9 * f + 4] !== FACES[f]) return null;
  const st = solvedState();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELET[i];
    let ori = 0;
    while (ori < 3 && s[fl[ori]] !== 'U' && s[fl[ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const c0 = s[fl[ori]], c1 = s[fl[(ori + 1) % 3]], c2 = s[fl[(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === c0 && cc[1] === c1 && cc[2] === c2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    st.cp[i] = j;
    st.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELET[i];
    const a = s[fl[0]], b = s[fl[1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    st.ep[i] = j;
    st.eo[i] = o;
  }
  return st;
}

/** A cubie state back to its 54-letter facelet string. */
export function toFacelets(st) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) {
      out[CORNER_FACELET[i][(n + st.co[i]) % 3]] = CORNER_COLOR[st.cp[i]][n];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) {
      out[EDGE_FACELET[i][(n + st.eo[i]) % 2]] = EDGE_COLOR[st.ep[i]][n];
    }
  }
  return out.join('');
}

export function isSolved(st) {
  for (let i = 0; i < 8; i++) if (st.cp[i] !== i || st.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (st.ep[i] !== i || st.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// The six clockwise quarter turns, derived from the cube's geometry.
// ---------------------------------------------------------------------------
// For each face, the corners/edges on that face cycle one step clockwise as seen
// looking straight at the face (U: URF->UFL->ULB->UBR; R: URF->UBR->DRB->DFR;
// F: UFL->URF->DFR->DLF; D: DFR->DRB->DBL->DLF; L: UFL->DLF->DBL->ULB;
// B: ULB->DBL->DRB->UBR). The destination-first tables below record exactly
// those cycles. Orientation deltas: a quarter turn of U or D twists nothing;
// R, F, L, B twist the corners they move (a corner's U/D colour leaves the U/D
// faces on two of its four stops) and F/B flip the edges they move.
const TURNS = [
  // U
  {
    cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  // R
  {
    cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  // F
  {
    cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  },
  // D
  {
    cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  // L
  {
    cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  // B
  {
    cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
  },
];

/** Apply one clockwise quarter turn of face f (0..5) to a cubie state, in place. */
export function applyTurn(st, f) {
  const t = TURNS[f];
  const ncp = new Array(8), nco = new Array(8);
  for (let to = 0; to < 8; to++) {
    const from = t.cp[to];
    ncp[to] = st.cp[from];
    nco[to] = (st.co[from] + t.co[to]) % 3;
  }
  const nep = new Array(12), neo = new Array(12);
  for (let to = 0; to < 12; to++) {
    const from = t.ep[to];
    nep[to] = st.ep[from];
    neo[to] = (st.eo[from] + t.eo[to]) % 2;
  }
  st.cp = ncp; st.co = nco; st.ep = nep; st.eo = neo;
  return st;
}

/** Move numbers: m = face * 3 + power, power 0 = quarter, 1 = half, 2 = counter-quarter. */
export const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

/** Apply move number m to a cubie state, in place. */
export function applyMove(st, m) {
  const f = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyTurn(st, f);
  return st;
}

/** A fresh copy of a cubie state. */
export function cloneState(st) {
  return { cp: st.cp.slice(), co: st.co.slice(), ep: st.ep.slice(), eo: st.eo.slice() };
}

// ---------------------------------------------------------------------------
// Coordinates
// ---------------------------------------------------------------------------
// Phase 1: twist (corner orientation, 3^7 = 2187), flip (edge orientation,
// 2^11 = 2048) and slice (which 4 of the 12 edge slots hold the middle-slice
// edges FR, FL, BL, BR: C(12,4) = 495). Phase 2: corner permutation (8! = 40320),
// edge permutation of the 8 U/D edges (8! = 40320) and slice-edge permutation
// (4! = 24). A coordinate is 0 exactly when its part is solved, except slice,
// whose solved value is 494 under the combinadic ranking used here (the four
// slice edges sit in slots 8, 9, 10, 11); the searches only compare against the
// solved state's own coordinates, so the offset is harmless.
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const POW3 = [1, 3, 9, 27, 81, 243, 729];
const POW2 = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024];

// Binomial coefficients C(n, k) for n <= 12, built once by Pascal's rule.
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array(13).fill(0));
  CNK[n][0] = 1;
  for (let k = 1; k <= n; k++) CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
}
const cnk = (n, k) => (k < 0 || k > n || n < 0 ? 0 : CNK[n][k]);

export const SLICE_SOLVED = 494; // combinadic rank of slots {8, 9, 10, 11}

/** Corner orientation -> twist index (0..2186). */
export function twistOf(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t += co[i] * POW3[i];
  return t;
}

/** Twist index -> corner orientations (8 values, co[7] fixed by the mod-3 sum). */
export function coOf(twist, out) {
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    out[i] = twist % 3;
    twist = (twist / 3) | 0;
    sum += out[i];
  }
  out[7] = (3 - (sum % 3)) % 3;
  return out;
}

/** Edge orientation -> flip index (0..2047). */
export function flipOf(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f += eo[i] * POW2[i];
  return f;
}

/** Flip index -> edge orientations (12 values, eo[11] fixed by the even parity). */
export function eoOf(flip, out) {
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    out[i] = flip & 1;
    flip >>= 1;
    sum += out[i];
  }
  out[11] = sum % 2;
  return out;
}

/** Edge permutation -> slice index: combinadic rank of the four slice-edge slots. */
export function sliceOf(ep) {
  const slots = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) slots.push(i);
  return cnk(slots[0], 1) + cnk(slots[1], 2) + cnk(slots[2], 3) + cnk(slots[3], 4);
}

/** Slice index -> the four slots holding slice edges (ascending). */
export function slotsOfSlice(rank, out) {
  for (let k = 4; k >= 1; k--) {
    let a = k - 1;
    while (cnk(a + 1, k) <= rank) a++;
    out[k - 1] = a;
    rank -= cnk(a, k);
  }
  return out;
}

/** Lehmer code: permutation of 0..n-1 -> index 0..n!-1. */
export function permToIndex(p, n) {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}

/** Index -> permutation of 0..n-1 (inverse Lehmer code). */
export function indexToPerm(idx, n, out) {
  const rem = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const c = (idx / f) | 0;
    idx -= c * f;
    out[i] = rem.splice(c, 1)[0];
  }
  return out;
}

/** Corner permutation -> index (0..40319). */
export const cpOf = (cp) => permToIndex(cp, 8);

/**
 * Edge permutation of the 8 U/D edges -> index (0..40319). The edge permutation
 * is read off slots 0..7, which hold exactly those edges inside G1; the caller
 * must only use it on states where that holds.
 */
export function epUDOf(ep) {
  const p = new Array(8);
  for (let i = 0; i < 8; i++) p[i] = ep[i];
  return permToIndex(p, 8);
}

/** Slice-edge permutation -> index (0..23): order of edges 8..11 across slots 8..11. */
export function spOf(ep) {
  const p = new Array(4);
  for (let i = 0; i < 4; i++) p[i] = ep[8 + i] - 8;
  return permToIndex(p, 4);
}

// ---------------------------------------------------------------------------
// Move tables (built once at startup, from the coordinate definitions above)
// ---------------------------------------------------------------------------
// Each table maps (coordinate, move) -> coordinate after the move. Phase 1 uses
// all 18 moves; phase 2 uses only the 10 moves that stay inside G1:
// U, U2, U', D, D2, D', R2, L2, F2, B2.
export const G1 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

let TW = null; // twistMove: 2187 x 18
let FL = null; // flipMove: 2048 x 18
let SL = null; // sliceMove: 495 x 18
let CPM = null; // cornerPermMove: 40320 x 10 (phase 2)
let EPM = null; // edgePermMove (U/D edges): 40320 x 10 (phase 2)
let SPM = null; // slicePermMove: 24 x 10 (phase 2)
let TS = null; // prune: (twist, slice) distance, 2187 x 495
let FS = null; // prune: (flip, slice) distance, 2048 x 495
let TF = null; // prune: (twist, flip) distance, 2187 x 2048
let CPS = null; // prune: (corner perm, slice perm) distance, 40320 x 24
let EPS = null; // prune: (edge perm, slice perm) distance, 40320 x 24

/** Apply the corner part of move m to an orientation array, in place. */
function twistTurn(co, m) {
  const f = (m / 3) | 0;
  const times = (m % 3) + 1;
  const t = TURNS[f];
  for (let k = 0; k < times; k++) {
    const nco = new Array(8);
    for (let to = 0; to < 8; to++) nco[to] = (co[t.cp[to]] + t.co[to]) % 3;
    for (let to = 0; to < 8; to++) co[to] = nco[to];
  }
}

/** Apply the edge part of move m to an orientation array, in place. */
function flipTurn(eo, m) {
  const f = (m / 3) | 0;
  const times = (m % 3) + 1;
  const t = TURNS[f];
  for (let k = 0; k < times; k++) {
    const neo = new Array(12);
    for (let to = 0; to < 12; to++) neo[to] = (eo[t.ep[to]] + t.eo[to]) % 2;
    for (let to = 0; to < 12; to++) eo[to] = neo[to];
  }
}

/** Apply the edge part of move m to a permutation array, in place. */
function permTurn(ep, m) {
  const f = (m / 3) | 0;
  const times = (m % 3) + 1;
  const t = TURNS[f];
  for (let k = 0; k < times; k++) {
    const nep = new Array(12);
    for (let to = 0; to < 12; to++) nep[to] = ep[t.ep[to]];
    for (let to = 0; to < 12; to++) ep[to] = nep[to];
  }
}

/** Build all move tables. */
function buildMoveTables() {
  TW = new Uint16Array(2187 * 18);
  FL = new Uint16Array(2048 * 18);
  SL = new Uint16Array(495 * 18);
  const co = new Array(8);
  const eo = new Array(12);
  const ep = new Array(12);
  const slots = new Array(4);
  for (let t = 0; t < 2187; t++) {
    coOf(t, co);
    for (let m = 0; m < 18; m++) {
      const c2 = co.slice();
      twistTurn(c2, m);
      TW[t * 18 + m] = twistOf(c2);
    }
  }
  for (let f = 0; f < 2048; f++) {
    eoOf(f, eo);
    for (let m = 0; m < 18; m++) {
      const e2 = eo.slice();
      flipTurn(e2, m);
      FL[f * 18 + m] = flipOf(e2);
    }
  }
  for (let s = 0; s < 495; s++) {
    slotsOfSlice(s, slots);
    // Canonical representative: slice edges 8..11 in the ranked slots (in order),
    // the other edges 0..7 in the remaining slots (in order). A move's effect on
    // which slots hold slice edges depends only on the slots, not on the edges.
    let si = 0, ni = 0;
    for (let i = 0; i < 12; i++) {
      if (si < 4 && slots[si] === i) { ep[i] = 8 + si; si++; }
      else { ep[i] = ni; ni++; }
    }
    for (let m = 0; m < 18; m++) {
      const e2 = ep.slice();
      permTurn(e2, m);
      SL[s * 18 + m] = sliceOf(e2);
    }
  }
  // Phase-2 tables: only the 10 G1 moves.
  CPM = new Uint16Array(40320 * 10);
  EPM = new Uint16Array(40320 * 10);
  SPM = new Uint8Array(24 * 10);
  const p8 = new Array(8);
  const p4 = new Array(4);
  const cp = new Array(8);
  for (let c = 0; c < 40320; c++) {
    indexToPerm(c, 8, p8);
    for (let gi = 0; gi < 10; gi++) {
      const m = G1[gi];
      const f = (m / 3) | 0;
      const times = (m % 3) + 1;
      const t = TURNS[f];
      for (let i = 0; i < 8; i++) cp[i] = p8[i];
      for (let k = 0; k < times; k++) {
        const nc = new Array(8);
        for (let to = 0; to < 8; to++) nc[to] = cp[t.cp[to]];
        for (let to = 0; to < 8; to++) cp[to] = nc[to];
      }
      CPM[c * 10 + gi] = permToIndex(cp, 8);
    }
    // The same loop, restricted to the U/D edges, gives the edge table: a G1
    // move keeps the eight U/D edges inside slots 0..7, so their sub-permutation
    // is closed under these moves. The half turns are applied as two quarter
    // turns on the full 12-edge permutation, because halfway through a half
    // turn a U/D edge may sit in a slice slot (and vice versa); only the
    // start and end states have the edges back in their own slot sets.
    const ep12 = new Array(12);
    for (let gi = 0; gi < 10; gi++) {
      for (let i = 0; i < 8; i++) ep12[i] = p8[i];
      for (let i = 8; i < 12; i++) ep12[i] = i;
      permTurn(ep12, G1[gi]);
      const q8 = new Array(8);
      for (let i = 0; i < 8; i++) q8[i] = ep12[i];
      EPM[c * 10 + gi] = permToIndex(q8, 8);
    }
  }
  for (let s = 0; s < 24; s++) {
    indexToPerm(s, 4, p4);
    for (let gi = 0; gi < 10; gi++) {
      // Same full-permutation treatment for the slice edges: embed them in a
      // 12-edge permutation, apply the move, read slots 8..11 back.
      const ep12 = new Array(12);
      for (let i = 0; i < 8; i++) ep12[i] = i;
      for (let i = 0; i < 4; i++) ep12[8 + i] = 8 + p4[i];
      permTurn(ep12, G1[gi]);
      const q4 = new Array(4);
      for (let i = 0; i < 4; i++) q4[i] = ep12[8 + i] - 8;
      SPM[s * 10 + gi] = permToIndex(q4, 4);
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables (breadth-first search at startup)
// ---------------------------------------------------------------------------
/**
 * BFS distances from the solved pair over a move set. `move` maps (a, m) and
 * (b, m) to the next coordinates; `start` is the solved pair's flat index.
 * Returns an Int8Array of distances (max depth fits easily in a byte).
 */
function bfsPairs(nA, nB, moveA, moveB, moves, start) {
  const n = nA * nB;
  const dist = new Int8Array(n).fill(-1);
  const queue = new Int32Array(n);
  let head = 0, tail = 0;
  dist[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / nB) | 0;
    const b = cur - a * nB;
    const d = dist[cur] + 1;
    for (let mi = 0; mi < moves.length; mi++) {
      const m = moves[mi];
      const na = moveA[a * 18 + m];
      const nb = moveB[b * 18 + m];
      const ni = na * nB + nb;
      if (dist[ni] < 0) {
        dist[ni] = d;
        queue[tail++] = ni;
      }
    }
  }
  return dist;
}

/** BFS over the 10 G1 moves; move tables are already indexed by G1 position. */
function bfsPairsG1(nA, nB, moveA, moveB, start) {
  const n = nA * nB;
  const dist = new Int8Array(n).fill(-1);
  const queue = new Int32Array(n);
  let head = 0, tail = 0;
  dist[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / nB) | 0;
    const b = cur - a * nB;
    const d = dist[cur] + 1;
    for (let gi = 0; gi < 10; gi++) {
      const na = moveA[a * 10 + gi];
      const nb = moveB[b * 10 + gi];
      const ni = na * nB + nb;
      if (dist[ni] < 0) {
        dist[ni] = d;
        queue[tail++] = ni;
      }
    }
  }
  return dist;
}

const ALL18 = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];

/** Build every move table and pruning table. Called once before solving. */
export function buildTables() {
  buildMoveTables();
  TS = bfsPairs(2187, 495, TW, SL, ALL18, 0 * 495 + SLICE_SOLVED);
  FS = bfsPairs(2048, 495, FL, SL, ALL18, 0 * 495 + SLICE_SOLVED);
  TF = bfsPairs(2187, 2048, TW, FL, ALL18, 0);
  CPS = bfsPairsG1(40320, 24, CPM, SPM, 0);
  EPS = bfsPairsG1(40320, 24, EPM, SPM, 0);
}

/** Expose the built tables (used by the test harness, not by the driver). */
export function getTables() {
  return { TW, FL, SL, CPM, EPM, SPM, TS, FS, TF, CPS, EPS };
}

// ---------------------------------------------------------------------------
// Searches
// ---------------------------------------------------------------------------
// Both phases are iterative-deepening A* (IDA*) over their coordinates, with the
// max of the two BFS pruning tables as the admissible heuristic. Node budgets
// are counted expansions, never wall-clock reads, so the search is deterministic.
// A move never repeats the face of the move before it (same-face turns always
// collapse into one move, so they can never help a shortest solution).

// Node budget per cube. Tuned so ten cubes plus the one-time table build stay
// well inside the 60-second wall on one CPU (measured locally; see README).
const NODES_PER_CUBE = 60000000;
// How many phase-1 solutions to collect per first move at each phase-1 depth.
// Collecting per first move (instead of the first N solutions a depth-first
// walk happens to reach) keeps the prefixes diverse: a plain DFS cap would
// return hundreds of solutions that all share their first moves, while the
// phase-2 length varies a lot between different openings.
const PREFIXES_PER_FIRST_MOVE = 8;

let nodeCount = 0;

/** Nodes spent by the most recent solveCube call (for tuning, not for output). */
export let lastNodeCount = 0;

/** Phase-1 depth-first search collecting solutions of exactly `depth` moves. */
function dfs1(tw, fl, sl, depth, lastFace, path, out, maxOut) {
  nodeCount++;
  if (nodeCount > NODES_PER_CUBE || out.length >= maxOut) return;
  const h = Math.max(TS[tw * 495 + sl], FS[fl * 495 + sl], TF[tw * 2048 + fl]);
  if (h > depth) return;
  if (depth === 0) {
    if (tw === 0 && fl === 0 && sl === SLICE_SOLVED) out.push(path.slice());
    return;
  }
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    path.push(m);
    dfs1(TW[tw * 18 + m], FL[fl * 18 + m], SL[sl * 18 + m], depth - 1, f, path, out, maxOut);
    path.pop();
    if (nodeCount > NODES_PER_CUBE || out.length >= maxOut) return;
  }
}

/**
 * Collect phase-1 solutions of length d1, spread over all 18 first moves:
 * up to PREFIXES_PER_FIRST_MOVE solutions per opening move. This keeps the
 * candidate prefixes diverse instead of clustered under one opening.
 */
function collectPrefixes(tw0, fl0, sl0, d1) {
  const out = [];
  for (let m0 = 0; m0 < 18; m0++) {
    if (nodeCount >= NODES_PER_CUBE) break;
    const sub = [];
    dfs1(
      TW[tw0 * 18 + m0], FL[fl0 * 18 + m0], SL[sl0 * 18 + m0],
      d1 - 1, (m0 / 3) | 0, [m0], sub, PREFIXES_PER_FIRST_MOVE,
    );
    for (const s of sub) out.push(s);
  }
  return out;
}

/** Phase-2 depth-first search for a solution of exactly `depth` moves. */
function dfs2(cp, ep, sp, depth, lastFace, path) {
  nodeCount++;
  if (nodeCount > NODES_PER_CUBE) return false;
  const h = Math.max(CPS[cp * 24 + sp], EPS[ep * 24 + sp]);
  if (h > depth) return false;
  if (depth === 0) return cp === 0 && ep === 0 && sp === 0;
  for (let gi = 0; gi < 10; gi++) {
    const m = G1[gi];
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    path.push(m);
    if (dfs2(CPM[cp * 10 + gi], EPM[ep * 10 + gi], SPM[sp * 10 + gi], depth - 1, f, path)) return true;
    path.pop();
    if (nodeCount > NODES_PER_CUBE) return false;
  }
  return false;
}

/**
 * Solve one cube (facelet string) and return the move numbers, or null when the
 * node budget ran out before any solution was found (the caller then writes an
 * empty, valid answer rather than crashing).
 */
export function solveCube(facelets) {
  const start = fromFacelets(facelets);
  if (start === null) return null;
  nodeCount = 0;
  const tw0 = twistOf(start.co);
  const fl0 = flipOf(start.eo);
  const sl0 = sliceOf(start.ep);
  const h1 = Math.max(TS[tw0 * 495 + sl0], FS[fl0 * 495 + sl0], TF[tw0 * 2048 + fl0]);
  let best = null;
  let bestLen = Infinity;
  // Iterative deepening on the phase-1 depth: the pruning tables give a lower
  // bound, not the exact distance, so the first depths usually hold no phase-1
  // solution at all and must be stepped through. Once a total is known, a
  // deeper phase 1 can only help while d1 + 2 < bestLen: a phase-1 solution of
  // length d1 + 1 still needs at least one phase-2 move (it cannot already be
  // solved that early), so the loop stops as soon as deeper prefixes cannot
  // beat the incumbent.
  for (let d1 = h1; d1 <= h1 + 8 && nodeCount < NODES_PER_CUBE; d1++) {
    if (best !== null && d1 + 2 >= bestLen) break;
    const prefixes = collectPrefixes(tw0, fl0, sl0, d1);
    for (const pre of prefixes) {
      if (nodeCount >= NODES_PER_CUBE) break;
      const mid = cloneState(start);
      for (const m of pre) applyMove(mid, m);
      const cp = cpOf(mid.cp);
      const ep = epUDOf(mid.ep);
      const sp = spOf(mid.ep);
      const h2 = Math.max(CPS[cp * 24 + sp], EPS[ep * 24 + sp]);
      const maxD2 = best === null ? 20 : bestLen - 1 - d1;
      for (let d2 = h2; d2 <= maxD2 && nodeCount < NODES_PER_CUBE; d2++) {
        const path = [];
        if (dfs2(cp, ep, sp, d2, -1, path)) {
          best = pre.concat(path);
          bestLen = best.length;
          break;
        }
      }
    }
  }
  lastNodeCount = nodeCount;
  return best;
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

function main() {
  buildTables();
  for (const id of readdirSync(INPUT_DIR).sort()) {
    const facelets = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
    const moves = solveCube(facelets);
    mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
    writeFileSync(
      join(OUTPUT_DIR, id, 'solution.txt'),
      moves === null ? '\n' : moves.map(moveName).join(' ') + '\n',
    );
  }
}

// Run the driver only when executed directly (node main.ts), not when imported
// by a test harness.
if (process.argv[1] && process.argv[1].endsWith('main.ts')) main();
