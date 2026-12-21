"""Hear the notes and beats in an audio or video file.

    tabpdfplay-transcribe INPUT --json-out notes.json [--audio-out audio.m4a]
                            [--detector basic-pitch|guitar] [--device auto]

Writes JSON matching shared/src/transcribe/detection.ts:
    {version, duration, notes: [{start, end, pitch, velocity, level, rise, phaseMin, phaseMean}],
     beats, downbeats, device, detector, beatNotes (with --detector guitar)}

- ffmpeg reads any audio or video file and gives mono 22.05 kHz audio (and, with
  --audio-out, a small mono AAC copy that TabPdfPlay keeps in saved projects).
- Basic Pitch (Spotify) finds the notes. Its ONNX model runs with onnxruntime: on a Mac
  through Core ML (GPU / Neural Engine), elsewhere on the CPU.
- Or, with --detector guitar, a model trained on guitar recordings does (guitar.py).
  Basic Pitch's notes are then given as beatNotes, as the beat is counted from those.
- Each of Basic Pitch's notes has its attack measured (rise, phase): whether its pitch really starts anew or
  was already ringing. The note detector often splits a ringing note in two when another
  string is struck; the arranger joins those (shared/src/transcribe/repeats.ts).
- beat_this (CPJKU) finds beats and bar starts, with PyTorch on the Mac GPU (MPS), CUDA
  or the CPU.

Progress and errors go to stderr; stdout carries only the JSON (when --json-out isn't given).
"""

from __future__ import annotations

import argparse
import contextlib
import functools
import json
import logging
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

SAMPLE_RATE = 22050
# Guitar range with room for low tunings: about A1 (55 Hz) to past fret 24 on high e.
MIN_FREQ = 55.0
MAX_FREQ = 1500.0


def log(msg: str) -> None:
    print(f"[transcribe] {msg}", file=sys.stderr, flush=True)


class TranscribeError(Exception):
    pass


# ---------------------------------------------------------------------------
# Audio


def ffmpeg_bin() -> str:
    exe = os.environ.get("FFMPEG_BIN") or shutil.which("ffmpeg")
    if not exe:
        raise TranscribeError("ffmpeg was not found. Install it (macOS: brew install ffmpeg) or set FFMPEG_BIN.")
    return exe


def extract_audio(src: Path, wav: Path, m4a: Path | None) -> None:
    """Decode `src` to mono 22.05 kHz WAV, and optionally a mono AAC copy, in one pass."""
    cmd = [ffmpeg_bin(), "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i", str(src)]
    cmd += ["-map", "0:a:0", "-vn", "-ac", "1", "-ar", str(SAMPLE_RATE), "-c:a", "pcm_s16le", str(wav)]
    if m4a:
        cmd += ["-map", "0:a:0", "-vn", "-ac", "1", "-c:a", "aac", "-b:a", "64k", "-movflags", "+faststart", str(m4a)]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        msg = r.stderr.strip().splitlines()
        if any("matches no streams" in line for line in msg):
            raise TranscribeError("This file has no audio track.")
        raise TranscribeError("ffmpeg could not read this file: " + (msg[-1] if msg else "unknown error"))


def read_wav(path: Path):
    import soundfile as sf

    audio, sr = sf.read(str(path), dtype="float32", always_2d=False)
    if audio.ndim > 1:
        audio = audio.mean(axis=1)
    return audio, sr


# ---------------------------------------------------------------------------
# Devices


def torch_device(requested: str) -> str:
    import torch

    if requested != "auto":
        return requested
    if torch.backends.mps.is_available():
        return "mps"
    if torch.cuda.is_available():
        return "cuda"
    return "cpu"


def onnx_providers(requested: str) -> list[str]:
    import onnxruntime as ort

    available = ort.get_available_providers()
    wanted = {
        "auto": ["CoreMLExecutionProvider", "CUDAExecutionProvider", "CPUExecutionProvider"],
        "mps": ["CoreMLExecutionProvider", "CPUExecutionProvider"],
        "cuda": ["CUDAExecutionProvider", "CPUExecutionProvider"],
        "cpu": ["CPUExecutionProvider"],
    }.get(requested, ["CPUExecutionProvider"])
    return [p for p in wanted if p in available] or ["CPUExecutionProvider"]


# ---------------------------------------------------------------------------
# Notes (Basic Pitch)


@contextlib.contextmanager
def quiet_imports():
    """basic_pitch logs a warning for each optional backend it can't import."""
    root = logging.getLogger()
    level = root.level
    root.setLevel(logging.ERROR)
    try:
        yield
    finally:
        root.setLevel(level)


def detect_notes(wav: Path, device: str) -> tuple[list[dict], str]:
    with quiet_imports():
        import onnxruntime as ort
        from basic_pitch import FilenameSuffix, build_icassp_2022_model_path
        from basic_pitch.inference import Model, predict

    model_path = build_icassp_2022_model_path(FilenameSuffix.onnx)
    model = Model(model_path)
    providers = onnx_providers(device)
    if providers != ["CPUExecutionProvider"]:
        # basic_pitch always opens ONNX models on the CPU; reopen with the faster provider.
        model.model = ort.InferenceSession(str(model_path), providers=providers)
    used = model.model.get_providers()[0].replace("ExecutionProvider", "").lower()

    # basic_pitch prints progress to stdout, which may be carrying our JSON.
    with contextlib.redirect_stdout(sys.stderr):
        _, _, events = predict(
            str(wav),
            model,
            onset_threshold=0.5,
            frame_threshold=0.3,
            minimum_note_length=58.0,  # ms: fast runs on guitar are short
            minimum_frequency=MIN_FREQ,
            maximum_frequency=MAX_FREQ,
            multiple_pitch_bends=False,
            melodia_trick=True,
        )
    notes = [
        {
            "start": round(float(start), 4),
            "end": round(float(end), 4),
            "pitch": int(pitch),
            "velocity": round(min(1.0, max(0.0, float(amp))), 3),
        }
        for start, end, pitch, amp, _bends in events
    ]
    notes.sort(key=lambda n: (n["start"], -n["pitch"]))
    return notes, used


# ---------------------------------------------------------------------------
# Attacks

ATTACK_HOP = 256  # samples: 11.6 ms at 22.05 kHz
REPEAT_GAP = 0.03  # seconds; as in shared/src/transcribe/repeats.ts


class NoteSpectrum:
    """A constant-Q spectrum of the recording (3 bins a semitone from C1), for measuring notes."""

    LOWEST, PER_SEMITONE = 24, 3

    def __init__(self, audio, sr: int):
        import numpy as np
        import librosa

        n_bins = 96 * self.PER_SEMITONE
        with quiet_imports():
            self.spec = np.abs(
                librosa.cqt(
                    np.asarray(audio, dtype=np.float32),
                    sr=sr,
                    hop_length=ATTACK_HOP,
                    fmin=librosa.midi_to_hz(self.LOWEST),
                    n_bins=n_bins,
                    bins_per_octave=12 * self.PER_SEMITONE,
                )
            )
        self.sr = sr

    def frame(self, t: float) -> int:
        return int(round(t * self.sr / ATTACK_HOP))

    def energy(self, pitch: int, f0: int, f1: int) -> float:
        """Mean over frames f0..f1 of the pitch and two harmonics (weighted 1, 0.6, 0.4)."""
        import numpy as np

        n_bins, frames = self.spec.shape
        f0, f1 = max(0, f0), min(frames, f1)
        if f1 <= f0:
            return 0.0
        total = 0.0
        for harmonic, weight in ((1, 1.0), (2, 0.6), (3, 0.4)):
            b = int(round((pitch - self.LOWEST + 12 * np.log2(harmonic)) * self.PER_SEMITONE))
            if b + 1 < n_bins:
                total += weight * float(self.spec[max(0, b - 1) : b + 2, f0:f1].max(axis=0).mean())
        return total


def measure_levels(spectrum: NoteSpectrum, notes: list[dict]) -> None:
    """
    Add to each note `level`: how loud its start was, in dB: its pitch and two harmonics over
    the 12-58 ms after it starts. The detectors' own velocities say little about this (Basic
    Pitch's correlate 0.40 with it on the Forcione recording; the guitar model's are all but
    constant), and it can be measured the same way on what the app plays back, which is how
    playback is matched to the recording (web/src/playback/synthLevels.ts).
    """
    import numpy as np

    for n in notes:
        f = spectrum.frame(n["start"])
        n["level"] = round(20 * float(np.log10(max(spectrum.energy(n["pitch"], f + 1, f + 5), 1e-9))), 1)


def measure_attacks(audio, sr: int, notes: list[dict], spectrum: NoteSpectrum | None = None) -> None:
    """
    Add to each note what tells a real pluck from a ringing note heard again (evaluated on
    GuitarSet, eval/guitarset):
      rise: how much louder its pitch (with two harmonics) is in the 45 ms after its start
            than in the 45 ms before. A pluck rises; a ringing string doesn't.
      phaseMin, phaseMean: per harmonic (1-3), the vibration's phase is followed from 60 to
            10 ms before the start and extrapolated over 10-60 ms after; the mean error in
            radians (0: the same vibration carries on; about pi/2: it started afresh).
            Measured only for repeats (same pitch starting as the last ends); pi/2 for
            other notes, which never need it.
    """
    import numpy as np
    import librosa
    from scipy.signal import butter, hilbert, sosfiltfilt

    if not notes:
        return
    y = np.asarray(audio, dtype=np.float32)
    energy = (spectrum or NoteSpectrum(audio, sr)).energy

    sos_cache: dict[tuple[int, int], object] = {}

    def band(pitch: int, harmonic: int):
        """Band-pass filter around this pitch's harmonic (None above the range)."""
        key = (pitch, harmonic)
        if key not in sos_cache:
            f = float(librosa.midi_to_hz(pitch)) * harmonic
            lo, hi = f * 2 ** (-0.6 / 12), f * 2 ** (0.6 / 12)
            sos_cache[key] = None if hi >= sr / 2 - 50 else butter(2, [lo, hi], btype="band", fs=sr, output="sos")
        return sos_cache[key]

    # Phase is needed only for repeats: a note starting as one of the same pitch ends.
    last: dict[int, dict] = {}
    repeats = set()
    for n in sorted(notes, key=lambda n: n["start"]):
        prev = last.get(n["pitch"])
        if prev is not None and n["start"] - prev["end"] < REPEAT_GAP:
            repeats.add(id(n))
        last[n["pitch"]] = n

    # Filtered over 1 s either side of the start: the filters' responses die away well
    # within that, so this matches filtering the whole recording.
    pad = int(sr * 1.0)
    errors: dict[int, list[float]] = {id(n): [] for n in notes}
    for n in notes:
        if id(n) not in repeats:
            continue
        t = n["start"]
        b0, b1, a0, a1 = (int(round((t + d) * sr)) for d in (-0.06, -0.01, 0.01, 0.06))
        if b0 < 0 or a1 >= len(y):
            continue
        s0, s1 = max(0, b0 - pad), min(len(y), a1 + pad)
        for h in (1, 2, 3):
            sos = band(n["pitch"], h)
            if sos is None:
                continue
            ph = np.angle(hilbert(sosfiltfilt(sos, y[s0:s1].astype(np.float64))))
            k, c = np.polyfit(np.arange(b0, b1), np.unwrap(ph[b0 - s0 : b1 - s0]), 1)
            err = np.angle(np.exp(1j * (ph[a0 - s0 : a1 - s0] - (k * np.arange(a0, a1) + c))))
            errors[id(n)].append(float(np.abs(err).mean()))

    for n in notes:
        t, p = n["start"], n["pitch"]
        f = int(round(t * sr / ATTACK_HOP))
        n["rise"] = round(min(99.0, energy(p, f + 1, f + 5) / max(energy(p, f - 5, f - 1), 1e-6)), 3)
        errs = errors[id(n)] or [np.pi / 2]
        n["phaseMin"] = round(min(errs), 3)
        n["phaseMean"] = round(float(np.mean(errs)), 3)


# ---------------------------------------------------------------------------
# Beats (beat_this)


@functools.lru_cache(maxsize=2)
def beat_tracker(dev: str):
    from beat_this.inference import Audio2Beats

    return Audio2Beats(checkpoint_path="final0", device=dev, dbn=False)


def detect_beats(audio, sr: int, device: str) -> tuple[list[float], list[float], str]:
    dev = torch_device(device)
    try:
        tracker = beat_tracker(dev)
        beats, downbeats = tracker(audio, sr)
    except Exception as e:  # MPS lacks some operators on older macOS / PyTorch
        if dev == "cpu":
            raise
        log(f"beat tracking on {dev} failed ({e}); using the CPU")
        dev = "cpu"
        tracker = beat_tracker(dev)
        beats, downbeats = tracker(audio, sr)
    return [round(float(b), 4) for b in beats], [round(float(d), 4) for d in downbeats], dev


# ---------------------------------------------------------------------------


def transcribe(src: Path, audio_out: Path | None, device: str, detector: str = "basic-pitch") -> dict:
    if not src.is_file():
        raise TranscribeError(f"File not found: {src}")
    with tempfile.TemporaryDirectory(prefix="tabpdfplay-") as tmp:
        wav = Path(tmp) / "audio.wav"
        t0 = time.monotonic()
        extract_audio(src, wav, audio_out)
        audio, sr = read_wav(wav)
        duration = len(audio) / sr
        if duration < 0.5:
            raise TranscribeError("The recording is too short.")
        log(f"audio: {duration:.1f}s decoded in {time.monotonic() - t0:.1f}s")

        t0 = time.monotonic()
        notes, note_device = detect_notes(wav, device)
        log(f"notes: {len(notes)} found on {note_device} in {time.monotonic() - t0:.1f}s")

        t0 = time.monotonic()
        spectrum = NoteSpectrum(audio, sr)
        measure_attacks(audio, sr, notes, spectrum)
        measure_levels(spectrum, notes)
        log(f"attacks and levels: measured in {time.monotonic() - t0:.1f}s")

        beat_notes = None
        if detector == "guitar":
            from .guitar import detect_guitar_notes

            # These get no attacks measured: those feed the arranger's clean-up, which was
            # fitted to Basic Pitch's mistakes and gains nothing here.
            t0 = time.monotonic()
            beat_notes = notes
            try:
                notes, note_device = detect_guitar_notes(audio, sr, torch_device(device), log)
            except OSError as e:
                raise TranscribeError(f"The guitar model could not be loaded ({e}). It is downloaded from huggingface.co the first time.") from e
            log(f"guitar notes: {len(notes)} found on {note_device} in {time.monotonic() - t0:.1f}s")
            measure_levels(spectrum, notes)

        t0 = time.monotonic()
        beats, downbeats, beat_device = detect_beats(audio, sr, device)
        log(f"beats: {len(beats)} beats, {len(downbeats)} bars on {beat_device} in {time.monotonic() - t0:.1f}s")

    return {
        "version": 1,
        "duration": round(duration, 3),
        "notes": notes,
        "beats": beats,
        "downbeats": downbeats,
        "device": f"notes: {note_device}, beats: {beat_device}",
        "detector": detector,
        **({"beatNotes": beat_notes} if beat_notes is not None else {}),
    }


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="tabpdfplay-transcribe", description=__doc__.split("\n\n")[0])
    ap.add_argument("input", type=Path, help="audio or video file")
    ap.add_argument("--json-out", type=Path, help="where to write the notes and beats (default: stdout)")
    ap.add_argument("--audio-out", type=Path, help="also write the audio as mono AAC (.m4a)")
    ap.add_argument("--device", default=os.environ.get("TRANSCRIBE_DEVICE", "auto"), choices=["auto", "cpu", "mps", "cuda"])
    ap.add_argument("--detector", default="basic-pitch", choices=["basic-pitch", "guitar"], help="what finds the notes")
    args = ap.parse_args(argv)

    try:
        result = transcribe(args.input, args.audio_out, args.device, args.detector)
    except TranscribeError as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    text = json.dumps(result, separators=(",", ":"))
    if args.json_out:
        args.json_out.write_text(text)
    else:
        sys.stdout.write(text + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
