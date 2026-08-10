---
name: nw-discuss-elicitation
description: The elicitation floor for the DISCUSS wave. Forces a full picture before requirements are written — 48 questions for a new build, 36 for a new feature, asked as twelve sets of four and split evenly across what it does, how it looks, how it is built, and how it ships. Loaded by nw-discuss.
---

# DISCUSS elicitation floor

Owned by Andres, not by nWave. Set 2026-08-10 because DISCUSS was converging on a slice plan from
too thin a picture — especially on the UI, where "we'll make it look good" was being treated as an
answer, and on architecture, which was being decided in DESIGN without anyone having been asked.

## The floor

| Build shape | Floor | Per group |
|---|---|---|
| **Brand new site, MVP, greenfield product** | **48** | 12 from each of the four groups — three sets of four |
| **New feature on an existing product** | **36** | 9 from each of the four groups — three of four in every set |
| Bug fix, copy change, config change | none | this skill does not apply |

**Evenly split, always.** The four groups are what the thing does, how it looks, how it is built,
and how it ships. A count met entirely out of one group is not a met floor — it is a blind spot with
a number on it. There is no ceiling; go deeper wherever the product is unusual.

Groups A, C and D apply to every build. Group B (how it looks) applies to anything with a
user-facing surface, which is nearly everything. **For genuinely invisible work — a library, a data
job, an internal API with no screen, no email, no PDF, no CLI output — group B is replaced by group
B-alt, at the same weight.** Work that ships an error message a human reads has a surface. Group
B-alt is for work nobody sees, not for work whose UI nobody wants to think about yet.

## The twelve sets — the canonical asking order

`AskUserQuestion` takes four at a time, so the floor is built as **twelve sets of four, three per
group**. Each group carries two core sets plus one that closes a gap the original eight left open.
Ask them in this order; each set assumes the one before it.

| # | Set | Group | The four |
|---|---|---|---|
| 1 | **Why this exists** | A | what it is for, in one sentence a stranger would understand · what the person actually wants out of it · what the features have to ultimately accomplish · what success looks like, and what it is happy to do badly |
| 2 | **The person and the moment** | A | who and where they are · what they do today and why it is bad · the moment that makes this better · what makes them quit in ten seconds |
| 3 | **Behaviour and the states nobody specs** | A | the one behaviour that, if wrong, makes the rest worthless · empty, first run, no data · error, in their words · stale, partial, or offline |
| 4 | **The screen: what, where, and in what order** | B | the one thing readable at a glance one-handed · what is deliberately absent and where it lives instead · the primary action, or none, and where the thumb is · reading order and what carries rank |
| 5 | **Theme, device, and feel** | B | the feel in three words, then ground, accent, and what the accent MEANS · the contrast bar and the type scale · the real device and the byte budget · does anything move, and what does the motion tell them |
| 6 | **Addresses and reach** | B | what the addresses are and whether each stands on its own cold · what a shared or bookmarked link shows a stranger · keyboard and focus order · screen reader and semantic structure |
| 7 | **Data and truth** | C | where the data comes from and whether it is real, derived, or assumed · the single source of truth for each value · what computes at build time vs request time vs in the client · what state exists and who may write it |
| 8 | **Seams, failure, and promises** | C | the seam this plugs into, and whether it exists or we are inventing it · what breaks when a dependency is slow, down, or lying · the security or privacy boundary · what we promise the user, and where that promise is enforced in the DATA rather than the UI |
| 9 | **Reuse and blast radius** | C | what already exists that does most of this · whether we are extending, wrapping or replacing it, and what the original knew that we might not · what we would rebuild by accident · what else depends on what we are changing, and how we would find out we broke it |
| 10 | **Scope and slicing** | D | the thinnest end-to-end slice that is useful alone · the walking skeleton, and whether it touches every layer · what is explicitly out of scope and where it lands instead · what we are deferring and the trigger to pick it up |
| 11 | **Done and risk** | D | what done means as an observable, not a checklist · how we know it worked after it ships · the riskiest assumption and the cheapest way to test it first · what would make us roll it back |
| 12 | **Who else, and who carries it** | D | who else has to say yes before this ships · who operates it after launch and what wakes them at 3am · what is monitored, and how we would learn it broke without a person reporting it · the legal, privacy or retention constraint |

**New build, MVP, website, demo: answer all four in every set. That is 48, twelve per group.**

**A new feature on an existing product asks the SAME twelve sets, scoped differently — three
questions per set, 36 in all.** It is not the new-build list with one dropped from each set. A
feature never re-asks what the product already settled; it asks how this fits what exists, what it
touches, and what it could break. The feature phrasing is below, and the printable card is at
`~/Desktop/nwave-discuss-36-questions-feature.pdf`.

| Set | A feature asks |
|---|---|
| 1 Why this feature exists | what the person can do after this ships that they cannot today · what they are hitting now that made it worth building · what success looks like for this feature |
| 2 The person and the moment | which existing users this is for and which are unaffected · where in their day it happens · what would make them ignore it entirely |
| 3 Behaviour and the states | the one behaviour that if wrong makes it worthless · what it shows before there is data · whether it fails the way the rest of the product already fails |
| 4 Where it lives on screen | new screen or into one that exists · what moves, shrinks or goes to make room · whether it adds a primary action that competes with one already there |
| 5 Fitting the design system | which existing components it uses as they are · whether it needs a token, pattern or state the system lacks · what it looks like at the narrowest supported width on the real device |
| 6 Addresses and reach | whether it adds or changes an address, and whether each stands alone cold · what a link shows someone arriving from outside · whether keyboard and screen reader inherit the existing patterns or invent one |
| 7 Data and truth | what data it needs and whether it is real, derived or assumed · whether it adds a source of truth or reads one · build, request or client, and whether that matches the rest |
| 8 Seams, failure, promises | what seam it plugs into and whether it fits without widening it · what breaks when a dependency is slow, down or lying · what new promise it makes and where that is enforced in the data |
| 9 Reuse and blast radius | what already does most of this and why it is not enough · what existing code changes and what depends on that · how we would find out we broke something that used to work |
| 10 Scope and slicing | the thinnest version useful on its own · what is out of scope and where it lands · what is deferred and the trigger to resume |
| 11 Done and risk | done as an observable · riskiest assumption and the cheapest test · what would make us roll back, and whether it can roll back alone |
| 12 Who else, who carries it | who needs to know it shipped · what can now page somebody at 3am · what changes legally, for privacy, or for retention |

**Set 9 is the one people skip, and it is the difference between a feature and an incident.**

Dropping a whole set is never how you get to 36 — that is how a blind spot gets a number on it.

**Set 1 is first on purpose.** Asking who the person is before asking what the thing is for gets the
order backwards: every later answer is judged against the point, so the point goes first. A build
that cannot answer set 1 in plain language does not have a scoping problem, it has a product
problem, and no amount of the other forty-four questions will find it.

### Why sets 1, 6, 9 and 12 exist

They were added 2026-08-10 after the original eight shipped and two of their gaps drew blood on a
real build:

- **Set 6 (addresses)** — a confirmation page rendered nothing on a cold load, because it only ever
  existed as a side effect of an in-app transition. A surfer who pulled to refresh right after
  submitting saw a blank screen. Nothing in the original eight asked whether an address can stand on
  its own, and no roadmap step owned that route. Caught by an examiner eight steps late.
- **Set 6 (reach)** — the original questions covered contrast and "never colour alone" and stopped
  there. Keyboard, focus order and screen reader were the half of WCAG-AA nobody was asked about.
- **Set 1 (why this exists)** — the original eight opened on who the person is, which reads as
  foundational and is not. A build can answer "a surfer at dawn with one bar" perfectly and still
  have nobody able to say in one sentence what the site is FOR. Andres moved it to first position
  on 2026-08-10: everything else is judged against the point, so the point goes first.
- **Set 9 (reuse)** — the original asked what seam we plug into but never what already does most of
  this job, which is the question that stops a rebuild.
- **Set 12 (who else)** — no stakeholder and no on-call question existed for visible work.

The numbered bank below is the deeper pool. Pull from it when a set's four are already answered by
the repo, when the product is unusual, or when an answer opens something the four did not cover.

## How to ask

Batch them. Use `AskUserQuestion`, up to 4 per call, and **lead every question with a recommended
option marked `(Recommended)`** — Andres wants a recommendation, not a survey. He answers fast when
the default is obvious and overrides when it isn't.

Two things keep this from becoming ceremony:

9. **Never ask what the repository already answers.** Read first: the project `CLAUDE.md`, the
   design-token file, existing architecture docs and ADRs, the shipped components, prior
   `feature-delta.md` files. A derived answer counts fully toward the floor — record it as
   `derived from <file>` with the value you found.
10. **Ask the genuinely open ones out loud.** Anything where two readings produce materially
   different work goes to Andres. Anything with an obvious industry-standard answer gets the
   standard, recorded as a stated assumption, and moves on.

A question that is genuinely not applicable is written down with a one-line reason. It does **not**
count and does **not** lower its group's quota — you make it up elsewhere in the same group.

Record every answer, derived or asked, under `## Wave: DISCUSS / [REF] Elicitation` in
`feature-delta.md`. That section is the evidence the floor was met.

---

# GROUP A — what it does

The deeper pool behind sets 1, 2 and 3. The twelve canonical questions are in the sets table above;
these are what you pull from when one of the four is already answered by the repo, when the product
is unusual, or when an answer opens something the four did not cover.

**Set 1 — why this exists.** Ask these before anything else. A build that cannot answer them in
plain language does not have a scoping problem, it has a product problem.

1. What is this for, in one sentence a stranger with no context would understand?
2. What does the person actually want out of it? Not what they will click. What they want.
3. What do the features ultimately have to accomplish? If they all shipped and that did not happen, we built the wrong thing.
4. What does success look like, concretely, and how would we know six months from now?
5. What is the ONE thing this must do brilliantly, and what is it happy to do badly?
6. Who is this deliberately NOT for?
7. Why does this deserve to exist when the alternative already does?
8. If you could only ship one feature and nothing else, which, and why that one?

**Set 2 — the person and the moment.**

9. Who is the person using this, concretely? Their situation, not a persona label.
10. Where are they physically, and what is the light, the noise, the hurry?
11. What are they trying to accomplish, in their words, not the system's?
12. What do they do today instead, and what specifically is bad about it?
13. What single moment would make them say this is better?
14. What would make them abandon it in the first ten seconds?

**Set 3 — behaviour, and the states everyone forgets.**

15. What is the one behaviour that, if it were wrong, would make the rest worthless?
16. What does the system do that the person never sees but depends on?
17. **Empty:** first run, no data ever. What do they see, and does it teach them anything?
18. **Loading:** what shows, for how long, and does the layout shift when data lands?
19. **Error:** what went wrong, in their words, and what can they do about it?
20. **Partial or stale:** does it say so plainly, or quietly show the most flattering reading?
21. **Offline or degraded:** what still works?
22. What is the worst thing that happens if this is silently wrong rather than visibly broken?

**Words and voice.** Was set 3 until 2026-08-10, when "why this exists" took its place. Pull these
whenever the product's voice is unusual, multilingual, or legally constrained. The mechanical half —
no em dashes, no English on a non-English surface, no machine text reaching a reader — is now held
by `check-copy-surface.mjs`, which is why this was the safest set to demote to the pool.

23. What language or languages does this speak, and is one of them the only one at launch?
24. Who writes the words, and in what voice? Name it concretely enough that someone else could match it.
25. What must this never sound like? List the specific tells: jargon, corporate hedging, em dashes, anything that reads as machine-written.
26. What must a machine never say out loud to a person here: a raw timestamp, an internal code, a field name, a placeholder, an untranslated string?
27. Are there strings that come verbatim from somewhere else and may never be reworded? Where do they live?

# GROUP B — how it looks

Applies to anything with a user-facing surface. and take at
least one from each of the four sub-areas so the group is not all colour or all layout.

**The surface: what is displayed, and where**
15. What is the ONE thing readable without scrolling, at a glance, one-handed?
16. What sits immediately below it, and what earns a scroll rather than the first screen?
17. What is deliberately NOT here, and where does it live instead?
18. Is there a primary action — exactly one, or none? Where is it relative to the thumb?
19. What do they see the instant after they act: same screen changed, new screen, confirmation?

**Organisation and layout**
20. What is the reading order, and does the visual weight match it?
21. List, card, table, form, dashboard, or document? Why that and not the next one down?
22. If it is a list, what carries rank — position, size, colour, a bar, a number? Can you tell first from fifth at arm's length?
23. Density: airy and confident, or compact and information-dense? Who is that choice for?
24. What is the widest thing on the page, and what happens to it at 320 px?

**Theme, colour and type**
25. What should this FEEL like in three words, before any colour is named?
26. Is there an existing palette or token file this must obey? If yes, most of this sub-area is derived.
27. Light, dark, or both? System preference only, or a manual toggle?
28. What is the ground colour, and is it a chosen neutral or an inherited grey?
29. What is the single accent, and what does it MEAN when it appears?
30. Semantic colours — good, warning, critical — and are they distinct from the accent?
31. What contrast bar are we holding? AA is the floor; outdoors or direct sun needs more, measured against the real rendered backdrop, not white.
32. Typeface pairing and a real type scale, or are sizes being picked one at a time?

**Device reality and feel**
33. What device is this actually used on most? Not the one we develop on.
34. What is the cheapest, slowest phone that must still feel fine?
35. What is the byte budget per document and per route on a first visit?
36. Touch targets: is 44 px the floor, and does anything fall under it?
37. Does anything move? If so, what does the motion TELL them that stillness would not?
38. What is the perceived-speed target, and is `prefers-reduced-motion` honoured by removing motion or by having none?

**Addresses and reach** (added 2026-08-10)
39. What are the addresses, and can each one stand on its own when somebody lands on it cold — reload, fresh tab, bookmark?
40. What does a shared link show a stranger who has none of the local state the app built up?
41. What does the back button do from each screen, and can a person get out of anything as easily as they got in?
42. Keyboard: what is the focus order, is focus always visible, and can everything be reached without a pointer?
43. Screen reader: what does the structure announce? Headings in order, labels on controls, live regions for anything that changes without a page load.
44. What happens on a slow connection or a cold cache — does the page degrade to something readable, or to nothing?

# GROUP B-alt — output craft, for genuinely invisible work only

Replaces group B entirely, same weight.

39. Who or what consumes this output, and in what shape?
40. What does a failure look like to the caller, and is it actionable?
41. What is logged, at what level, and who reads it at 3am?
42. What is the contract, and what happens to callers when it changes?
43. What is the performance envelope, and what is the cost envelope?
44. How does a caller tell "no results" from "I could not answer"?
45. What is the retry and idempotency story?
46. What does this look like in a runbook when it pages someone?

# GROUP C — how it is built

The architecture questions that otherwise get decided silently in DESIGN. Pick 6 (feature) or 8
(new build).

47. Where does the data come from, and is it real, derived, or assumed?
48. What is the source of truth for each value, and is there exactly one?
49. What is computed at build time versus request time versus in the client, and why there?
50. What state exists, where does it live, and who is allowed to write it?
51. What is the seam this feature plugs into, and does it already exist or are we inventing it?
52. What existing component does this extend, and what would we be rebuilding by accident?
53. What is the failure mode when a dependency is slow, down, or lying?
54. What is the migration or backfill story, if any, and who runs it?
55. What is the security or privacy boundary here — what must never cross it?
56. What are we promising the user, and where is that promise enforced in the data rather than in the UI?
57. What does this cost to run, and what happens to that number at ten times the traffic?
58. What is the rollback if this ships wrong?

**Reuse, before anything gets built twice** (added 2026-08-10)
59. What already exists in this codebase that does most of this job?
60. Are we extending it, wrapping it, or replacing it — and if replacing, what did the original know that we might not?
61. What would we be rebuilding by accident if nobody looked?
62. What else depends on the thing we are about to change, and how would we find out if we broke it?

# GROUP D — how it ships

Scope, slicing, risk, done.

59. What is explicitly out of scope, and where does it land instead?
60. What is the thinnest end-to-end slice that is genuinely useful on its own?
61. What is the walking skeleton, and does it touch every layer?
62. What must be true for this to be done — the observable, not the checklist?
63. How will we know it worked after it ships? What are we measuring?
64. What existing thing does this touch that could break?
65. What is the riskiest assumption, and what is the cheapest way to test it first?
66. What are we deliberately deferring, and what is the trigger to pick it back up?
67. Who else needs to know this shipped?
68. What would make us roll this back?
69. What is the one thing most likely to make this take twice as long as we think?

**Who else, and who carries it afterwards** (added 2026-08-10)
70. Who else has to say yes before this can ship, and have they seen it?
71. Who operates this after launch, and what wakes them up at 3am?
72. What is monitored, and how would we learn this broke without a person reporting it?
73. Is there a legal, privacy or retention constraint here — terms, consent, how long data is kept, whose data it is?
74. What does support need to know, and where would they look when someone asks?

---

## The UI contract block — what makes this executable

Prose cannot be checked by a script. So the token-bearing answers from group B are ALSO recorded as
a fenced `ui-contract` block inside the Elicitation section, in this exact shape:

````
```ui-contract
themes: [light, dark]
ground: "#0B2E36"
ground_dark: "#0B2E36"
accent: "#22B8CF"
accent_means: "the one action worth taking"
semantic:
  good: "#2FA36B"
  warning: "#C98A12"
  critical: "#C4453C"
contrast_floor: 7.0
contrast_floor_rationale: "read outdoors at dawn, AA is not enough"
type_scale: [12, 14, 16, 20, 26, 34]
type_faces: { display: "system-ui", body: "system-ui", data: "ui-monospace" }
token_file: src/styles/tokens.css
```
````

Every entry is a value, never an adjective — that is mandate U7, and values are what make the block
comparable to the shipped tokens. `token_file` names where DESIGN must put them.

**`scripts/check-design-contract.mjs` reads this block and the named token file and fails the build
when they disagree**, or when the contrast floor drops below AA. It runs in the `ui` job. That is
the executable half of this skill: the question bank makes you decide, the block records the
decision in a form a machine can read, and the gate makes DESIGN honour it. A design that quietly
ships a different accent, a lighter ground, or a lower contrast floor now reds the build instead of
depending on someone noticing.

Invisible work omits the block and says so in one line. The gate skips a feature with no block; it
fails a feature with a block that lies.

## Reviewer gate

`nw-product-owner-reviewer` blocks handoff when:

- the total is below the floor (36 feature, 48 new build)
- **any group is below its quota** — an uneven 48 is not a met floor
- a user-facing feature skipped set 6 entirely: an address that cannot stand on its own, or a surface nobody asked about keyboard and screen reader, is the shape that ships broken and passes every test
- a user-facing feature has no group B answers, or declares itself invisible without saying why
- an answer is recorded as derived but names no source file
- a feature with a visual surface records no `ui-contract` block
- the UI answers contradict the shipped tokens without an ADR saying why

"Andres declined to specify, standard applied: X" is a valid answer and counts. An unasked question
is not.
