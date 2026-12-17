# Third-party notices

Office Python modules and the editable video runner were extracted from ChatECNU Work, Copyright ECNU contributors, under MIT. Their deterministic implementations are maintained here for the shared runtime. Compatibility module names and template markers remain to read historical files.

This package's new original contributions use Mulan PSL v2; historical MIT grants remain in LICENSE-MIT (see LICENSING.md). Remotion and its renderer/bundler/media/captions packages retain the Remotion license and their applicable commercial-use terms; our project-code license does not replace those terms. Mediabunny 1.55.5 retains MPL-2.0 and its own distributed license; no relicensing is implied. React/React DOM, python-docx, openpyxl, python-pptx, pypdf, ReportLab, Pillow and their dependencies retain their respective licenses. Deployments must keep their dependency notices and locked runtime inventory.

The TokenWorks Windows build includes Chrome Headless Shell 149.0.7790.0 from Google's Chrome for Testing archive. The original `ABOUT` and `LICENSE.headless_shell` files remain beside its executable under `media/browser/chrome-headless-shell-win64`; its archive URL and SHA-256 are pinned by the edition's `media-browser.lock.json`.

The Windows build also bundles whisper.cpp v1.9.5 and the multilingual Whisper tiny q5_1 model. Their URLs and SHA-256 values remain in `lib/transcription-components.js`; the model is pinned to ggerganov/whisper.cpp commit `5359861c739e955e79d9a303bcbc70fb988958b1`. Original MIT notices are retained in `media/transcription/WHISPER-CPP-LICENSE.txt` from ggml-org/whisper.cpp v1.9.5 and `WHISPER-MODEL-LICENSE.txt` from openai/whisper license commit `6e3be77e1a105e59086e3e21ff5f609fd6fa89a5`.

The six BGM recordings are made with the included AI-assisted original score and deterministic oscillator/noise synthesis, without third-party sound recordings or samples. See `media/BGM-USAGE.md`; they are not described as automatically public domain. School marks, vendor voices and credentials are not redistributed by this package.
