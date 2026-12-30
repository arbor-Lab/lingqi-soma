"""Compare timbre/pitch of synthesized voice samples against the reference clip.

usage: python voice_analyze.py <wav> [<wav> ...]
Prints median F0 (Hz), spectral centroid (Hz) and duration for each file.
"""
import sys
import wave

import numpy as np


def read_wav(path):
    with wave.open(path, "rb") as w:
        sr = w.getframerate()
        ch = w.getnchannels()
        sw = w.getsampwidth()
        raw = w.readframes(w.getnframes())
    if sw == 2:
        data = np.frombuffer(raw, dtype=np.int16).astype(np.float64) / 32768.0
    elif sw == 4:
        data = np.frombuffer(raw, dtype=np.int32).astype(np.float64) / 2147483648.0
    else:
        raise SystemExit(f"unsupported sample width {sw}")
    if ch > 1:
        data = data.reshape(-1, ch).mean(axis=1)
    return sr, data


def median_f0(sig, sr, fmin=70.0, fmax=400.0, frame=0.04, hop=0.02):
    n = int(frame * sr)
    h = int(hop * sr)
    lo = int(sr / fmax)
    hi = int(sr / fmin)
    out = []
    for start in range(0, max(0, len(sig) - n), h):
        seg = sig[start:start + n]
        if np.sqrt(np.mean(seg ** 2)) < 0.02:
            continue
        seg = seg - seg.mean()
        corr = np.correlate(seg, seg, mode="full")[n - 1:]
        if corr[0] <= 0:
            continue
        corr = corr / corr[0]
        window = corr[lo:hi]
        if not len(window):
            continue
        idx = int(np.argmax(window)) + lo
        if corr[idx] < 0.3:
            continue
        out.append(sr / idx)
    return float(np.median(out)) if out else float("nan")


def centroid(sig, sr):
    if len(sig) < 1024:
        return float("nan")
    spec = np.abs(np.fft.rfft(sig * np.hanning(len(sig))))
    freqs = np.fft.rfftfreq(len(sig), 1 / sr)
    total = spec.sum()
    return float((spec * freqs).sum() / total) if total else float("nan")


for path in sys.argv[1:]:
    sr, sig = read_wav(path)
    print(
        f"{path}\n  sr={sr} dur={len(sig)/sr:.2f}s f0={median_f0(sig, sr):.1f}Hz "
        f"centroid={centroid(sig, sr):.0f}Hz"
    )
