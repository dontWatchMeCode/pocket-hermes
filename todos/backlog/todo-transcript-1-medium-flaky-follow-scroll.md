---
id: 1
section: transcript
status: todo
severity: medium
---

# Live-edge follow can switch itself off during a fast stream

## Problem

`tests/transcript-scroll.browser.mjs` (live-edge step after "Simulate a streaming turn",
~lines 106–121) times out intermittently: 4 of 5 runs under machine load in the QA loop
review, 1 of 6 on an idle machine. On failure the viewport sits ~185px above the bottom and
`following` has latched `false`.

Suspected cause (`app/components/chat/Transcript.vue`, `onScroll` ~204, `toBottom` ~160,
`scheduleBottom` ~178): once `interacted` is set, the scroll event fired by the follow's own
`scrollTop` write can be measured after the content has grown again, so
`following = atBottom(element)` reads false although the reader never scrolled away.
Repro seen in review: during a streaming turn at the bottom, `pointerdown` plus a small
programmatic scroll latches following off, and later growth is no longer followed.

User impact: a fast reply can stop auto-following even though the reader stayed at the bottom.

Not confirmed: whether the flake also happens on `c2eb421` (the follow code is unchanged since
then). Compare repeated isolated runs on base and head before changing behaviour.

## Plan

- [ ] Reproduce reliably (repeat the harness step, or a focused browser check that streams
      while at the bottom after an input event).
- [ ] Ignore scroll events caused by the follow's own write: remember the `scrollTop` it set
      (as `heldTop` does for the scroll hold) and only re-evaluate `following` when the
      position differs; alternatively re-evaluate only on real input or `scrollend`.
- [ ] Keep: scrolling away still stops following; a click or downward wheel at the bottom
      still doesn't.
- [ ] Harness: live-edge step passes 10/10 runs, including under load.
- [ ] Update the follow description in `docs/plan.md` if the rule changes.
