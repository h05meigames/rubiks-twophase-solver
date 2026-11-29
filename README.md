# Rubik's Cube Solver — Two-Phase (Kociemba-style), from scratch

[![bounty](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/h05meigames/rubiks-twophase-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/h05meigames/rubiks-twophase-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)

An original two-phase Rubik's Cube solver in a single `main.ts` (Node 22, no
dependencies), written from scratch for the make.fun bounty
[Build the best Rubik's Cube solver, 29 November 2026](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129).

Try make.fun: https://make.fun/r/0ene8b3q

## How it works

- **Cubie model** — 8 corners (permutation + orientation mod 3) and 12 edges
  (permutation + orientation mod 2), with the six face turns derived from the
  cube's geometry.
- **Phase 1** — an IDA* search drives the cube into the subgroup G1 (all
  orientations zero, the four middle-slice edges back in the slice) over the
  coordinates corner-twist (2187), edge-flip (2048) and slice positions (495),
  guided by three pruning tables built by breadth-first search at startup:
  (twist, slice), (flip, slice) and (twist, flip).
- **Phase 2** — a second IDA* finishes the cube inside G1 (only U/D quarter
  turns and R/L/F/B half turns) over corner permutation (40320), U/D-edge
  permutation (40320) and slice permutation (24), guided by two more BFS
  pruning tables.
- **Short solutions** — phase-1 prefixes are collected spread over all 18
  opening moves (so the candidates stay diverse), and phase 2 is run on each
  with an improving bound, keeping the shortest total.
- **Deterministic** — the search is budgeted by counted nodes, never by the
  wall clock, so two runs on the same set write byte-identical outputs. No
  network, no files outside `/bot`, `/input`, `/output` and `/tmp`.

## Run it

```sh
# On the practice set from the kit:
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` reads `/input/<id>/cube.txt` for `i001`..`i010` and writes
`/output/<id>/solution.txt` for each. One run over the whole set takes about
4 seconds (including the one-time table build) — well inside the 60-second
wall.

## Results (practice set, kit scorer)

| instance | moves | points |
|----------|------:|-------:|
| i001 | 16 | 812.5 |
| i002 | 22 | 571.9 |
| i003 | 22 | 524.0 |
| i004 | 21 | 555.6 |
| i005 | 20 | 712.0 |
| i006 | 20 | 592.0 |
| i007 | 22 | 524.0 |
| i008 | 19 | 698.6 |
| i009 | 22 | 623.1 |
| i010 | 21 | 608.2 |

**Score 622,181** (house baseline two-phase 1.0.0: 564,967). A 30-cube random
stress test (16–18-move scrambles) solved 30/30, averaging 20.2 moves.

## License

MIT — see [LICENSE](LICENSE).
