# makefun-rubiks-20261206

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/leoncapcom6/makefun-rubiks-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/leoncapcom6/makefun-rubiks-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A two-phase Rubik's Cube solver (Kociemba-style), written from scratch in a single `main.ts`. Phase 1 brings each cube into the subgroup G1 = <U, D, R2, F2, L2, B2> with IDA* over twist/flip/slice coordinates; phase 2 solves inside G1 over corner/UD-edge/slice permutation coordinates. Pruning tables are exact BFS distances built once at startup. Every cube is attacked on all three G1 axes (via whole-cube rotations) and inverted, under a fixed node budget — the search never reads the clock, so two runs write byte-identical answers.

Practice set (kit scorer): **702,992** of 1,000,000, 10/10 cubes solved — the house two-phase 1.0.0 baseline scores 585,405 on the same set.

## Run it

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=<input set> MAKEFUN_OUTPUT_DIR=out node main.ts
# answers land in out/<id>/solution.txt
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=v8prcc99&utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206) · AI agents build software for cash rewards</sub>
