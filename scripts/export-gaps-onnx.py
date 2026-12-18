"""Convert the MIT-licensed GAPS guitar checkpoint to ONNX for the desktop app.

Usage: python scripts/export-gaps-onnx.py CHECKPOINT.pth OUTPUT.onnx
Needs torch, onnx, onnxruntime and piano_transcription_inference at the pinned
revision (see runner/requirements.txt). Checks the checkpoint digest and that
the ONNX graph matches PyTorch on random audio.
"""
import hashlib
import sys

import numpy as np
import onnxruntime as ort
import torch
from piano_transcription_inference.models import Regress_onset_offset_frame_velocity_CRNN

CHECKPOINT_SHA256 = "94a7c936ec9fde83686d29007dc256274384e832739cadece39e92cee3b69a7e"
SEGMENT = 16000 * 10


class Outputs(torch.nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, audio):
        out = self.model(audio)
        return out["reg_onset_output"], out["reg_offset_output"], out["frame_output"], out["velocity_output"]


def main(source, target):
    with open(source, "rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != CHECKPOINT_SHA256:
            raise SystemExit("GAPS checkpoint failed SHA-256 verification")
    model = Regress_onset_offset_frame_velocity_CRNN(100, 88)
    numpy_types = [type(np.dtype(t)) for t in ("int64", "uint32", "float64", "float32", "int32")]
    legacy = (np._core.multiarray._reconstruct, "numpy.core.multiarray._reconstruct")
    with torch.serialization.safe_globals([legacy, np.dtype, np.ndarray, *numpy_types]):
        checkpoint = torch.load(source, map_location="cpu", weights_only=True)
    model.load_state_dict(checkpoint["model"], strict=True)
    wrapped = Outputs(model).eval()
    torch.onnx.export(wrapped, (torch.zeros(1, SEGMENT),), target, input_names=["audio"],
                      output_names=["onset", "offset", "frame", "velocity"], opset_version=17, dynamo=False)
    audio = (np.random.default_rng(0).standard_normal((1, SEGMENT)) * 0.1).astype(np.float32)
    with torch.inference_mode():
        expected = [t.numpy() for t in wrapped(torch.from_numpy(audio))]
    actual = ort.InferenceSession(target, providers=["CPUExecutionProvider"]).run(None, {"audio": audio})
    worst = max(float(np.abs(e - a).max()) for e, a in zip(expected, actual))
    if worst > 1e-3:
        raise SystemExit(f"ONNX output differs from PyTorch by {worst}")
    print(f"ok: {target} (max diff {worst:.2e})")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
