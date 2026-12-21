# State, 2026-12-20

- **Goal:** milestone 4, a local image reader that copes with low-res and scan-like tab. Done; results in
  `docs/low-res-and-scans.md`. Branch `claude/project-thread-cu2kpz`.
- **Decisions:** the network runs in plain TypeScript (no new dependency); the held-out songs (`TEST` in
  `scripts/train-image-digits.py`) and Paranoid are scored, do not tune on them; the cleaner's network
  (`scripts/tab-digits.onnx`) is unchanged.
- **Open:**
  - Clean held-out pages lost 9 of 1216 beats; look for the cause on the tuning songs (`dev`).
  - Low-res pages: 5 of 85 held-out tab lines not found, 1 of 37 on the tuning songs. Open items now tracked in `docs/loose-ends.md`.
  - Not opened in the app's window yet; a page cleaned by `findTab` is shown cleaned.
  - Raw magazine pages straight into the app were not measured.
- **Known:** 3 `transcribeService` tests fail on Windows (`spawn EFTYPE`, a fake script that only starts on Unix).
