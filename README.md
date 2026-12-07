# OmachatGPT

![OmachatGPT panel preview](preview.png)

OmachatGPT is a small, keyboard-first quick-chat panel and status-bar widget for
Omarchy: summon it, chat with models on **OpenRouter**, attach images, search
your local **History**, and return to what you were doing without opening a
browser.

It talks directly to OpenRouter over HTTPS with zero runtime npm dependencies.

## Features

- **OpenRouter Model Catalog**
  - Configure your OpenRouter API key in **Settings (`Ctrl+,`)**—the panel stays
    launchable with History accessible even before a key is added.
  - Ships with curated defaults (**DeepSeek V4.1 Flash**, **Mistral Large 4**,
    **Qwen 3.8 Flash**, **Kimi K3**, **GLM 5.3 FlashX**, **Gemma 4 26B A4B**,
    and **DeepSeek V4 Pro**) customizable directly in Settings (`slug` or
    `slug | Display Name`).
  - **Seamless Mid-Chat Switching**: Switch models inside the same conversation
    without losing context.
  - Supports ephemeral prompt caching (`cache_control` with automatic fallback)
    and private Beam reasoning continuity for `reflection/beam-*` models.
- **Searchable Local History & Drafts**
  - Automatically saves every conversation with at least one message under
    `$XDG_STATE_HOME/omachatgpt/` with private owner-only permissions (`0700`
    directories, `0600` files) and automatic conversation titling.
  - Open **History (`Ctrl+K`)** in place to browse, full-text search with
    highlighted snippets, jump straight to matching messages, or delete entries.
  - Preserves unsent text and staged image attachments per conversation while
    the panel is running.
  - Configurable History retention (`7 days`, `30 days` default, `90 days`,
    `1 year`, or `Forever`) and **Clear All History** in Settings.
- **Image Attachments**
  - Attach up to 5 images per message via the Composer paperclip picker,
    **`Ctrl+V`** clipboard paste (raw images or copied image files, falling back
    seamlessly to text paste otherwise), or drag-and-drop onto the Panel.
  - Automatically normalizes PNG, JPEG, WebP, GIF, TIFF, HEIC/HEIF, and BMP
    images via ImageMagick (`≤1536 px` longest edge, EXIF/GPS stripped, GIFs
    flattened, `≤5 MB`), with a 3-image / 10 MB multi-turn replay budget.
  - View staged and sent thumbnails with a full-panel lightbox (`Esc` or click
    outside to close) and one-click image copying for image-only messages.
- **Native Omarchy Bar Icon, Background Streaming & Formatting**
  - Status-bar icon (`BarWidget.qml`) with a pull-down menu for **Open / Hide
    Chat**, **History (`h`)**, **New Chat**, and **Settings…**.
  - Immediate **Stop** preserving your prompt and partial reply, **Retry** on
    failed turns with inspectable error **Details**, and background streaming
    when the panel is hidden.
  - On-demand OpenRouter Web search (`plugins: [{ id: "web" }]`) with clickable
    Markdown source citations, formatted code blocks, and Unicode math
    normalization.

## Requirements

- Omarchy 4.0 or newer with Quattro shell plugin support
- Node.js 20 or newer on `PATH`
- An OpenRouter API key from [openrouter.ai](https://openrouter.ai), configured
  in **OmachatGPT Settings (`Ctrl+,`)**
- Optional (included on Omarchy by default): `imagemagick` (`magick`) for image
  attachment normalization and `wl-clipboard` (`wl-paste` / `wl-copy`) for
  clipboard image paste and copy. If unavailable, text chat continues unaffected
  with non-blocking notices on image actions.

## Install

```bash
omarchy plugin add https://github.com/dpellerin/OmachatGPT.git --enable
omarchy-shell shell toggle dpellerin.omachatgpt '{}'
```

The plugin defaults to `Option+Space` (`ALT + SPACE` in `~/.config/hypr/bindings.lua`)
and includes a **Global shortcut** recorder in **Settings (`Ctrl+,`)** to change
it at any time.

Update or remove it with Omarchy's standard plugin commands:

```bash
omarchy plugin update dpellerin.omachatgpt
omarchy plugin remove dpellerin.omachatgpt
```

Removing the plugin leaves its local state files intact. To remove all
OmachatGPT local state, saved conversations, attachments, and configuration
after uninstalling, run:

```bash
rm -rf "${XDG_STATE_HOME:-$HOME/.local/state}/omachatgpt"
```

## Configuring OpenRouter & Shortcut

1. Open OmachatGPT and press **`Ctrl+,`** (or click the bar icon and select
   **Settings…**, or choose **OpenRouter Settings…** from the header model menu).
2. Paste your OpenRouter API key (`sk-or-v1-...`) and click **Save Key**.
3. Customize your model list if desired:
   - Add any OpenRouter model slug (`provider/model-name` or
     `provider/model-name | Custom Name`).
   - Remove models with **×**, or click **Reset Defaults** at any time.
4. Pick any model from the header model menu.

## Keys & Bar Actions

- `Enter`: send message (supports text, images, or image-only)
- `Shift+Enter`: insert a newline
- `Ctrl+V`: paste clipboard image (or normal text when no image is copied)
- `Ctrl+K`: toggle **History** (`↑↓` select, `Enter` open, `Ctrl+Backspace` /
  `Ctrl+Delete` delete)
- `Super+N` / `Ctrl+N`: start a **New Chat** (keeps selected model)
- `Ctrl+,`: toggle **Settings**
- `Ctrl+W`: hide the panel without stopping an active response
- `Esc`: unwind in order — close image lightbox → close popup/menu → close
  Settings/History → stop active turn → hide panel
- `PageUp` / `PageDown`: scroll transcript
- **Bar Icon**: Pull-down menu for **Open / Hide Chat**, **History (`h`)**,
  **New Chat**, and **Settings…**

## Scope and safety

OmachatGPT is a stateless HTTPS chat client for OpenRouter. On-demand web search
is the only tool exposed to models—there is no local command execution, file
access, MCP server, or coding-agent workflow.

Links are restricted to `http` and `https` output and open through Omarchy's
browser launcher (`omarchy-launch-browser`). Assistant HTML is escaped before
display. Text clipboard copying uses Quickshell's native clipboard API, and
image clipboard operations use `wl-paste` / `wl-copy` with binary stdin/stdout
pipes (never shell interpolation).

Like every Omarchy shell plugin, `Panel.qml` and `BarWidget.qml` run unsandboxed
inside the long-lived `omarchy-shell` process. Review third-party plugin source
before enabling it. Marketplace validation is not a security audit.

## Data and privacy

OmachatGPT stores private local state under `$XDG_STATE_HOME/omachatgpt/`
(default `~/.local/state/omachatgpt/`) with `0700` directories and `0600` files:

```text
$XDG_STATE_HOME/omachatgpt/
├── state.json                         # Active conversation pointer, selected model, retention policy
├── openrouter.json                    # OpenRouter API key and custom model catalog
├── shortcut.json                      # Configured global shortcut binding
├── conversations/<id>.json            # Saved conversations (text and lightweight attachment metadata)
└── attachments/<conv-id>/<att-id>.*   # Stripped, normalized image attachments
```

## Development

Install the development tools and run the full local verification suite:

```bash
pnpm install --frozen-lockfile
pnpm verify
```

The repository commits `dist/` because Omarchy's plugin installer clones and
validates a plugin without running package-manager or build hooks.

For local development, link the checkout into the supported user plugin
directory:

```bash
ln -s "$PWD" ~/.config/omarchy/plugins/dpellerin.omachatgpt
omarchy-shell shell rescanPlugins
omarchy plugin enable dpellerin.omachatgpt --section right
omarchy-shell shell toggle dpellerin.omachatgpt '{}'
```

## License

MIT
