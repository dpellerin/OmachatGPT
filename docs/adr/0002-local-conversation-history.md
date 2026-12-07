# Store searchable conversation history locally with stable conversation IDs

OmachatGPT stores local History as per-conversation JSON files under `$XDG_STATE_HOME/omachatgpt/conversations/<id>.json` (`0700` directory, `0600` atomic files) with an active-conversation pointer in `state.json` (v4), rather than introducing SQLite (whose WAL/SHM sidecar files complicate strict `0600` permissions and add a native dependency). Only conversations with at least one message are persisted, and each conversation has a stable local ID.

## Consequences

- History opens in place inside the Panel only when no turn is active, preserving the single-active-turn model.
- Retention pruning (default 30 days, configurable in Settings as `7d`, `30d`, `90d`, `1y`, or `forever`) measures age from each conversation's last message activity rather than view time, and Clear All removes all saved conversations and their attachment directories.
