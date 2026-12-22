# Local speech-to-text for Discord voice notes (fallback when Scribe is unavailable).
# Usage: <venv python> scripts/transcribe.py <audio file> [language] -> prints the text
# ffmpeg decodes (faster-whisper's PyAV decoder breaks with newer PyAV: "unexpected keyword argument 'metadata_errors'").
import subprocess
import sys

import numpy as np
from faster_whisper import WhisperModel

language = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2].strip() else None  # None = auto-detect

pcm = subprocess.run(
    ["ffmpeg", "-nostdin", "-loglevel", "error", "-i", sys.argv[1], "-f", "s16le", "-ac", "1", "-ar", "16000", "-"],
    check=True,
    capture_output=True,
).stdout
audio = np.frombuffer(pcm, np.int16).astype(np.float32) / 32768.0

model = WhisperModel("small", device="cpu", compute_type="int8", cpu_threads=4)
segments, _ = model.transcribe(audio, language=language, beam_size=5, vad_filter=True)
print(" ".join(s.text.strip() for s in segments).strip())
