# Configurable OpenAI-compatible media

[简体中文](README.md)

Registers configured image and TTS providers in Artifact Services, so conversations and Studio share tools, skills and previews. There are no built-in institution service defaults in this module.

This maintained copy was extracted from school core commit `1d375d8` and ships inside TokenWorks without a separate npm release. Original hashes are recorded in `tools/upstream/SOURCES.json`. `lib/config.js` validates configuration; images and speech use the existing Artifact Services. School image models are registered by bootstrap, resolving the gateway key from current in-memory configuration per request and withdrawing providers on sign-out.

Shared tools and Studio use the same permission and cancellation boundary. Enterprise requests use the shared Host to validate the discovered API URL and authorize with the login Token, including refresh and logout isolation. They do not read legacy model keys or attach login Tokens to result downloads. Generated files are stored in `.eduwork/generated`. If image post-processing fails, preserve the original file and report the warning.

Providers may explicitly enable `images.edit:true` for standard multipart `POST /images/edits`; `images.editMaxImages` limits source count to 1–16 (default 1). The shared `image_edit` tool accepts real workspace PNG/JPEG/WebP files and an optional matching PNG mask, uses the same personal-key or OIDC authorization, saves a new image and preserves originals. Workspace write permission applies to editing as well as generation.
