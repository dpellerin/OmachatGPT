## Privacy & Security Invariants
- Never commit or log API keys, tokens, or machine-specific paths.
- Keep OpenRouter credentials, saved conversations, and image attachments under `$XDG_STATE_HOME/omachatgpt/` (`0700` directories, `0600` files).
- Keep zero runtime npm dependencies so `omarchy plugin add` works from committed `dist/` without install hooks.

## Agent skills

### Issue tracker

Track issues and specs in GitHub Issues for `dpellerin/OmachatGPT`. See `docs/agents/issue-tracker.md` for issue workflows.

### Triage labels

Use the default triage labels. See `docs/agents/triage-labels.md` when triaging issues.

### Domain docs

OmachatGPT uses a single-context layout. See `docs/agents/domain.md` before exploring domain code or proposing changes to terms or decisions.
