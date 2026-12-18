# Attribution

The application and the original synthesized exercise are available under the [MIT License](LICENSE).

The Nocturne preview in the README features a frame from [Ilona Skowrońska’s performance](https://www.youtube.com/watch?v=gIrNZxDOYUY). The project’s MIT license excludes the performance footage.

Both bundled demo sharing cards include screenshots of the public player rendering the original synthesized exercise. The home card also includes a guitar illustration created for this project. The exercise card pairs the tablature with the corresponding frame from the animated fretboard.

The original Python modules in [runner/engine](runner/engine) derive from the public [guitar transcription skill](https://github.com/Robinnnnn/skills). The original modules are available under [The Unlicense](runner/engine/UNLICENSE). The bundled local instructions link to a specific upstream Git revision.

The checkout uses the unmodified [OpenRouter Ink glyph](https://openrouter.ai/brand/logos/transparent/glyph/svg/glyph-ink.svg) from [OpenRouter’s brand assets](https://openrouter.ai/brand). The project’s MIT license excludes the OpenRouter mark.

The distributed typefaces retain their SIL Open Font License 1.1 notices in [public/fonts](public/fonts). They include Crimson Text, IBM Plex Mono, Instrument Sans and Pixelify Sans.

The installation downloads additional software with its own license terms. These include [Spotify Basic Pitch](https://github.com/spotify/basic-pitch), [PyGuitarPro](https://github.com/Perlence/PyGuitarPro), [pretty-midi](https://github.com/craffel/pretty-midi), [yt-dlp](https://github.com/yt-dlp/yt-dlp), [FFmpeg](https://ffmpeg.org/legal.html), [Deno](https://github.com/denoland/deno) and [Wrangler](https://github.com/cloudflare/workers-sdk). The container builds from upstream images and package repositories. Consult those distributions when redistributing a built image.

The audio runner downloads the [GAPS checkpoint](https://huggingface.co/xavriley/midi-transcription-models/blob/b7bec65a2b860aca72856b0feef58b5df407b777/guitar-gaps-paper-version-12200_iterations.pth) and uses the [pinned transcription decoder](https://github.com/xavriley/piano_transcription_inference/tree/7568dc7f78b625e40cf9776e2806d164006610e3). The model weights are fetched separately and verified by digest. Artist names and outbound links identify the original performers. Their recordings and official arrangements are not bundled with the application.

The Windows desktop app (see [docs/desktop.md](docs/desktop.md)) runs the same GAPS checkpoint converted to ONNX by [scripts/export-gaps-onnx.py](scripts/export-gaps-onnx.py) and published on this fork's `modelos` release, the MIT-licensed [Demucs](https://github.com/facebookresearch/demucs) htdemucs_6s model in a [WebGPU ONNX export](https://huggingface.co/kramp/htdemucs-6s-webgpu-onnx), [ONNX Runtime Web](https://github.com/microsoft/onnxruntime), [alphaTab](https://github.com/CoderLine/alphaTab) and Spotify Basic Pitch. Their weights and code keep their own licenses.
