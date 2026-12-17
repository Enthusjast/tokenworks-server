# Knowledge Studio

[简体中文](README.md)

Bundled with TokenWorks, using the current workspace, conversations and school models. Studio and chat share Office, preview, speech and media services.

| Output | Formats |
| --- | --- |
| Reports | DOCX, PDF, Markdown |
| Presentations | PPTX, PDF, HTML |
| Tables | XLSX, CSV |
| Mind maps | PNG, SVG, Markdown |
| Quizzes and flashcards | Interactive pages, Markdown, PDF |
| Audio and video | WAV, MP4, subtitles |

Open Studio from the sidebar, select sources and choose an output. Generation sends required material to the selected model; opening Studio does not start a generation task. Citations link back to workspace files.

Office files use the official viewer. Check complex layouts in Office or WPS. Database queries run in the bundled Node process. Python, Office, Chromium, FFmpeg and Whisper ship with the installer. Local text-to-speech is unavailable on Linux.

Source lives here and in `packages/artifact-services`. Keep the existing package split; versions are in their manifests. The repository build assembles both packages without separate npm publication.

[Development](docs/DEVELOPMENT.md) · [Usage](docs/USAGE.md) · [Code license](LICENSING.md) · [Third-party terms](THIRD_PARTY_NOTICES.md)
