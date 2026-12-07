# Store image attachments as separate private files and normalize with ImageMagick

OmachatGPT persists image attachments outside conversation JSON files under `$XDG_STATE_HOME/omachatgpt/attachments/<conversation-id>/<attachment-id>.<ext>` (`0700` directories, `0600` files), storing only lightweight metadata (identifier, media type, pixel dimensions, byte size) on each saved message. Keeping binary payloads out of `conversations/<id>.json` preserves fast History listing and search and ties image cleanup to local deletion, retention pruning, and Clear All.

To preserve zero runtime npm dependencies (since `omarchy plugin add` clones and validates without running `npm/pnpm install`), image normalization uses Omarchy's built-in `magick` binary (`imagemagick`) and Wayland clipboard image paste/copy uses `wl-paste`/`wl-copy` (`wl-clipboard`), paired with `QtQuick.Dialogs` `FileDialog` and `DropArea` in `Panel.qml`.

## Considered Options

- **Native npm package (`sharp` / `libvips`)**: Rejected because native `.node` binaries break one-command `omarchy plugin add` installs unless platform binaries are committed or users run a manual install step.
- **Pure-JS / WASM bundled into `dist/bridge.js`**: Rejected because WASM codecs bloat committed `dist/` by several megabytes, still lack full HEIC/TIFF coverage, and still cannot access the Wayland clipboard.

## Consequences

- Each attached image is normalized to ≤1536 px longest edge (baking EXIF orientation, stripping EXIF/GPS metadata, flattening animated GIFs, PNG for alpha or quality-stepped JPEG for opaque) under a 5-image / 5 MB-per-image submission cap.
- Follow-up turns replay at most the 3 most recent earlier images within a 10 MB combined payload budget (always sending every image attached to the current turn), representing omitted earlier images as `[Earlier image omitted]` and missing files as `[Image unavailable]`.
- If `magick` or `wl-clipboard` is unavailable on a host, image actions degrade gracefully with a clear user notice rather than crashing the bridge.
