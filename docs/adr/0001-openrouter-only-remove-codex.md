# Remove Codex/OpenAI support and run HTTP-only on OpenRouter

OmachatGPT removes the local Codex CLI subprocess (`codex app-server`) and runs exclusively over HTTPS against OpenRouter, matching SpeedChat's architecture. Despite keeping the `OmachatGPT` display name, `dpellerin.omachatgpt` plugin ID, and `~/.local/state/omachatgpt` state directory for backward compatibility with existing Omarchy installs and Hyprland bindings, dropping Codex eliminates CLI discovery, isolated temp sandboxes, JSON-RPC reconnect/offline handling, Codex thread recovery, and cross-provider handoff quoting, leaving a single stateless HTTP pipeline that cleanly supports local History and image attachments.

## Consequences

- Existing v3 `state.json` transcripts are migrated losslessly into v4 local History on startup; legacy Codex metadata (`codexSyncedCount`, Codex thread IDs) is stripped and non-OpenRouter model slugs (no `/`) fall back to the default OpenRouter model.
- When no OpenRouter API key is configured, the Panel still opens with History accessible, disables Send, and shows an inline Settings prompt that transitions straight to Ready once a key is saved.
