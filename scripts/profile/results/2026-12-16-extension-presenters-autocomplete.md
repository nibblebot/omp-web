# Extension presenters and autocomplete vs main (2026-12-16)

Working tree on `main` at `ac304e39` with the extension autocomplete (`extensionCompletions`, the `state` frame's `extensionAutocomplete`), transcript presenters (`presentation` on tool, message and `todo_reminder` events, `presentations` on history frames) and the web Todo Backend row, against a detached `ac304e39` worktree. Same host, default pinning, no `--cpuprofile`/`--heap`. Transport-relevant changes: `historyFrames` takes an optional per-message presentation lookup, and every forwarded event passes through `presentedWireEvent` after `toWireEvent`. The profile sessions register no presenter and no autocomplete provider, so both paths take their early return: `presentedWireEvent` returns the same event object, and `historyPresentations` answers undefined, so `historyFrames` builds no map and its single-frame check and chunking see the same frames as before.

## Quick runs (1 rep)

Liveness ok. 313 metrics: 43 improved, 41 regressed, 82 within noise, all low confidence (n<3). The flags on the history-priming path were `s1-history reconnect.reattach-primed.ms` 7.89 → 10.3 (+30.7%), `reconnect.resume.ms` 0.464 → 0.698 (+50.5%) and `s1-history-large attach.completed.primed.max.ms` 70.7 → 74.9 (+5.9%); `s3-tools rtt.load.p95/p99` rose 150 to 240% while its `rtt.idle` tails fell by as much.

## Re-measures

- `--scenario s1-history,s3-tools --reps 3 --duration 10`: 98 metrics, 3 regressed, 44 within noise. `reconnect.reattach-primed.ms` 7.68 → 7.81 (within noise), `s3-tools rtt.load.p95` 17.1 → 15.0 (improved). The regressions were `s3-tools cpu.fleet.ms` 260 → 270 and the two figures derived from it: one 10 ms tick of the CPU counter, on a fleet whose code did not change.
- `--scenario s1-history,s1-history-large --reps 5`: 96 metrics, 1 regressed, 51 within noise, 2 improved.
  - Attach and resume, within noise: `attach.ttff.ms` 3.62 → 3.65, `attach.primed.ms` 6.60 → 6.67, `reconnect.reattach-primed.ms` 7.47 → 7.68 (s1-history) and 63.4 → 65.5 (s1-history-large), `reconnect.resume.ms` 0.43 → 0.57 and 0.538 → 0.609, the primed maxima +30% and +13% inside bands of 7.4 and 21 ms.
  - Session CPU unchanged: `cpu.s1.ms` 3730 → 3730 (s1-history), 1400 → 1420 (s1-history-large).
  - Memory: `s1-history rss.s1.peak-MiB` 675 → 742 (+9.9%, band 65.7) is the one regression, but the same metric fell 576 → 508 in the quick run and `s1-history-large rss.s1.peak-MiB` fell 763 → 709 in this run; peak RSS follows GC timing, and the zero-presenter path allocates nothing per message beyond an array iterator.

## Conclusion

No measurable transport or priming cost with no presenter registered. The quick-run flags on the history path did not hold at 3 and 5 reps. Not measured: the cost with presenters registered (the profile has no extension), which is one presenter call per presented block live and per tool call and presented message on each history build.
