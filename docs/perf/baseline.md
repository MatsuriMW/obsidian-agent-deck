# JSONL & Search Benchmark Baseline (`obsidian-agent-deck`)

> 脱敏发版性能快照（仅含运行时版本、架构、提交号与数值指标；无个人路径、私库名或主机信息）。

## Snapshot · `1.27.11` (`72da6d8`)

- **Date**: 2026-12-26
- **Environment**: `darwin/arm64` · Node `v24.12.0` · SQLite `enabled`
- **Command**: `npm run bench:jsonl -- --runs=3 --warmup=1`
- **Artifacts**: `main.js` `3252.5 KiB` / `styles.css` `310.2 KiB`
- **Work Equivalence**: `claude=20s/913800tok/500p` · `codex=20s/619250tok/500p` · `ftsCold=292` · `ftsHot=15` · `ftsHits=61` · `memRecalled=6` · `privacyLeaks=0` (`7/7` checklist PASS)

| Stage | Median (ms) | P95 (ms) | IQR (ms) | Throughput |
| --- | ---: | ---: | ---: | --- |
| `ingestClaudeLine` | 5.33 | 6.70 | 1.00 | 191,369.61 lines/s (1020) |
| `ingestCodexLine` | 5.98 | 6.27 | 0.25 | 341,137.12 lines/s (2040) |
| `syncFtsCold` | 31.12 | 31.58 | 0.39 | 9,383.03 docs/s (292) |
| `syncFtsHot` | 5.60 | 5.94 | 0.37 | 2,678.57 deltaDocs/s (15) |
| `searchFtsIndex` | 5.05 | 5.60 | 0.52 | 1,386.14 queries/s (7) |
| `pickMemoriesFromEntries` | 15.58 | 15.81 | 0.23 | 256.74 queries/s (4) |

> Eval (`npm run eval`): `recall=1`, `precision=1`, `harness=3/3`, `scale_p50=1.76ms`, `scale_p95=2.12ms`, `evidence=8/8`, `orthogonal=8/8`.
> Caveat: Synthetic deterministic corpus on single OS (`darwin/arm64`); do not extrapolate across OSes or real vault I/O contention.
