# Playback loudness

**Playback with velocity** plays each note of a recording's tab as loud as it was heard.
Notes are measured the same way in the recording and in what the app plays: dB of the
note's pitch and two harmonics over the 12-58 ms after it starts (`measure_levels` in
`server/transcribe/tabpdfplay_transcribe/cli.py`; `measure.py` here runs it on any audio).

`web/scripts/velocity.ts` renders with the app's own synthesizer (alphaSynth, offline, with
`web/public/soundfont/sonivox.sf2`). Needs ffmpeg and the server's Python environment.

```sh
# How loud the synth plays each velocity, pitch and guitar sound: rewrites
# web/src/playback/synthLevels.ts (about 15 s). Re-run after changing the soundfont.
npm -w web run eval:velocity -- calibrate

# Play a saved project's recording as tab, at one velocity and as loud as it was heard, and
# report how closely the notes' levels follow the recording's. Levels are measured afresh,
# so projects transcribed before levels were measured can be checked too.
npm -w web run eval:velocity -- compare ../my-song.tabplay.json --program 24   (paths from web/)
```

`compare` reports, over the notes struck: the correlation of their levels with the
recording's, the spread of the difference, and the same for the change from each note to
the next (how well the playback follows the player's note-to-note dynamics), with the size
of those changes against the recording's. Results are in `design.md` (Loudness and
confidence on the tab).
