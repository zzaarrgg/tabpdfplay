# State, 2026-12-20

- **Goal:** milestone 4, a local image reader that copes with low-res and scan-like tab. Done; results in
  `docs/low-res-and-scans.md`. Branch `claude/project-thread-cu2kpz`.
- **Decisions:** the network runs in plain TypeScript (no new dependency); the held-out songs (`TEST` in
  `scripts/train-image-digits.py`) and Paranoid are scored, do not tune on them; the cleaner's network
  (`scripts/tab-digits.onnx`) is unchanged.
- **Open:**
  - Low-res pages: 5 of 85 held-out tab lines not found, 1 of 37 on the tuning songs. Open items now tracked in `docs/loose-ends.md`.
  - Opened in the app (2026-12-21): a low-res and a scan-like page are found, cleaned and read.
  - Raw magazine pages straight into the app were not measured.
- **Known:** 3 `transcribeService` tests fail on Windows (`spawn EFTYPE`, a fake script that only starts on Unix).
