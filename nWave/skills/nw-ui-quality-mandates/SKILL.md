---
name: nw-ui-quality-mandates
description: UI quality mandates for every user-visible delivery slice. Use in DISCUSS, DESIGN, DISTILL, and DELIVER whenever the slice ships pixels.
user-invocable: false
disable-model-invocation: true
---

# UI Quality Mandates

Working pixels that look unfinished are not done. Apply this skill to every
user-visible slice from its first requirement through its source-blind exam.
Backend and CLI-only work records an explicit UI N/A rationale instead.

## The eight mandates

| ID | Obligation | Executable proof |
|---|---|---|
| U1 | Text clears WCAG AA against the real rendered backdrop in every shipped theme. | Built-artifact contrast check. |
| U2 | The declared smallest width has no horizontal scroll, clipping, or overlapping controls. | Browser check at declared viewport, 390px by default. |
| U3 | Interactive targets meet platform minimums and primary phone actions are reachable. | Browser or built-DOM size check. |
| U4 | Motion honours `prefers-reduced-motion` and never delays first meaningful content. | Static style or browser check. |
| U5 | Loading, empty, error, and success states are designed user outcomes. | Real scenario for each applicable state. |
| U6 | Type uses a declared scale, line heights, and rhythm that survive the longest language. | Token/static check. |
| U7 | Color, spacing, radius, elevation, and motion use named tokens. | Token/static check. |
| U8 | Hierarchy, spacing, and type do the work. Effects earn their place and name a fallback. | Source-blind charter observation. |

U1 through U7 are executable checks. U8 is deliberately examined by a person
through the running surface. Do not replace it with a screenshot assertion.

## Per-slice contract

For every user-visible roadmap step, record all of the following before
DELIVER starts:

```json
{
  "slice_id": "slice-03",
  "surface_classification": "user-visible",
  "charter_path": "../expectations/example.md",
  "u8_observation": "The page looks finished without decorative clutter or placeholder artifacts.",
  "ui_checks": {
    "U1": ["npm", "run", "test:ui", "--", "--u1"],
    "U2": ["npm", "run", "test:ui", "--", "--u2"],
    "U3": ["npm", "run", "test:ui", "--", "--u3"],
    "U4": ["npm", "run", "test:ui", "--", "--u4"],
    "U5": ["npm", "run", "test:ui", "--", "--u5"],
    "U6": ["npm", "run", "test:ui", "--", "--u6"],
    "U7": ["npm", "run", "test:ui", "--", "--u7"]
  }
}
```

Commands are argv arrays, never shell strings. They run after GREEN in a
credential-free environment. A non-visual step instead declares
`surface_classification: non-visual` and a concrete `non_visual_rationale`.

The upgraded classic DES gate refuses a visible step's COMMIT evidence unless
all U1 through U7 checks pass and Vera records a fresh source-blind PASS whose
charter contains the exact U8 observation. There is no retrospective polish
pass.

## Wave responsibilities

| Wave | Must do |
|---|---|
| DISCUSS | Name the use environment and observable visual outcome. |
| DESIGN | Specify tokens, viewport, state design, contrast pairs, motion, and expensive-material fallbacks. |
| DISTILL | Add `ui` requirement rows and author executable U1-U7 tests through the built surface. Create the charter with a U8 observation. |
| DELIVER | Never edit ATs during GREEN. Run U1-U7 after GREEN, then dispatch Vera before COMMIT. |

## Refusals

- Contrast calculated against white when the shipped backdrop is not white.
- "Works on my laptop" in place of the smallest-width proof.
- A happy path with framework-default empty or error state.
- Raw hex or ad-hoc spacing in components where tokens should exist.
- Uniform blur, glass, gradient, or shadow used as a substitute for hierarchy.
- A U8 assertion that pretends a machine measured taste.
