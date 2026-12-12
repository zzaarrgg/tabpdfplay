"""
Download GuitarSet (Xi et al., ISMIR 2018; CC BY 4.0) from Zenodo: the annotations and
the mono microphone recordings, about 700 MB, into eval/guitarset/data/.

    uv run --project server/transcribe python eval/guitarset/download.py
"""
import sys
import urllib.request
import zipfile
from pathlib import Path

RECORD = "https://zenodo.org/api/records/3371780/files/{}/content"
DATA = Path(__file__).resolve().parent / "data"
PARTS = {"annotation.zip": "annotation", "audio_mono-mic.zip": "audio"}


def main() -> int:
    DATA.mkdir(exist_ok=True)
    for name, folder in PARTS.items():
        target = DATA / folder
        if target.is_dir() and any(target.iterdir()):
            print(f"{folder}/ already there")
            continue
        archive = DATA / name
        if not archive.exists():
            print(f"downloading {name}…", flush=True)
            tmp = archive.with_suffix(".part")
            urllib.request.urlretrieve(RECORD.format(name), tmp)
            tmp.rename(archive)
        print(f"unpacking {name}…", flush=True)
        with zipfile.ZipFile(archive) as z:
            z.extractall(target)
        archive.unlink()
    print(f"GuitarSet is in {DATA}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
