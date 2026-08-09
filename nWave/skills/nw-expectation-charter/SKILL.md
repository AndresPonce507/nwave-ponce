---
name: nw-expectation-charter
description: Author a short, source-blind expectation charter for one observable delivery slice. Use before DELIVER when a slice has a real user surface.
user-invocable: false
disable-model-invocation: true
---

# Expectation Charter

One charter describes one observable outcome in language a demanding beta user
can test without source code, tests, diffs, or implementation claims. It is
the oracle for Vera's examination, not an implementation plan.

## Required shape

Create one file at `docs/product/expectations/<feature-id>/<intent>.md`.

1. `#` title names the human outcome, not a mechanism.
2. `## Intent` says what the person accomplishes and why.
3. `## Preconditions` gives a clean start recipe and the real surface to use.
4. `## Charter` names what to explore, never click-by-click instructions.
5. `## Expected observations` has at least one positive and one `Negative:`
   observation. A visual charter contains the exact roadmap `u8_observation`.
6. `## Session log (append-only)` has date, examiner, verdict, observations.

## Authoring rules

- An observation is user-visible and falsifiable. "The screen looks finished,
  without decorative clutter or placeholder artifacts" is valid U8 evidence.
- Never ask Vera to inspect a contrast ratio, a token, or a source file. U1 to
  U7 have executable checks; U8 is the human observation.
- Every negative row lies within the slice's breadth. Future work is explicitly
  marked deferred, not used to fail a completed slice.
- The start recipe names the actual target worktree and surface. Do not hand
  Vera a test harness or a pre-computed verdict.
- A backend or CLI outcome can still be observable through its public CLI or
  HTTP surface. A truly non-observable mechanism does not receive a charter;
  it declares a UI N/A rationale in the roadmap.

## Hand-off

The exact charter path and U8 sentence belong in the roadmap quality contract.
After GREEN, the orchestrator runs U1 through U7, dispatches `nw-user-examiner`
with only the charter and start recipe, then has Vera self-record the verdict
with `des-record-examine`. Editing the charter after that record makes the
seal stale and blocks COMMIT evidence.
