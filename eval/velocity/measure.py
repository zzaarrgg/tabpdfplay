"""
Note levels for web/scripts/velocity.ts: how loud each note's start is, in dB, measured as the
server measures notes of recordings (tabpdfplay_transcribe.cli measure_levels).

    python eval/velocity/measure.py audio notes.json out.json

audio: any file ffmpeg reads (decoded to mono 22.05 kHz, as the server does);
notes.json: [{start, pitch}, ...]; out.json gets one level per note.
"""

import json
import sys
import tempfile
from pathlib import Path

from tabpdfplay_transcribe.cli import NoteSpectrum, extract_audio, measure_levels, read_wav


def main(audio: str, notes_path: str, out_path: str) -> None:
    notes = [{"start": n["start"], "pitch": n["pitch"]} for n in json.loads(Path(notes_path).read_text())]
    with tempfile.TemporaryDirectory() as tmp:
        wav = Path(tmp) / "audio.wav"
        extract_audio(Path(audio), wav, None)
        y, sr = read_wav(wav)
    measure_levels(NoteSpectrum(y, sr), notes)
    Path(out_path).write_text(json.dumps([n["level"] for n in notes]))


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    main(*sys.argv[1:])
