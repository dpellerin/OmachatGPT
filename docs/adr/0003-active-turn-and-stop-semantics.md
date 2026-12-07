# Give the Node bridge ownership of the active turn and keep submissions on Stop

The Node bridge (`dist/bridge.js`) owns the active turn from Send acceptance through completion, failure, or Stop. Stop is available immediately upon Send: it cancels any in-flight OpenRouter HTTP request, keeps the submitted user message and any accepted partial reply text in both the transcript and the saved conversation, and returns the Panel to Ready once; Retry is reserved for response failures.

## Consequences

- Hiding the Panel (via backdrop click, `Ctrl+W`, or the global shortcut) lets an active turn finish streaming in the background and pauses the 5-minute warm-idle bridge shutdown until the turn settles.
- Pressing `Esc` follows a strict priority order: close image lightbox, close open popup/menu, close History or Settings, stop an active turn, or hide the Panel.
