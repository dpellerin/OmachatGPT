# Changelog

All notable changes to OmachatGPT are documented here.

## 0.4.0 - 2026-12-07

Full feature parity with SpeedChat v2.1.3:

- **HTTP-only OpenRouter pipeline (breaking)**: Remove the local Codex CLI
  subprocess and run exclusively over HTTPS against OpenRouter. Existing v3
  transcripts migrate losslessly to v4 local History (defaulting non-OpenRouter
  model slugs to the default OpenRouter model). When unconfigured, the Panel
  remains launchable with History accessible and an inline Settings prompt.
- **Searchable local History & Drafts**: Persist every conversation with at
  least one message under `$XDG_STATE_HOME/omachatgpt/conversations/` (`0600`),
  add an in-place History view (`Ctrl+K`, header button, or bar menu `h`) with
  case-insensitive all-words search, title-first ranking, highlighted snippets,
  jump-to-match scrolling, delete confirmation (`Ctrl+Backspace`/`Ctrl+Delete`),
  per-conversation in-memory Drafts, configurable retention (`7d`/`30d`/`90d`/
  `1y`/`forever`), and Clear All History in Settings.
- **Image attachments**: Attach up to 5 images per message via paperclip
  `FileDialog`, `Ctrl+V` Wayland clipboard paste (`wl-paste`, falling through
  to text paste), or drag-and-drop onto the Panel; normalize via `magick`
  (≤1536 px, EXIF auto-orient & strip, GIF flatten, alpha PNG / quality-stepped
  JPEG ≤5 MB); persist privately under `attachments/<conversation-id>/`; enforce
  a 3-image / 10 MB multi-turn replay budget; render thumbnails with a
  full-Panel lightbox and `wl-copy` support for image-only messages.
- **Active turn, Stop, Retry & Error Details**: Immediate Stop keeping the
  submitted message and accepted partial reply, in-place Retry for failed turns,
  background streaming when hiding the Panel (`Ctrl+W`, backdrop click, global
  shortcut), strict `Esc` priority chain, and a copyable Error Details popover.
- **OpenRouter engine upgrades**: Ephemeral prompt caching (`cache_control` with
  automatic 400/422 fallback) and private Beam reasoning continuity for
  `reflection/beam-*` models (excluded from Transcript and History search).
- **UI polish**: Move keyboard shortcut hints out of the main Panel footer into
  a dedicated **Help (`?`)** view accessible from the bar widget menu, match
  attach button height to the single-line composer, and balance bottom panel
  spacing.

## 0.3.0 - 2026-10-15

- Add native Omarchy status-bar icon (`BarWidget.qml`) with a pull-down menu for
  Open Chat / Hide Chat, New Chat, and Settings….
- Add unified model picker grouping OpenAI (`codex login`) and OpenRouter
  open-weight models, with seamless mid-conversation model switching and
  standalone OpenRouter support.
- Add in-panel Settings (`Ctrl+,`) for recording a custom global shortcut and
  configuring the OpenRouter API key and open-source model list (`slug` or
  `slug | Display Name`).
- Add on-demand OpenRouter web search (`plugins: [{ id: "web" }]`) with inline
  Markdown source citations.
- Add automatic conversation naming from the first prompt, code-block math
  protection, strict subprocess environment allowlisting, and hardened tool
  blocking.

## 0.2.2 - 2026-09-19

- Rename the visible panel, preview, documentation, and Codex conversation
  label from Quick Chat to OmachatGPT.

## 0.2.1 - 2026-09-19

- Fix hosted CI setup ordering so pnpm is available before dependency-cache
  configuration.

## 0.2.0 - 2026-09-19

- Initial public release of the OmachatGPT panel for Omarchy.
- Resumable text chat backed by the locally authenticated Codex CLI.
- Live web search, streaming Markdown display, clickable sources, and safe
  clipboard copying.
- Read-only local sandbox, approvals disabled, no MCP servers, and blocked
  local-action capabilities.
