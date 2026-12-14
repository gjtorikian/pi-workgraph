# Ideation Learnings

Generalizable spec-gap and interview patterns captured from completed
ideation projects. Intake reads this file so recurring gaps inform future
questioning and spec generation. Each entry is dated and cites its
evidence; treat entries as hints, never as a substitute for gate evidence.

## 2026-11-20 — proof-of-success

- **Pattern**: Specs told the builder to edit `CHANGELOG.md` by hand, but this repo writes it only in release commits, from commit messages.
  **Evidence**: Phases 1, 2 and 4 each logged a spec deviation ("CHANGELOG was not edited", "Release note — CHANGELOG is not hand-edited", "Files outside the spec's table"); the reviewer raised the same low finding on each.
  **Spec/interview implication**: Check how release notes are produced during the interview. State a breaking change in the spec as a required commit subject (`feat(scope)!:`) and a `BREAKING CHANGE:` footer naming the removed key and its replacement, not as a changelog edit.
