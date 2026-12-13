"""The guitar note detector: a piano transcription model retrained on guitar recordings
(Riley et al., "GAPS", ISMIR 2024), as an alternative to Basic Pitch.

The network and its note decoding come from the piano-transcription-inference package
(Kong et al.); the weights (about 100 MB) are downloaded from Hugging Face on first use.
"""

from __future__ import annotations

import contextlib
import functools
import hashlib
import io
import math
import os
import urllib.request
from pathlib import Path

REPO = "xavriley/midi-transcription-models"
# Pinned, and checked by hash: the weights are a pickle, and other versions score differently.
REVISION = "b7bec65a2b860aca72856b0feef58b5df407b777"
FILE = "guitar-gaps-paper-version-12200_iterations.pth"
SHA256 = "94a7c936ec9fde83686d29007dc256274384e832739cadece39e92cee3b69a7e"

SAMPLE_RATE = 16000
FRAMES_PER_SECOND = 100
PITCHES = 88  # from A0
SEGMENT = 10 * SAMPLE_RATE
BATCH = 4
ONSET, OFFSET, FRAME = 0.3, 0.3, 0.1  # the model's own thresholds
LEVEL = 10 ** (-30 / 20)  # average (RMS) level to give the model: -30 dB of full scale
MAX_GAIN = 100.0  # 40 dB: don't turn near-silence up into noise


def weights_path(log) -> Path:
    """The weights file, downloading it the first time."""
    given = os.environ.get("GUITAR_MODEL")
    if given:
        return Path(given).expanduser()
    cache = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache") / "tabpdfplay"
    path = cache / FILE
    if path.is_file():
        return path
    log("downloading the guitar model (about 100 MB, once)")
    cache.mkdir(parents=True, exist_ok=True)
    part = path.with_suffix(f".{os.getpid()}.part")
    digest = hashlib.sha256()
    try:
        with urllib.request.urlopen(f"https://huggingface.co/{REPO}/resolve/{REVISION}/{FILE}", timeout=60) as r, part.open("wb") as f:
            while chunk := r.read(1 << 20):
                digest.update(chunk)
                f.write(chunk)
        if digest.hexdigest() != SHA256:
            raise OSError("the file was not what was expected")
        part.replace(path)
    finally:
        part.unlink(missing_ok=True)
    return path


@functools.lru_cache(maxsize=2)
def load_model(path: Path, dev: str):
    import numpy as np
    import numpy._core.multiarray as multiarray  # also there in numpy 1.26
    import torch
    from piano_transcription_inference.models import Regress_onset_offset_frame_velocity_CRNN

    # weights_only: never run code from the file. It holds a few numpy values beside the
    # weights, saved under numpy's old module name.
    allowed = [
        (multiarray._reconstruct, "numpy.core.multiarray._reconstruct"),
        (multiarray.scalar, "numpy.core.multiarray.scalar"),
        np.ndarray,
        np.dtype,
        *(getattr(np.dtypes, n) for n in dir(np.dtypes) if n.endswith("DType")),
    ]
    with torch.serialization.safe_globals(allowed):
        state = torch.load(path, map_location="cpu", weights_only=True)["model"]
    model = Regress_onset_offset_frame_velocity_CRNN(frames_per_second=FRAMES_PER_SECOND, classes_num=PITCHES)
    loaded = model.load_state_dict(state, strict=False)
    # The spectrogram's fixed filters may be missing; they are computed.
    if loaded.unexpected_keys or any("extractor" not in k for k in loaded.missing_keys):
        raise RuntimeError("the guitar model's weights don't fit it")
    return model.eval().to(dev)


def set_level(audio):
    """The whole recording turned up or down to the level the model works at. It hears
    level as it is, and misses notes in recordings much louder than its training ones."""
    import numpy as np

    rms = float(np.sqrt(np.mean(np.square(audio, dtype=np.float64)))) if len(audio) else 0.0
    return audio * np.float32(min(LEVEL / rms, MAX_GAIN)) if rms > 0 else audio


def run_model(audio, model, dev: str) -> dict:
    """The model's outputs for the whole recording: 10 s at a time, half overlapping, keeping
    the middle of each stretch."""
    import numpy as np
    import torch

    total = max(1, math.ceil(len(audio) / SEGMENT))
    padded = np.zeros(total * SEGMENT, dtype=np.float32)
    padded[: len(audio)] = audio
    hop = SEGMENT // 2
    starts = range(0, len(padded) - SEGMENT + 1, hop)
    frames = SEGMENT * FRAMES_PER_SECOND // SAMPLE_RATE
    quarter = frames // 4
    out: dict[str, list] = {}
    for b in range(0, len(starts), BATCH):
        batch = np.stack([padded[s : s + SEGMENT] for s in starts[b : b + BATCH]])
        with torch.no_grad():
            result = model(torch.from_numpy(batch).to(dev))
        for key, value in result.items():
            for i, seg in enumerate(value.cpu().numpy()):
                first, last = b + i == 0, b + i == len(starts) - 1
                out.setdefault(key, []).append(seg[0 if first else quarter : frames if last else 3 * quarter])
    length = len(audio) * FRAMES_PER_SECOND // SAMPLE_RATE + 1
    return {key: np.concatenate(parts)[:length] for key, parts in out.items()}


def detect_guitar_notes(audio, sr: int, dev: str, log) -> tuple[list[dict], str]:
    """Notes as detect_notes gives them, and the device used. `dev`: cpu, mps or cuda."""
    import librosa

    path = weights_path(log)
    y = set_level(librosa.resample(audio, orig_sr=sr, target_sr=SAMPLE_RATE))
    try:
        output = run_model(y, load_model(path, dev), dev)
    except Exception as e:  # MPS lacks some operators on older macOS / PyTorch
        if dev == "cpu":
            raise
        log(f"finding notes on {dev} failed ({e}); using the CPU")
        dev = "cpu"
        output = run_model(y, load_model(path, dev), dev)

    from piano_transcription_inference.utilities import RegressionPostProcessor

    decoder = RegressionPostProcessor(
        FRAMES_PER_SECOND,
        classes_num=PITCHES,
        onset_threshold=ONSET,
        offset_threshold=OFFSET,
        frame_threshold=FRAME,
        pedal_offset_threshold=0.2,
    )
    with contextlib.redirect_stdout(io.StringIO()):
        events, _ = decoder.output_dict_to_midi_events(output)
    notes = [
        {
            "start": round(max(0.0, float(e["onset_time"])), 4),
            "end": round(max(0.0, float(e["offset_time"])), 4),
            "pitch": int(e["midi_note"]),
            "velocity": round(min(1.0, max(0.0, e["velocity"] / 128)), 3),
        }
        for e in events
    ]
    notes.sort(key=lambda n: (n["start"], -n["pitch"]))
    return notes, dev
