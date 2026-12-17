# Shared artifact services

[简体中文](README.md)

Shared by TokenWorks chat and Studio: Office processing and preview, speech and video rendering. The repository build assembles this package; its version is in `package.json`.

The installer includes Python, LibreOffice Kit, Chromium, FFmpeg, Whisper and its model. Windows speech synthesis uses installed system voices. Local speech synthesis is unavailable on Linux. The desktop Host supplies runtime paths.

Office processing uses official services. Previews read saved files; PDF conversion uses the saved Office document. Check complex layouts in native Office. Video projects execute workspace code, so verify their origin before rendering.

See [Office](docs/OFFICE_PROCESSING_EN.md), [preview](docs/OFFICE_PREVIEW.md), [transcription](docs/TRANSCRIPTION.md), [licensing](LICENSING.md) and [third-party terms](THIRD_PARTY_NOTICES.md).

This copy is not published separately. Run checks through TokenWorks `tools/Check-Campus.ps1`.
