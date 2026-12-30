"""Per-connection speech state. Only the read-only ONNX sessions are shared."""

from functools import lru_cache
from pathlib import Path

import numpy as np
import onnxruntime as ort


@lru_cache(maxsize=2)
def _model(name):
    options = ort.SessionOptions()
    options.intra_op_num_threads = options.inter_op_num_threads = 1
    return ort.InferenceSession(
        str(Path(__file__).parent / "models" / f"{name}.onnx"),
        options,
        providers=["CPUExecutionProvider"],
    )


def _mel_filters():
    # Whisper's 80 area-normalized Slaney triangles for a 400 point FFT.
    log_step = np.log(6.4) / 27
    mel = np.linspace(0, 15 + np.log(8) / log_step, 82)
    hz = np.where(mel < 15, mel * 1000 / 15, 1000 * np.exp((mel - 15) * log_step))
    ramps = hz[:, None] - np.arange(201) * 40
    slopes = np.diff(hz)[:, None]
    triangles = np.maximum(0, np.minimum(-ramps[:-2] / slopes[:-1], ramps[2:] / slopes[1:]))
    return (triangles * (2 / (hz[2:] - hz[:-2]))[:, None]).astype(np.float32)


_FILTERS = _mel_filters()
_WINDOW = np.hanning(401)[:-1].astype(np.float32)


def probability(pcm):
    # Eight seconds of 16 kHz mono, left padded, normalized as in Smart Turn v3.
    samples = np.frombuffer(pcm, dtype=np.float32)[-128000:]
    x = np.pad(samples, (128000 - len(samples), 0))
    x = (x - x.mean()) / np.sqrt(x.var() + 1e-7)
    frames = np.lib.stride_tricks.sliding_window_view(np.pad(x, 200, mode="reflect"), 400)
    power = np.abs(np.fft.rfft(frames[:-1:160] * _WINDOW)) ** 2
    mel = np.log10(np.maximum(1e-10, np.einsum("mf,tf->mt", _FILTERS, power)))
    features = (np.maximum(mel, mel.max() - 8) + 4) / 4
    return float(
        _model("smart").run(None, {"input_features": features[None].astype(np.float32)})[0].item()
    )


class Detector:
    def __init__(self):
        self.vad = _model("silero")
        _model("smart")
        self.memory = np.zeros((2, 1, 128), dtype=np.float32)
        self.buf = np.zeros(64, dtype=np.float32)
        self.audio = bytearray()
        self.active = False

    def speech(self, pcm):
        # The browser always sends 960 samples at 24 kHz. Average each pair
        # of adjacent samples across the 3:2 rate conversion.
        values = np.frombuffer(pcm, dtype="<i2").astype(np.float32).reshape(-1, 3)
        x = (2 * values[:, [0, 2]] + values[:, 1:2]).reshape(-1) / (3 * 32768)
        self.audio.extend(x.tobytes())
        del self.audio[:-512000]
        self.buf = np.concatenate((self.buf, x))
        speech = False
        while self.buf.size >= 576:
            p, self.memory = self.vad.run(
                None,
                {
                    "input": self.buf[None, :576],
                    "state": self.memory,
                    "sr": np.array(16000, dtype=np.int64),
                },
            )
            self.buf = self.buf[512:]
            self.active = p.item() >= (0.35 if self.active else 0.5)
            speech |= self.active
        return speech
