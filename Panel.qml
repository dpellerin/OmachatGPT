import QtQuick
import QtQuick.Controls
import QtQuick.Dialogs
import Quickshell
import Quickshell.Io
import Quickshell.Wayland
import qs.Commons
import qs.Ui

Item {
  id: root

  property var shell: null
  property var manifest: null
  property bool opened: false
  property bool connected: false
  property bool thinking: false
  property bool modelChangePending: false
  property bool expectedStop: false
  property bool settingsOpen: false
  property bool historyOpen: false
  property bool helpOpen: false
  property string activeConversationId: ""
  property var historyEntries: []
  property int selectedHistoryIndex: 0
  property var pendingDeleteEntry: null
  property string historyQuery: ""
  property string pendingJumpMessageId: ""
  property string historyRetention: "30d"
  property string pendingRetention: ""
  property int pendingRetentionPruneCount: 0
  property bool pendingClearAllHistory: false
  property string historySettingsStatus: ""
  readonly property var retentionOptions: [
    { value: "7d", label: "7 days" },
    { value: "30d", label: "30 days" },
    { value: "90d", label: "90 days" },
    { value: "1y", label: "1 year" },
    { value: "forever", label: "Forever" }
  ]
  property var draftsByConversation: ({})
  property string blankDraft: ""
  property var blankDraftAttachments: []
  property var stagedAttachments: []
  property bool fileDialogOpen: false
  property bool dropTargetActive: false
  property string lightboxImageUrl: ""
  readonly property bool lightboxOpen: lightboxImageUrl !== ""
  property string pendingOpenAction: ""
  property string notice: "Starting OmachatGPT…"
  property string modelIndicator: ""
  property string selectedModel: ""
  property var availableModels: []
  property string streamingId: ""
  property bool userScrolled: false
  property bool nearBottom: true
  property bool stickToBottomOnLayout: false
  property real savedScrollY: 0
  property bool savedNearBottom: true
  property string noticeBeforeCopy: ""
  property string lastRequest: ""
  property string lastUserMessageId: ""
  property string activeExecutionId: ""
  property bool lastTurnFailed: false
  property var errorDetails: null
  property string errorDetailsText: ""
  property double backendStartedAt: 0
  property int coldStarts: 0
  property int warmReopens: 0
  property int lastBackendReadyMs: -1
  property int lastFirstTokenMs: -1
  property int lastResponseMs: -1

  // OpenRouter settings state
  property bool openRouterConfigured: false
  property string openRouterKey: ""
  property bool showOpenRouterKey: false
  property var openRouterModels: [
    { model: "deepseek/deepseek-v4.1-flash", displayName: "DeepSeek V4.1 Flash", provider: "openrouter" },
    { model: "mistralai/mistral-large-4-0", displayName: "Mistral Large 4", provider: "openrouter" },
    { model: "qwen/qwen3.8-flash", displayName: "Qwen 3.8 Flash", provider: "openrouter" },
    { model: "moonshotai/kimi-k3", displayName: "Kimi K3", provider: "openrouter" },
    { model: "z-ai/glm-5.3-flashx", displayName: "GLM 5.3 FlashX", provider: "openrouter" },
    { model: "google/gemma-4-26b-a4b-it", displayName: "Gemma 4 26B A4B", provider: "openrouter" },
    { model: "deepseek/deepseek-v4-pro-0813", displayName: "DeepSeek V4 Pro", provider: "openrouter" }
  ]
  property var defaultOpenRouterModels: [
    { model: "deepseek/deepseek-v4.1-flash", displayName: "DeepSeek V4.1 Flash", provider: "openrouter" },
    { model: "mistralai/mistral-large-4-0", displayName: "Mistral Large 4", provider: "openrouter" },
    { model: "qwen/qwen3.8-flash", displayName: "Qwen 3.8 Flash", provider: "openrouter" },
    { model: "moonshotai/kimi-k3", displayName: "Kimi K3", provider: "openrouter" },
    { model: "z-ai/glm-5.3-flashx", displayName: "GLM 5.3 FlashX", provider: "openrouter" },
    { model: "google/gemma-4-26b-a4b-it", displayName: "Gemma 4 26B A4B", provider: "openrouter" },
    { model: "deepseek/deepseek-v4-pro-0813", displayName: "DeepSeek V4 Pro", provider: "openrouter" }
  ]
  property string newModelInput: ""
  property string openRouterStatus: "Add an OpenRouter API key to start chatting."
  property string settingsError: ""

  // Global shortcut settings state
  property string shortcutBind: "ALT + SPACE"
  property string shortcutLabel: "Option+Space"
  property bool recordingShortcut: false
  property string shortcutStatus: "Click the shortcut button, then press a combination including Option, Ctrl, or Super. Escape cancels."

  readonly property int warmTimeoutMs: 300000

  readonly property string pluginId: (manifest && manifest.id) || "dpellerin.omachatgpt"
  readonly property string sourceDir: (manifest && manifest.__sourceDir) || ""
  readonly property string bridgePath: sourceDir !== ""
    ? sourceDir + "/dist/bridge.js"
    : Qt.resolvedUrl("dist/bridge.js").toString().replace(/^file:\/\//, "")
  readonly property color foreground: Color.popups.text
  readonly property color accent: Color.accent
  readonly property color urgent: Color.urgent
  readonly property color dim: Qt.darker(foreground, 1.55)
  readonly property color codeBackground: "#17191d"
  readonly property color codeForeground: "#d8dde5"
  readonly property color codeMuted: "#89919c"
  readonly property color codeBorder: "#292d34"
  readonly property var borderSpec: Border.surfaceSpec("popups", "border", Color.popups.border, Math.max(1, Style.space(2)))
  readonly property string barPosition: shell && shell.barConfig ? String(shell.barConfig.position || "top") : "top"
  readonly property bool barVertical: barPosition === "left" || barPosition === "right"
  readonly property int defaultBarSize: barVertical ? Style.bar.sizeVertical : Style.bar.sizeHorizontal
  readonly property int liveBarSize: shell && shell.bar
    ? (shell.bar.barHidden ? 0 : Math.max(0, shell.bar.barSize))
    : defaultBarSize
  readonly property int topClearance: (barPosition === "top" ? liveBarSize : 0) + Style.gapsOut
  readonly property int rightClearance: (barPosition === "right" ? liveBarSize : 0) + Style.gapsOut

  ListModel { id: conversation }

  function open(payloadJson) {
    var payload = ({})
    try { payload = JSON.parse(String(payloadJson || "{}")) } catch (e) { payload = ({}) }
    root.opened = true
    warmShutdownTimer.stop()
    if (backend.running) root.warmReopens++
    root.startBackend()

    var action = String((payload && payload.action) || "")
    if (action === "settings") {
      root.openSettings()
    } else if (action === "help") {
      root.openHelp()
    } else if (action === "history") {
      root.settingsOpen = false
      root.helpOpen = false
      modelPopup.close()
      if (root.connected && !root.thinking && !root.modelChangePending) {
        root.openHistory()
      } else if (!root.connected) {
        root.pendingOpenAction = "history"
      } else {
        root.notice = "Wait for the current response to finish."
      }
    } else if (action === "chat") {
      root.settingsOpen = false
      root.historyOpen = false
      root.helpOpen = false
      root.pendingDeleteEntry = null
      modelPopup.close()
      errorDetailsPopup.close()
    } else if (action === "newChat") {
      root.settingsOpen = false
      root.historyOpen = false
      root.helpOpen = false
      root.pendingDeleteEntry = null
      modelPopup.close()
      errorDetailsPopup.close()
      if (root.connected && !root.thinking && !root.modelChangePending) {
        root.newChat()
      } else if (!root.connected) {
        root.pendingOpenAction = "newChat"
      } else {
        root.notice = "Wait for the current response to finish."
      }
    }

    Qt.callLater(function() {
      if (!root.opened) return
      if (conversationView) conversationView.restoreScrollAfterOpen()
      root.focusActiveView()
    })
  }

  function close() {
    if (conversationView && conversationView.height > Style.space(200)) {
      root.savedScrollY = conversationView.contentY
      root.savedNearBottom = root.nearBottom
    }
    root.opened = false
    root.historyOpen = false
    root.helpOpen = false
    root.pendingDeleteEntry = null
    root.recordingShortcut = false
    root.dropTargetActive = false
    root.lightboxImageUrl = ""
    modelPopup.close()
    errorDetailsPopup.close()
    if (backend.running) {
      if (root.thinking) warmShutdownTimer.stop()
      else warmShutdownTimer.restart()
    }
  }

  function dismiss() {
    if (root.shell && typeof root.shell.hide === "function") root.shell.hide(root.pluginId)
    else root.close()
  }

  function toggle() {
    if (root.opened) root.dismiss()
    else root.open("{}")
  }

  function focusActiveView() {
    if (!root.opened) return
    if (root.settingsOpen) keyField.forceActiveFocus()
    else if (root.helpOpen) helpScroll.forceActiveFocus()
    else if (root.historyOpen) historySearchField.forceActiveFocus()
    else if (root.thinking || !prompt.enabled) card.forceActiveFocus()
    else prompt.forceActiveFocus()
  }

  function openHelp() {
    modelPopup.close()
    errorDetailsPopup.close()
    root.settingsOpen = false
    root.historyOpen = false
    root.pendingDeleteEntry = null
    root.helpOpen = true
    Qt.callLater(function() {
      root.focusActiveView()
    })
  }

  function closeHelp() {
    if (!root.helpOpen) return
    root.helpOpen = false
    Qt.callLater(function() {
      root.focusActiveView()
    })
  }

  function openSettings() {
    modelPopup.close()
    errorDetailsPopup.close()
    root.historyOpen = false
    root.helpOpen = false
    root.pendingDeleteEntry = null
    root.settingsOpen = true
    root.settingsError = ""
    root.pendingRetention = ""
    root.pendingRetentionPruneCount = 0
    root.pendingClearAllHistory = false
    root.historySettingsStatus = ""
    root.updateOpenRouterStatus(false)
    Qt.callLater(function() {
      root.focusActiveView()
    })
  }

  function closeSettings() {
    root.settingsOpen = false
    root.recordingShortcut = false
    root.settingsError = ""
    root.pendingRetention = ""
    root.pendingRetentionPruneCount = 0
    root.pendingClearAllHistory = false
    root.historySettingsStatus = ""
    Qt.callLater(function() {
      root.focusActiveView()
    })
  }

  function retentionDisplayName(value) {
    for (var i = 0; i < root.retentionOptions.length; i++) {
      if (root.retentionOptions[i].value === value) return root.retentionOptions[i].label
    }
    return String(value || "30 days")
  }

  function requestRetentionChange(value) {
    var next = String(value || "")
    if (!root.connected || root.thinking || root.modelChangePending || next === "" || next === root.historyRetention) return
    root.pendingClearAllHistory = false
    root.historySettingsStatus = ""
    root.sendCommand({ type: "previewRetentionPrune", retention: next })
  }

  function cancelRetentionChange() {
    root.pendingRetention = ""
    root.pendingRetentionPruneCount = 0
  }

  function confirmRetentionChange() {
    var next = root.pendingRetention
    root.pendingRetention = ""
    root.pendingRetentionPruneCount = 0
    if (!next || !root.connected || root.thinking || root.modelChangePending) return
    root.sendCommand({ type: "setRetention", retention: next })
  }

  function requestClearAllHistory() {
    if (!root.connected || root.thinking || root.modelChangePending) return
    root.pendingRetention = ""
    root.pendingRetentionPruneCount = 0
    root.pendingClearAllHistory = true
    root.historySettingsStatus = ""
  }

  function cancelClearAllHistory() {
    root.pendingClearAllHistory = false
  }

  function confirmClearAllHistory() {
    root.pendingClearAllHistory = false
    if (!root.connected || root.thinking || root.modelChangePending) return
    root.sendCommand({ type: "clearHistory" })
  }

  function toggleSettings() {
    if (root.settingsOpen) root.closeSettings()
    else root.openSettings()
  }

  function relativeTimestamp(isoString) {
    var ms = Date.parse(String(isoString || ""))
    if (isNaN(ms)) return ""
    var diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000))
    if (diffSec < 60) return "now"
    var diffMin = Math.floor(diffSec / 60)
    if (diffMin < 60) return diffMin + "m"
    var diffHour = Math.floor(diffMin / 60)
    if (diffHour < 24) return diffHour + "h"
    var diffDay = Math.floor(diffHour / 24)
    if (diffDay < 7) return diffDay + "d"
    var diffWeek = Math.floor(diffDay / 7)
    if (diffDay < 30) return diffWeek + "w"
    var diffMonth = Math.floor(diffDay / 30)
    if (diffDay < 365) return diffMonth + "mo"
    return Math.floor(diffDay / 365) + "y"
  }

  function saveDraftForCurrentConversation() {
    var currentText = prompt ? String(prompt.text || "") : ""
    var currentAttachments = Array.isArray(root.stagedAttachments) ? root.stagedAttachments.slice() : []
    if (root.activeConversationId !== "") {
      var next = Object.assign({}, root.draftsByConversation)
      if (currentText === "" && currentAttachments.length === 0) {
        delete next[root.activeConversationId]
      } else {
        next[root.activeConversationId] = { text: currentText, attachments: currentAttachments }
      }
      root.draftsByConversation = next
    } else {
      root.blankDraft = currentText
      root.blankDraftAttachments = currentAttachments
    }
  }

  function restoreDraftForConversation(conversationId) {
    if (!prompt) return
    var id = String(conversationId || "")
    if (id !== "") {
      var entry = root.draftsByConversation[id]
      if (entry && typeof entry === "object") {
        prompt.text = String(entry.text || "")
        root.stagedAttachments = Array.isArray(entry.attachments) ? entry.attachments.slice() : []
      } else {
        prompt.text = String(entry || "")
        root.stagedAttachments = []
      }
    } else {
      prompt.text = String(root.blankDraft || "")
      root.stagedAttachments = Array.isArray(root.blankDraftAttachments) ? root.blankDraftAttachments.slice() : []
    }
  }

  function clearDraftForConversation(conversationId) {
    var id = String(conversationId || "")
    if (id !== "") {
      var next = Object.assign({}, root.draftsByConversation)
      delete next[id]
      root.draftsByConversation = next
    } else {
      root.blankDraft = ""
      root.blankDraftAttachments = []
    }
  }

  function openImagePicker() {
    if (!root.connected || !root.openRouterConfigured || root.thinking || root.modelChangePending) return
    if (root.stagedAttachments && root.stagedAttachments.length >= 5) {
      root.notice = "Maximum 5 images per message."
      return
    }
    root.fileDialogOpen = true
    imageFileDialog.open()
  }

  function removeStagedAttachment(attachmentId) {
    var id = String(attachmentId || "")
    if (id === "") return
    var next = []
    var current = Array.isArray(root.stagedAttachments) ? root.stagedAttachments : []
    for (var i = 0; i < current.length; i++) {
      if (current[i] && String(current[i].id) !== id) next.push(current[i])
    }
    root.stagedAttachments = next
    root.sendCommand({ type: "discardStagedImage", attachmentId: id })
  }

  function parseAttachmentsJson(raw) {
    if (!raw) return []
    try {
      var parsed = JSON.parse(String(raw))
      return Array.isArray(parsed) ? parsed : []
    } catch (e) {
      return []
    }
  }

  function openLightbox(url) {
    var src = String(url || "")
    if (src === "") return
    modelPopup.close()
    errorDetailsPopup.close()
    root.lightboxImageUrl = src
    Qt.callLater(function() { if (root.opened) card.forceActiveFocus() })
  }

  function closeLightbox() {
    if (root.lightboxImageUrl === "") return
    root.lightboxImageUrl = ""
    Qt.callLater(function() { root.focusActiveView() })
  }

  function pasteFromClipboard() {
    if (!root.connected || !root.openRouterConfigured || root.thinking || root.modelChangePending) {
      if (prompt) prompt.paste()
      return
    }
    root.sendCommand({
      type: "pasteClipboardImage",
      existingCount: root.stagedAttachments ? root.stagedAttachments.length : 0
    })
  }

  function openHistory() {
    if (!root.connected || root.thinking || root.modelChangePending) return
    modelPopup.close()
    errorDetailsPopup.close()
    root.settingsOpen = false
    root.helpOpen = false
    root.historyOpen = true
    root.pendingDeleteEntry = null
    root.historyQuery = ""
    root.selectedHistoryIndex = 0
    root.sendCommand({ type: "listHistory" })
    Qt.callLater(function() { root.focusActiveView() })
  }

  function closeHistory() {
    if (!root.historyOpen) return
    root.historyOpen = false
    root.pendingDeleteEntry = null
    root.historyQuery = ""
    Qt.callLater(function() { root.focusActiveView() })
  }

  function updateHistoryQuery(query) {
    var next = String(query || "")
    if (next === root.historyQuery) return
    root.historyQuery = next
    root.selectedHistoryIndex = 0
    if (!root.connected || root.thinking || root.modelChangePending) return
    if (next.trim() === "") root.sendCommand({ type: "listHistory" })
    else root.sendCommand({ type: "searchHistory", query: next })
  }

  function toggleHistory() {
    if (root.historyOpen) root.closeHistory()
    else root.openHistory()
  }

  function moveHistorySelection(delta) {
    if (!root.historyOpen || !root.historyEntries || root.historyEntries.length === 0) return
    var next = Math.max(0, Math.min(root.historyEntries.length - 1, root.selectedHistoryIndex + delta))
    root.selectedHistoryIndex = next
  }

  function openSelectedHistoryConversation() {
    if (!root.historyOpen || !root.historyEntries) return
    if (root.selectedHistoryIndex < 0 || root.selectedHistoryIndex >= root.historyEntries.length) return
    var entry = root.historyEntries[root.selectedHistoryIndex]
    if (entry && entry.id) root.openHistoryConversation(String(entry.id), entry.firstMatchingMessageId || "")
  }

  function openHistoryConversation(conversationId, firstMatchingMessageId) {
    if (!root.connected || root.thinking || root.modelChangePending) return
    var id = String(conversationId || "")
    if (id === "") return
    var jumpId = String(firstMatchingMessageId || "")
    root.pendingJumpMessageId = jumpId
    if (id !== root.activeConversationId) {
      root.saveDraftForCurrentConversation()
      root.restoreDraftForConversation(id)
    }
    root.historyOpen = false
    root.pendingDeleteEntry = null
    root.historyQuery = ""
    if (id === root.activeConversationId) {
      if (jumpId !== "") {
        root.pendingJumpMessageId = ""
        root.scrollToMessageId(jumpId)
      }
      Qt.callLater(function() { root.focusActiveView() })
      return
    }
    root.sendCommand({ type: "openConversation", conversationId: id })
  }

  function requestDeleteSelectedHistoryConversation() {
    if (!root.historyOpen || root.thinking || root.modelChangePending || root.pendingDeleteEntry !== null) return false
    if (!root.historyEntries || root.selectedHistoryIndex < 0 || root.selectedHistoryIndex >= root.historyEntries.length) return false
    root.pendingDeleteEntry = root.historyEntries[root.selectedHistoryIndex]
    return true
  }

  function requestDeleteHistoryConversation(entry) {
    if (!root.historyOpen || root.thinking || root.modelChangePending || !entry) return
    root.pendingDeleteEntry = entry
  }

  function cancelDeleteHistoryConversation() {
    root.pendingDeleteEntry = null
    Qt.callLater(function() { root.focusActiveView() })
  }

  function confirmDeleteHistoryConversation() {
    var entry = root.pendingDeleteEntry
    root.pendingDeleteEntry = null
    if (!entry || !entry.id || !root.connected || root.thinking || root.modelChangePending) return
    var id = String(entry.id)
    root.clearDraftForConversation(id)
    if (id === root.activeConversationId) {
      root.blankDraft = ""
      root.blankDraftAttachments = []
      root.stagedAttachments = []
      if (prompt) prompt.text = ""
    }
    root.sendCommand({ type: "deleteConversation", conversationId: id })
    Qt.callLater(function() { root.focusActiveView() })
  }

  function startBackend() {
    if (backend.running || root.bridgePath === "") return
    warmShutdownTimer.stop()
    root.expectedStop = false
    root.connected = false
    root.thinking = false
    root.activeExecutionId = ""
    root.modelChangePending = false
    root.lastTurnFailed = false
    root.errorDetails = null
    root.errorDetailsText = ""
    root.notice = "Starting OmachatGPT…"
    root.modelIndicator = ""
    root.selectedModel = ""
    root.availableModels = []
    root.backendStartedAt = Date.now()
    root.coldStarts++
    backend.command = ["node", root.bridgePath]
    backend.running = true
  }

  function stopBackend() {
    warmShutdownTimer.stop()
    if (!backend.running) return
    root.expectedStop = true
    root.connected = false
    root.thinking = false
    root.activeExecutionId = ""
    backend.running = false
  }

  function reconnectBackend() {
    root.stopBackend()
    Qt.callLater(function() { root.startBackend() })
  }

  function metrics(payloadJson) {
    return JSON.stringify({
      coldStarts: root.coldStarts,
      warmReopens: root.warmReopens,
      backendReadyMs: root.lastBackendReadyMs,
      firstTokenMs: root.lastFirstTokenMs,
      responseMs: root.lastResponseMs,
      backendWarm: backend.running,
      warmTimeoutMs: root.warmTimeoutMs
    })
  }

  function sendCommand(command) {
    if (backend.running) backend.write(JSON.stringify(command) + "\n")
  }

  function displayModelName(model) {
    var slug = String(model || "")
    if (slug === "") return ""
    for (var i = 0; i < root.availableModels.length; i++) {
      var candidate = root.availableModels[i]
      if (candidate && candidate.model === slug && candidate.displayName) {
        return String(candidate.displayName)
      }
    }
    for (var j = 0; j < root.openRouterModels.length; j++) {
      var orCandidate = root.openRouterModels[j]
      if (orCandidate && orCandidate.model === slug && orCandidate.displayName) {
        return String(orCandidate.displayName)
      }
    }
    var rawName = slug.indexOf("/") !== -1 ? slug.split("/").slice(1).join("/") : slug
    var parts = rawName.split(/[-_]+/)
    if (parts.length === 0 || parts[0] === "") return slug
    var label = parts[0].toLowerCase() === "gpt" && parts.length > 1
      ? "GPT-" + parts[1]
      : (parts[0].charAt(0).toUpperCase() + parts[0].slice(1))
    var start = parts[0].toLowerCase() === "gpt" ? 2 : 1
    for (var k = start; k < parts.length; k++) {
      var word = parts[k]
      if (/^v?\d+(\.\d+)*[a-z]*$/i.test(word) || /^(vl|it|moe|glm|llm|ai)$/i.test(word)) {
        label += " " + word.toUpperCase()
      } else {
        label += " " + word.charAt(0).toUpperCase() + word.slice(1)
      }
    }
    return label
  }

  function updateModelSelection(model) {
    root.selectedModel = String(model || "")
    root.modelIndicator = root.displayModelName(model)
  }

  function updateOpenRouterStatus(saved) {
    var trimmed = String(root.openRouterKey || "").trim()
    root.openRouterConfigured = trimmed !== ""
    var count = root.openRouterModels ? root.openRouterModels.length : 0
    if (trimmed === "") {
      root.openRouterStatus = saved
        ? "Saved · Add an API key to start chatting."
        : "Add an OpenRouter API key to start chatting."
    } else {
      root.openRouterStatus = (saved ? "Saved · " : "")
        + count + " OpenRouter model" + (count === 1 ? "" : "s") + " enabled in the header picker."
    }
  }

  function applyOpenRouterPayload(event, saved) {
    if (event.defaultOpenRouterModels && Array.isArray(event.defaultOpenRouterModels) && event.defaultOpenRouterModels.length > 0) {
      root.defaultOpenRouterModels = event.defaultOpenRouterModels
    }
    if (event.openRouterModels && Array.isArray(event.openRouterModels) && event.openRouterModels.length > 0) {
      root.openRouterModels = event.openRouterModels
    }
    if (typeof event.openRouterKey === "string") {
      root.openRouterKey = event.openRouterKey
      if (keyField && keyField.text !== event.openRouterKey) {
        keyField.text = event.openRouterKey
      }
    }
    if (typeof event.openRouterConfigured === "boolean") {
      root.openRouterConfigured = event.openRouterConfigured
    }
    if (typeof event.shortcutBind === "string" && event.shortcutBind !== "") {
      root.shortcutBind = event.shortcutBind
    }
    if (typeof event.shortcutLabel === "string" && event.shortcutLabel !== "") {
      root.shortcutLabel = event.shortcutLabel
      root.syncBarWidgetShortcut(event.shortcutLabel, event.shortcutBind || root.shortcutBind)
    }
    root.updateOpenRouterStatus(saved === true)
  }

  function syncBarWidgetShortcut(label, bind) {
    if (!root.shell || typeof root.shell.updateEntryInline !== "function") return
    root.shell.updateEntryInline(root.pluginId, {
      id: root.pluginId,
      shortcutLabel: String(label || "Option+Space"),
      shortcutBind: String(bind || "ALT + SPACE")
    })
  }

  function beginShortcutRecording() {
    root.settingsError = ""
    root.recordingShortcut = true
    root.shortcutStatus = "Press a combination including Option, Ctrl, or Super (Escape cancels)…"
    Qt.callLater(function() {
      if (shortcutRecorderButton) shortcutRecorderButton.forceActiveFocus()
    })
  }

  function cancelShortcutRecording() {
    root.recordingShortcut = false
    root.shortcutStatus = "Click the shortcut button, then press a combination including Option, Ctrl, or Super. Escape cancels."
  }

  function keyEventToShortcutSpec(event) {
    var key = event.key
    if (key === Qt.Key_Shift || key === Qt.Key_Control || key === Qt.Key_Alt || key === Qt.Key_Meta || key === Qt.Key_Super_L || key === Qt.Key_Super_R) {
      return null
    }
    var mods = []
    if (event.modifiers & Qt.MetaModifier) mods.push("Super")
    if (event.modifiers & Qt.ControlModifier) mods.push("Ctrl")
    if (event.modifiers & Qt.AltModifier) mods.push("Option")
    if (event.modifiers & Qt.ShiftModifier) mods.push("Shift")
    if (mods.length === 0) {
      return { error: "Include Option, Ctrl, or Super in the shortcut." }
    }
    var keyName = ""
    if (key === Qt.Key_Space) keyName = "Space"
    else if (key === Qt.Key_Return || key === Qt.Key_Enter) keyName = "Return"
    else if (key === Qt.Key_Tab || key === Qt.Key_Backtab) keyName = "Tab"
    else if (key === Qt.Key_Backspace) keyName = "Backspace"
    else if (key === Qt.Key_Delete) keyName = "Delete"
    else if (key === Qt.Key_Home) keyName = "Home"
    else if (key === Qt.Key_End) keyName = "End"
    else if (key === Qt.Key_PageUp) keyName = "PageUp"
    else if (key === Qt.Key_PageDown) keyName = "PageDown"
    else if (key === Qt.Key_Up) keyName = "Up"
    else if (key === Qt.Key_Down) keyName = "Down"
    else if (key === Qt.Key_Left) keyName = "Left"
    else if (key === Qt.Key_Right) keyName = "Right"
    else if (key === Qt.Key_Comma) keyName = "comma"
    else if (key === Qt.Key_Period) keyName = "period"
    else if (key === Qt.Key_Slash) keyName = "slash"
    else if (key === Qt.Key_Semicolon) keyName = "semicolon"
    else if (key === Qt.Key_Apostrophe) keyName = "apostrophe"
    else if (key === Qt.Key_BracketLeft) keyName = "bracketleft"
    else if (key === Qt.Key_BracketRight) keyName = "bracketright"
    else if (key === Qt.Key_Backslash) keyName = "backslash"
    else if (key === Qt.Key_Minus) keyName = "minus"
    else if (key === Qt.Key_Equal) keyName = "equal"
    else if (key === Qt.Key_QuoteLeft) keyName = "grave"
    else if (key >= Qt.Key_F1 && key <= Qt.Key_F12) keyName = "F" + (key - Qt.Key_F1 + 1)
    else if (key >= Qt.Key_A && key <= Qt.Key_Z) keyName = String.fromCharCode(65 + (key - Qt.Key_A))
    else if (key >= Qt.Key_0 && key <= Qt.Key_9) keyName = String.fromCharCode(48 + (key - Qt.Key_0))
    if (keyName === "") {
      return { error: "Unsupported shortcut key. Try a letter, number, Space, or function key." }
    }
    return { spec: mods.join("+") + "+" + keyName }
  }

  function applyShortcutSpec(spec) {
    var raw = String(spec || "").trim()
    if (raw === "") return
    root.recordingShortcut = false
    root.settingsError = ""
    root.shortcutStatus = "Saving shortcut…"
    if (backend.running) {
      root.sendCommand({ type: "saveShortcut", shortcut: raw })
    } else {
      root.startBackend()
    }
  }

  function saveOpenRouter() {
    var trimmedKey = String(keyField ? keyField.text : root.openRouterKey).trim()
    root.openRouterKey = trimmedKey
    if (keyField && keyField.text !== trimmedKey) keyField.text = trimmedKey
    if (!root.openRouterModels || root.openRouterModels.length === 0) {
      root.openRouterModels = root.defaultOpenRouterModels.slice()
    }
    root.settingsError = ""
    root.updateOpenRouterStatus(true)
    var modelsPayload = []
    for (var i = 0; i < root.openRouterModels.length; i++) {
      var item = root.openRouterModels[i]
      if (item && item.model) {
        modelsPayload.push({ model: String(item.model), displayName: String(item.displayName || item.model) })
      }
    }
    if (backend.running) {
      root.sendCommand({
        type: "saveOpenRouterConfig",
        key: trimmedKey,
        models: modelsPayload
      })
    } else {
      root.startBackend()
    }
  }

  function pasteOpenRouterKey() {
    var raw = String(Quickshell.clipboardText || "").trim()
    if (raw === "") {
      root.settingsError = "Clipboard does not contain text to paste."
      return
    }
    root.openRouterKey = raw
    if (keyField) keyField.text = raw
    root.saveOpenRouter()
  }

  function parseModelEntry(raw) {
    var trimmed = String(raw || "").trim()
    if (trimmed === "") return null
    var parts = trimmed.split("|")
    var slug = String(parts[0] || "").trim()
    if (slug === "") return null
    var customName = parts.length > 1 ? String(parts.slice(1).join("|")).trim() : ""
    if (customName !== "") {
      return { model: slug, displayName: customName, provider: "openrouter" }
    }
    for (var i = 0; i < root.defaultOpenRouterModels.length; i++) {
      var preset = root.defaultOpenRouterModels[i]
      if (preset && String(preset.model).toLowerCase() === slug.toLowerCase()) {
        return { model: preset.model, displayName: preset.displayName, provider: "openrouter" }
      }
    }
    return { model: slug, displayName: root.displayModelName(slug), provider: "openrouter" }
  }

  function addOpenRouterModel() {
    var text = addModelField ? addModelField.text : root.newModelInput
    var entry = root.parseModelEntry(text)
    if (!entry) return
    var next = []
    var replaced = false
    for (var i = 0; i < root.openRouterModels.length; i++) {
      var current = root.openRouterModels[i]
      if (current && current.model === entry.model) {
        next.push(entry)
        replaced = true
      } else if (current) {
        next.push(current)
      }
    }
    if (!replaced) next.push(entry)
    root.openRouterModels = next
    root.newModelInput = ""
    if (addModelField) addModelField.text = ""
    root.saveOpenRouter()
  }

  function removeOpenRouterModel(modelSlug) {
    if (root.openRouterModels.length <= 1) return
    var next = []
    for (var i = 0; i < root.openRouterModels.length; i++) {
      var current = root.openRouterModels[i]
      if (current && current.model !== modelSlug) next.push(current)
    }
    if (next.length === 0) next = root.defaultOpenRouterModels.slice()
    root.openRouterModels = next
    root.saveOpenRouter()
  }

  function resetOpenRouterModels() {
    root.openRouterModels = root.defaultOpenRouterModels.slice()
    root.saveOpenRouter()
  }

  function chooseModel(modelSlug) {
    modelPopup.close()
    if (!root.connected || root.thinking || root.modelChangePending) return
    if (modelSlug === root.selectedModel) return
    root.modelChangePending = true
    root.notice = "Changing model…"
    root.sendCommand({ type: "selectModel", model: modelSlug })
  }

  function copyToClipboard(value, label) {
    var text = String(value || "")
    if (text === "") return
    Quickshell.clipboardText = text
    root.noticeBeforeCopy = root.notice
    root.notice = String(label || "Text") + " copied"
    copyNoticeTimer.restart()
  }

  function copyMessage(body, attachmentsJson) {
    var text = String(body || "")
    if (text.trim() === "") {
      var attachments = root.parseAttachmentsJson(attachmentsJson)
      if (attachments.length > 0 && attachments[0] && attachments[0].id) {
        root.sendCommand({
          type: "copyImageToClipboard",
          attachmentId: String(attachments[0].id),
          conversationId: root.activeConversationId
        })
        return
      }
    }
    root.copyToClipboard(text, "Message")
  }

  function sendMessage() {
    var text = prompt.text.trim()
    var staged = Array.isArray(root.stagedAttachments) ? root.stagedAttachments : []
    if ((!text && staged.length === 0) || !root.connected || !root.openRouterConfigured || root.thinking || root.modelChangePending) return
    var attachmentIds = []
    var messageAttachments = []
    for (var i = 0; i < staged.length; i++) {
      if (staged[i] && staged[i].id) {
        attachmentIds.push(String(staged[i].id))
        messageAttachments.push({
          id: String(staged[i].id),
          mediaType: String(staged[i].mediaType || "image/png"),
          width: Number(staged[i].width || 0),
          height: Number(staged[i].height || 0),
          byteSize: Number(staged[i].byteSize || 0),
          fileName: String(staged[i].fileName || ""),
          previewUrl: String(staged[i].previewUrl || "")
        })
      }
    }
    var userMessageId = "user-" + Date.now() + "-" + Math.floor(Math.random() * 100000)
    var executionId = "exec-" + Date.now() + "-" + Math.floor(Math.random() * 100000)
    root.clearDraftForConversation(root.activeConversationId)
    prompt.text = ""
    root.stagedAttachments = []
    root.lastRequest = text
    root.lastUserMessageId = userMessageId
    root.activeExecutionId = executionId
    root.lastTurnFailed = false
    root.errorDetails = null
    root.errorDetailsText = ""
    errorDetailsPopup.close()
    root.userScrolled = false
    root.nearBottom = true
    conversation.append({
      messageId: userMessageId,
      messageRole: "user",
      body: text,
      attachmentsJson: JSON.stringify(messageAttachments),
      messageFinal: true
    })
    root.streamingId = ""
    root.thinking = true
    root.notice = "Thinking…"
    root.sendCommand({
      type: "send",
      text: text,
      itemId: userMessageId,
      executionId: executionId,
      attachmentIds: attachmentIds
    })
    root.scrollToEnd()
    Qt.callLater(function() { if (root.opened && root.thinking) card.forceActiveFocus() })
  }

  function retryLastMessage() {
    if (!root.lastTurnFailed || !root.connected || !root.openRouterConfigured || root.thinking || root.modelChangePending || root.lastUserMessageId === "") return
    var executionId = "exec-" + Date.now() + "-" + Math.floor(Math.random() * 100000)
    root.lastTurnFailed = false
    root.errorDetails = null
    root.errorDetailsText = ""
    errorDetailsPopup.close()
    root.activeExecutionId = executionId
    root.streamingId = ""
    root.thinking = true
    root.notice = "Thinking…"
    root.sendCommand({ type: "retry", itemId: root.lastUserMessageId, executionId: executionId })
    Qt.callLater(function() { if (root.opened && root.thinking) card.forceActiveFocus() })
  }

  function newChat() {
    if (!root.connected || root.thinking || root.modelChangePending) return
    if (root.activeConversationId !== "") {
      root.saveDraftForCurrentConversation()
    }
    root.blankDraft = ""
    root.blankDraftAttachments = []
    root.stagedAttachments = []
    if (prompt) prompt.text = ""
    root.settingsOpen = false
    root.historyOpen = false
    root.pendingDeleteEntry = null
    root.lightboxImageUrl = ""
    root.dropTargetActive = false
    root.connected = false
    root.lastTurnFailed = false
    root.lastUserMessageId = ""
    root.activeExecutionId = ""
    root.errorDetails = null
    root.errorDetailsText = ""
    errorDetailsPopup.close()
    root.notice = "Starting a new chat…"
    root.sendCommand({ type: "newChat" })
  }

  function interrupt() {
    if (!root.thinking) return
    root.notice = "Stopping…"
    root.sendCommand({ type: "interrupt", executionId: root.activeExecutionId })
  }

  function removeMessageById(itemId) {
    var id = String(itemId || "")
    if (id === "") return
    for (var i = conversation.count - 1; i >= 0; i--) {
      if (conversation.get(i).messageId === id) {
        conversation.remove(i)
        return
      }
    }
  }

  function scrollToEnd() {
    root.userScrolled = false
    root.nearBottom = true
    root.savedNearBottom = true
    root.stickToBottomOnLayout = true
    Qt.callLater(function() {
      if (conversationView) conversationView.scrollToBottom()
    })
  }

  function scrollToLatestMessageTop() {
    if (root.userScrolled) return
    root.stickToBottomOnLayout = false
    Qt.callLater(function() {
      if (!root.userScrolled && conversationView) {
        conversationView.scrollToLatestTop()
      }
    })
  }

  function scrollToMessageId(messageId) {
    var targetId = String(messageId || "")
    if (targetId === "") return
    root.stickToBottomOnLayout = false
    root.userScrolled = true
    Qt.callLater(function() {
      if (conversationView) conversationView.scrollToMessageId(targetId)
    })
  }

  function replaceMessages(messages) {
    conversation.clear()
    root.userScrolled = false
    root.nearBottom = true
    root.savedNearBottom = true
    root.stickToBottomOnLayout = true
    for (var i = 0; i < messages.length; i++) {
      var message = messages[i] || {}
      var bodyText = String(message.text || "")
      var attachments = Array.isArray(message.attachments) ? message.attachments : []
      conversation.append({
        messageId: String(message.id || ("message-" + i)),
        messageRole: String(message.role || "assistant"),
        body: bodyText,
        attachmentsJson: JSON.stringify(attachments),
        messageFinal: true
      })
    }
    var jumpId = root.pendingJumpMessageId
    root.pendingJumpMessageId = ""
    if (jumpId !== "") root.scrollToMessageId(jumpId)
    else root.scrollToEnd()
  }

  function appendDelta(itemId, delta) {
    var id = String(itemId || root.streamingId || ("assistant-" + Date.now()))
    root.streamingId = id
    for (var i = 0; i < conversation.count; i++) {
      if (conversation.get(i).messageId === id) {
        conversation.setProperty(i, "body", conversation.get(i).body + String(delta || ""))
        root.scrollToLatestMessageTop()
        return
      }
    }
    root.userScrolled = false
    conversation.append({ messageId: id, messageRole: "assistant", body: String(delta || ""), attachmentsJson: "[]", messageFinal: false })
    root.scrollToLatestMessageTop()
  }

  function replaceMessage(itemId, text) {
    var id = String(itemId || root.streamingId || ("assistant-" + Date.now()))
    root.streamingId = id
    for (var i = 0; i < conversation.count; i++) {
      if (conversation.get(i).messageId === id) {
        conversation.setProperty(i, "body", String(text || ""))
        conversation.setProperty(i, "messageFinal", true)
        root.scrollToLatestMessageTop()
        return
      }
    }
    root.userScrolled = false
    conversation.append({ messageId: id, messageRole: "assistant", body: String(text || ""), attachmentsJson: "[]", messageFinal: true })
    root.scrollToLatestMessageTop()
  }

  function messageParts(markdown) {
    var source = String(markdown || "")
    var parts = []
    var fence = /```([^\n`]*)\n([\s\S]*?)```/g
    var cursor = 0
    var match

    while ((match = fence.exec(source)) !== null) {
      var prose = source.slice(cursor, match.index)
      if (prose) root.appendMarkdownParts(parts, prose)
      parts.push({
        kind: "code",
        content: String(match[2] || "").replace(/\n$/, ""),
        language: String(match[1] || "").trim()
      })
      cursor = fence.lastIndex
    }

    var remainder = source.slice(cursor)
    var unfinished = remainder.match(/^([\s\S]*?)```([^\n`]*)\n([\s\S]*)$/)
    if (unfinished) {
      if (unfinished[1]) root.appendMarkdownParts(parts, unfinished[1])
      parts.push({
        kind: "code",
        content: String(unfinished[3] || ""),
        language: String(unfinished[2] || "").trim()
      })
    } else if (remainder) root.appendMarkdownParts(parts, remainder)
    if (parts.length === 0) parts.push({ kind: "markdown", content: "", language: "" })
    return parts
  }

  function appendMarkdownBlock(parts, kind, lines) {
    var content = lines.join("\n").replace(/^\n+|\n+$/g, "")
    if (content !== "") parts.push({ kind: kind, content: content, language: "" })
    lines.length = 0
  }

  function appendMarkdownParts(parts, markdown) {
    var lines = String(markdown || "").replace(/\r\n/g, "\n").split("\n")
    var proseLines = []
    var listLines = []
    var inList = false

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i]
      var listItem = /^\s*(?:[-+*]|\d+[.)])\s+\S/.test(line)
      var continuation = /^\s{2,}\S/.test(line)
      var blank = line.trim() === ""

      if (!inList && listItem) {
        root.appendMarkdownBlock(parts, "markdown", proseLines)
        inList = true
      } else if (inList && !listItem && !continuation && !blank) {
        root.appendMarkdownBlock(parts, "list", listLines)
        inList = false
      }

      if (inList) listLines.push(line)
      else proseLines.push(line)
    }

    if (inList) root.appendMarkdownBlock(parts, "list", listLines)
    else root.appendMarkdownBlock(parts, "markdown", proseLines)
  }

  function displayMarkdown(markdown, finalized) {
    var source = String(markdown || "")
    if (finalized) return source
    return source
      .replace(/\uE200cite(?:\uE202[^\uE201]*)?\uE201/g, "")
      .replace(/\uE200cite[^\uE201]*$/g, "")
      .replace(/!?\[([^\]\n]+)\]\((?:https?:\/\/)?[^)\n]*$/g, "$1")
  }

  function escapeHtml(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\"/g, "&quot;")
  }

  function highlightRangesHtml(text, ranges) {
    var source = String(text || "")
    if (!ranges || !ranges.length) return root.escapeHtml(source)
    var accentHex = String(root.accent)
    var out = ""
    var cursor = 0
    for (var i = 0; i < ranges.length; i++) {
      var range = ranges[i]
      if (!range) continue
      var start = Math.max(cursor, Math.min(source.length, Number(range.start) || 0))
      var end = Math.max(start, Math.min(source.length, Number(range.end) || 0))
      if (start > cursor) out += root.escapeHtml(source.slice(cursor, start))
      if (end > start) {
        out += "<span style=\"color: " + accentHex + ";\"><b>" + root.escapeHtml(source.slice(start, end)) + "</b></span>"
      }
      cursor = end
    }
    if (cursor < source.length) out += root.escapeHtml(source.slice(cursor))
    return out
  }

  function richMarkdown(markdown, finalized) {
    var source = root.displayMarkdown(markdown, finalized)
    var links = []
    var code = []

    source = source.replace(/!?\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, function(_, label, url) {
      var token = "\uE100LINK" + links.length + "\uE101"
      links.push({ label: label, url: url })
      return token
    })
    source = source.replace(/`([^`\n]+)`/g, function(_, value) {
      var token = "\uE100CODE" + code.length + "\uE101"
      code.push(value)
      return token
    })

    var lines = root.escapeHtml(source).split("\n")
    for (var i = 0; i < lines.length; i++) {
      lines[i] = lines[i]
        .replace(/^#{1,6}\s+(.+)$/, "<b>$1</b>")
        .replace(/^\s*[-+*]\s+/, "•  ")
        .replace(/^\s*(\d+)[.)]\s+/, "$1.  ")
        .replace(/^\s*&gt;\s?/, "│  ")
        .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
        .replace(/__([^_\n]+)__/g, "<b>$1</b>")
        .replace(/~~([^~\n]+)~~/g, "<s>$1</s>")
        .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<i>$2</i>")
    }
    var html = lines.join("<br>")

    for (var codeIndex = 0; codeIndex < code.length; codeIndex++) {
      html = html.replace(
        "\uE100CODE" + codeIndex + "\uE101",
        "<tt>" + root.escapeHtml(code[codeIndex]) + "</tt>"
      )
    }
    var accentHex = String(root.accent)
    for (var linkIndex = 0; linkIndex < links.length; linkIndex++) {
      var link = links[linkIndex]
      html = html.replace(
        "\uE100LINK" + linkIndex + "\uE101",
        "<a href=\"" + root.escapeHtml(link.url) + "\" style=\"color: " + accentHex
          + "; text-decoration: underline;\"><span style=\"color: " + accentHex + ";\">"
          + root.escapeHtml(link.label) + "</span></a>"
      )
    }
    return html
  }

  function handleBackendLine(line) {
    var event
    try { event = JSON.parse(String(line || "")) } catch (e) { return }
    if (event.type === "ready") {
      root.lastBackendReadyMs = root.backendStartedAt > 0
        ? Math.max(0, Math.round(Date.now() - root.backendStartedAt))
        : -1
      root.applyOpenRouterPayload(event, false)
      if (event.retention) root.historyRetention = String(event.retention)
      root.activeConversationId = event.conversationId ? String(event.conversationId) : ""
      if (event.clearedActiveConversation) {
        root.blankDraft = ""
        root.blankDraftAttachments = []
        root.stagedAttachments = []
        if (prompt) prompt.text = ""
      }
      root.replaceMessages(event.messages || [])
      root.connected = true
      root.thinking = false
      root.activeExecutionId = ""
      root.modelChangePending = false
      root.lastTurnFailed = false
      root.errorDetails = null
      root.errorDetailsText = ""
      errorDetailsPopup.close()
      root.notice = event.notice || "Ready"
      root.availableModels = event.models || []
      root.updateModelSelection(event.model)
      if (root.pendingOpenAction === "newChat") {
        root.pendingOpenAction = ""
        root.newChat()
        return
      }
      if (root.pendingOpenAction === "history") {
        root.pendingOpenAction = ""
        root.openHistory()
        return
      }
      Qt.callLater(function() {
        root.focusActiveView()
      })
    } else if (event.type === "imagesStaged") {
      var incoming = Array.isArray(event.attachments) ? event.attachments : []
      if (incoming.length > 0) {
        var combined = Array.isArray(root.stagedAttachments) ? root.stagedAttachments.slice() : []
        for (var s = 0; s < incoming.length && combined.length < 5; s++) {
          combined.push(incoming[s])
        }
        root.stagedAttachments = combined
      }
      if (event.notice) {
        root.notice = String(event.notice)
      }
    } else if (event.type === "clipboardPasteResult") {
      if (event.hasImage) {
        var pasted = Array.isArray(event.attachments) ? event.attachments : []
        if (pasted.length > 0) {
          var nextStaged = Array.isArray(root.stagedAttachments) ? root.stagedAttachments.slice() : []
          for (var p = 0; p < pasted.length && nextStaged.length < 5; p++) {
            nextStaged.push(pasted[p])
          }
          root.stagedAttachments = nextStaged
        }
        if (event.notice) {
          root.notice = String(event.notice)
        }
      } else {
        if (event.notice) {
          root.notice = String(event.notice)
        }
        if (prompt) prompt.paste()
      }
    } else if (event.type === "imageCopied") {
      if (event.copied) {
        root.noticeBeforeCopy = root.notice
        root.notice = String(event.notice || "Image copied")
        copyNoticeTimer.restart()
      } else if (event.notice) {
        root.notice = String(event.notice)
      }
    } else if (event.type === "conversation") {
      root.activeConversationId = event.conversationId ? String(event.conversationId) : ""
    } else if (event.type === "history") {
      root.historyEntries = Array.isArray(event.history) ? event.history : []
      root.selectedHistoryIndex = root.historyEntries.length === 0
        ? 0
        : Math.max(0, Math.min(root.selectedHistoryIndex, root.historyEntries.length - 1))
      if (event.removedConversationId) {
        root.clearDraftForConversation(String(event.removedConversationId))
        if (root.historyOpen && root.historyQuery.trim() !== "") {
          root.sendCommand({ type: "searchHistory", query: root.historyQuery })
        }
      }
    } else if (event.type === "retentionPreview") {
      var nextRetention = String(event.retention || "")
      var pruneCount = Number(event.pruneCount) || 0
      if (event.isShorter && pruneCount > 0) {
        root.pendingRetention = nextRetention
        root.pendingRetentionPruneCount = pruneCount
      } else if (nextRetention !== "") {
        root.pendingRetention = ""
        root.pendingRetentionPruneCount = 0
        root.sendCommand({ type: "setRetention", retention: nextRetention })
      }
    } else if (event.type === "retentionUpdated") {
      if (event.retention) root.historyRetention = String(event.retention)
      root.pendingRetention = ""
      root.pendingRetentionPruneCount = 0
      if (Array.isArray(event.removedConversationIds)) {
        for (var rIdx = 0; rIdx < event.removedConversationIds.length; rIdx++) {
          root.clearDraftForConversation(String(event.removedConversationIds[rIdx]))
        }
      }
      if (Array.isArray(event.history)) {
        root.historyEntries = event.history
      }
      var prunedTotal = Number(event.removedCount) || 0
      var policyLabel = root.retentionDisplayName(root.historyRetention)
      root.historySettingsStatus = prunedTotal > 0
        ? ("Retention updated to " + policyLabel + " · " + prunedTotal + " " + (prunedTotal === 1 ? "conversation" : "conversations") + " pruned.")
        : ("Retention updated to " + policyLabel + ".")
    } else if (event.type === "historyCleared") {
      root.pendingClearAllHistory = false
      root.pendingRetention = ""
      root.pendingRetentionPruneCount = 0
      root.historyEntries = []
      root.historyQuery = ""
      root.selectedHistoryIndex = 0
      root.draftsByConversation = ({})
      root.blankDraft = ""
      root.blankDraftAttachments = []
      root.stagedAttachments = []
      root.historySettingsStatus = "All saved conversations and attachments cleared."
    } else if (event.type === "modelsUpdated") {
      root.applyOpenRouterPayload(event, true)
      root.availableModels = event.models || []
      root.updateModelSelection(event.model || "")
      if (root.openRouterConfigured && root.availableModels.length > 0) {
        root.connected = true
        root.lastTurnFailed = false
        root.notice = "Ready"
      } else if (!root.openRouterConfigured) {
        root.notice = "Add an OpenRouter API key in Settings to start chatting."
      }
    } else if (event.type === "shortcutUpdated") {
      root.recordingShortcut = false
      if (event.shortcutBind) root.shortcutBind = String(event.shortcutBind)
      if (event.shortcutLabel) root.shortcutLabel = String(event.shortcutLabel)
      root.syncBarWidgetShortcut(root.shortcutLabel, root.shortcutBind)
      root.shortcutStatus = "Saved · Global shortcut is now " + root.shortcutLabel + " (active in Hyprland)."
    } else if (event.type === "modelSelected") {
      root.modelChangePending = false
      root.updateModelSelection(event.model)
      root.notice = "Ready"
      Qt.callLater(function() { if (root.opened && !root.settingsOpen) prompt.forceActiveFocus() })
    } else if (event.type === "activeModel") {
      var activeName = root.displayModelName(event.model)
      root.modelIndicator = event.model && event.model !== root.selectedModel
        ? activeName + " · routed"
        : activeName
    } else if (event.type === "delta") {
      root.appendDelta(event.itemId, event.delta)
    } else if (event.type === "message") {
      root.replaceMessage(event.itemId, event.text)
    } else if (event.type === "replyPlaceholderRemoved") {
      root.removeMessageById(event.itemId)
    } else if (event.type === "searching") {
      root.notice = "Searching the web…"
    } else if (event.type === "done") {
      root.streamingId = ""
      root.thinking = false
      root.activeExecutionId = ""
      root.connected = true
      if (!root.lastTurnFailed) root.notice = "Ready"
      if (!root.opened && backend.running) {
        warmShutdownTimer.restart()
      } else {
        Qt.callLater(function() { if (root.opened && !root.settingsOpen) prompt.forceActiveFocus() })
      }
    } else if (event.type === "metric") {
      if (event.name === "first-token") root.lastFirstTokenMs = Number(event.durationMs)
      else if (event.name === "response") root.lastResponseMs = Number(event.durationMs)
    } else if (event.type === "error" || event.type === "fatal") {
      root.applyOpenRouterPayload(event, false)
      root.modelChangePending = false
      if (root.selectedModel) root.updateModelSelection(root.selectedModel)
      root.streamingId = ""
      root.thinking = Boolean(event.busy)
      if (!root.thinking) root.activeExecutionId = ""
      if (event.type === "error" && Boolean(event.executionId)) {
        root.lastTurnFailed = true
      }
      root.errorDetails = event.errorDetails || null
      root.errorDetailsText = (event.errorDetails && event.errorDetails.summary)
        ? String(event.errorDetails.summary)
        : String(event.message || "")
      root.notice = String(event.message || "Something went wrong.")
      if (event.type === "fatal") root.connected = false
      if (!root.opened && backend.running && !root.thinking) {
        warmShutdownTimer.restart()
      }
    }
  }

  Process {
    id: backend
    stdinEnabled: true
    stdout: SplitParser { onRead: function(line) { root.handleBackendLine(line) } }
    stderr: SplitParser {
      onRead: function(line) {
        if (String(line || "").trim() !== "") root.notice = String(line).trim()
      }
    }
    onExited: function(exitCode) {
      if (!root.expectedStop) {
        root.connected = false
        root.thinking = false
        if (root.opened && (root.notice === "Starting OmachatGPT…" || root.notice === "Ready"))
          root.notice = "OmachatGPT stopped unexpectedly (exit " + exitCode + ")"
      }
      root.expectedStop = false
    }
  }

  Timer {
    id: warmShutdownTimer
    interval: root.warmTimeoutMs
    repeat: false
    onTriggered: if (!root.opened && !root.thinking) root.stopBackend()
  }

  Timer {
    id: copyNoticeTimer
    interval: 1400
    repeat: false
    onTriggered: {
      if (/ copied$/.test(root.notice)) root.notice = root.noticeBeforeCopy || "Ready"
    }
  }

  Component.onDestruction: root.stopBackend()

  PanelWindow {
    id: panel
    visible: root.opened
    anchors { top: true; bottom: true; left: true; right: true }
    color: "transparent"
    exclusionMode: ExclusionMode.Ignore
    WlrLayershell.namespace: "omachatgpt"
    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.keyboardFocus: (root.opened && !root.fileDialogOpen) ? WlrKeyboardFocus.Exclusive : WlrKeyboardFocus.None

    FileDialog {
      id: imageFileDialog
      title: "Attach images"
      fileMode: FileDialog.OpenFiles
      nameFilters: ["Images (*.png *.jpg *.jpeg *.webp *.gif *.tif *.tiff *.heic *.heif *.bmp)"]
      onAccepted: {
        root.fileDialogOpen = false
        var paths = []
        for (var i = 0; i < selectedFiles.length; i++) {
          paths.push(String(selectedFiles[i]))
        }
        if (paths.length > 0) {
          root.sendCommand({
            type: "stageImageFiles",
            paths: paths,
            existingCount: root.stagedAttachments ? root.stagedAttachments.length : 0
          })
        }
        Qt.callLater(function() { root.focusActiveView() })
      }
      onRejected: {
        root.fileDialogOpen = false
        Qt.callLater(function() { root.focusActiveView() })
      }
    }

    Rectangle {
      anchors.fill: parent
      color: Qt.rgba(0, 0, 0, 0.38)
    }

    MouseArea {
      anchors.fill: parent
      onClicked: root.dismiss()
    }

    BorderSurface {
      id: card
      focus: true
      width: Math.min(Style.space(560), Math.max(Style.space(420), panel.width) - root.rightClearance - Style.gapsOut)
      height: Math.min(Style.space(820), Math.max(Style.space(560), panel.height) - root.topClearance - Style.gapsOut)
      anchors.top: parent.top
      anchors.topMargin: root.topClearance
      anchors.right: parent.right
      anchors.rightMargin: root.rightClearance
      color: Color.popups.background
      borderSpec: root.borderSpec
      radius: Style.cornerRadius
      padding: Style.spacing.panelPadding

      Keys.onPressed: function(event) {
        if (event.key === Qt.Key_Escape) {
          if (root.lightboxOpen) root.closeLightbox()
          else if (errorDetailsPopup.opened) errorDetailsPopup.close()
          else if (modelPopup.opened) modelPopup.close()
          else if (root.settingsOpen) root.closeSettings()
          else if (root.helpOpen) root.closeHelp()
          else if (root.historyOpen) {
            if (root.pendingDeleteEntry) root.cancelDeleteHistoryConversation()
            else root.closeHistory()
          } else if (root.thinking) root.interrupt()
          else root.dismiss()
          event.accepted = true
        } else if ((event.modifiers & Qt.ControlModifier) && event.key === Qt.Key_W) {
          root.dismiss()
          event.accepted = true
        } else if ((event.modifiers & Qt.ControlModifier) && event.key === Qt.Key_K) {
          root.toggleHistory()
          event.accepted = true
        } else if ((event.modifiers & (Qt.ControlModifier | Qt.MetaModifier)) && event.key === Qt.Key_N) {
          root.newChat()
          event.accepted = true
        } else if ((event.modifiers & Qt.ControlModifier) && event.key === Qt.Key_Comma) {
          root.toggleSettings()
          event.accepted = true
        }
      }

      MouseArea {
        anchors.fill: parent
        onClicked: {
          if (modelPopup.opened) modelPopup.close()
          if (errorDetailsPopup.opened) errorDetailsPopup.close()
        }
      }

      DropArea {
        id: panelDropArea
        anchors.fill: parent
        enabled: root.connected && root.openRouterConfigured && !root.thinking && !root.modelChangePending && !root.settingsOpen && !root.historyOpen && !root.helpOpen && !root.lightboxOpen
        onEntered: function(drag) {
          if (drag.hasUrls && drag.urls && drag.urls.length > 0) {
            drag.accept(Qt.CopyAction)
            root.dropTargetActive = true
          } else {
            drag.accepted = false
          }
        }
        onExited: {
          root.dropTargetActive = false
        }
        onDropped: function(drop) {
          root.dropTargetActive = false
          if (!drop.hasUrls || !drop.urls || drop.urls.length === 0) return
          var paths = []
          for (var i = 0; i < drop.urls.length; i++) {
            paths.push(String(drop.urls[i]))
          }
          if (paths.length > 0) {
            drop.accept(Qt.CopyAction)
            root.sendCommand({
              type: "stageImageFiles",
              paths: paths,
              existingCount: root.stagedAttachments ? root.stagedAttachments.length : 0
            })
          }
        }
      }

      Column {
        anchors.fill: parent
        anchors.topMargin: card.contentTopInset
        anchors.rightMargin: card.contentRightInset
        anchors.bottomMargin: card.contentBottomInset
        anchors.leftMargin: card.contentLeftInset
        spacing: Style.space(10)

        // ---------- Header ----------
        Item {
          width: parent.width
          height: Style.space(32)

          Row {
            anchors.left: parent.left
            anchors.verticalCenter: parent.verticalCenter
            spacing: Style.space(8)

            Text {
              anchors.verticalCenter: parent.verticalCenter
              text: "\uDB80\uDF69"
              color: root.accent
              font.family: Style.font.family
              font.pixelSize: Style.font.title
            }

            Text {
              anchors.verticalCenter: parent.verticalCenter
              text: root.settingsOpen
                ? "OmachatGPT Settings"
                : (root.helpOpen
                  ? "OmachatGPT Help"
                  : (root.historyOpen ? "History" : "OmachatGPT"))
              color: root.accent
              font.family: Style.font.family
              font.pixelSize: Style.font.title
              font.bold: true
            }
          }

          Row {
            id: headerControls
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            spacing: Style.space(6)

            // OpenRouter Model Picker Trigger
            BorderSurface {
              id: modelPickerButton
              visible: !root.settingsOpen && !root.historyOpen && !root.helpOpen
              width: Math.min(
                Style.space(260),
                Math.max(Style.space(140), modelPickerLabel.implicitWidth + Style.space(34))
              )
              height: Style.space(28)
              radius: Style.cornerRadius
              enabled: !root.thinking && !root.modelChangePending
              opacity: enabled ? 1.0 : 0.55

              readonly property bool _hot: modelPickerMouse.containsMouse || modelPopup.opened
              readonly property var _spec: Border.controlSpec(modelPopup.opened ? "focus" : (_hot ? "hover-cursor" : "normal"), root.foreground, root.accent)

              color: Style.controlFill(modelPopup.opened, _hot, root.foreground, root.accent)
              borderSpec: _spec

              Text {
                id: modelPickerLabel
                textFormat: Text.PlainText
                anchors.left: parent.left
                anchors.leftMargin: Style.space(10)
                anchors.right: modelChevron.left
                anchors.rightMargin: Style.space(6)
                anchors.verticalCenter: parent.verticalCenter
                text: root.modelIndicator || "Select Model"
                color: root.foreground
                font.family: Style.font.family
                font.pixelSize: Style.font.caption
                font.bold: true
                elide: Text.ElideRight
              }

              Text {
                id: modelChevron
                textFormat: Text.PlainText
                anchors.right: parent.right
                anchors.rightMargin: Style.space(8)
                anchors.verticalCenter: parent.verticalCenter
                text: "󰅀"
                color: root.dim
                font.family: Style.font.family
                font.pixelSize: Style.font.caption
              }

              MouseArea {
                id: modelPickerMouse
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: parent.enabled ? Qt.PointingHandCursor : Qt.ArrowCursor
                onClicked: {
                  if (!parent.enabled) return
                  if (modelPopup.opened) modelPopup.close()
                  else modelPopup.open()
                }
              }

              PanelToolTip {
                visible: modelPickerMouse.containsMouse && !modelPopup.opened
                text: "Select OpenRouter model"
                fontFamily: Style.font.family
              }

              Popup {
                id: modelPopup
                x: modelPickerButton.width - width
                y: modelPickerButton.height + Style.space(4)
                width: Style.space(260)
                padding: Style.space(6)
                modal: false
                focus: true
                closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside

                background: BorderSurface {
                  color: Color.popups.background
                  borderSpec: root.borderSpec
                  radius: Style.cornerRadius
                }

                contentItem: Flickable {
                  implicitHeight: Math.min(Style.space(420), modelMenuColumn.implicitHeight)
                  contentWidth: width
                  contentHeight: modelMenuColumn.implicitHeight
                  clip: true
                  boundsBehavior: Flickable.StopAtBounds
                  interactive: contentHeight > height
                  ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }

                  Column {
                    id: modelMenuColumn
                    width: parent.width
                    spacing: Style.space(2)

                    Repeater {
                      model: root.availableModels
                      delegate: ModelMenuItem {
                        required property var modelData
                        width: modelMenuColumn.width
                        label: String(modelData.displayName || modelData.model)
                        selected: modelData.model === root.selectedModel
                        onTriggered: root.chooseModel(modelData.model)
                      }
                    }

                    ModelMenuItem {
                      visible: root.availableModels.length === 0
                      width: modelMenuColumn.width
                      label: "Configure OpenRouter in Settings…"
                      selected: false
                      accentText: true
                      onTriggered: root.openSettings()
                    }

                    PanelSeparator {
                      visible: root.availableModels.length > 0
                      foreground: root.foreground
                    }

                    ModelMenuItem {
                      visible: root.availableModels.length > 0
                      width: modelMenuColumn.width
                      label: "OpenRouter Settings…"
                      selected: false
                      onTriggered: root.openSettings()
                    }
                  }
                }
              }
            }

            // History Toggle Button (visible outside Settings and Help)
            PanelActionButton {
              id: historyHeaderButton
              visible: !root.settingsOpen && !root.helpOpen
              size: Style.space(28)
              iconText: root.historyOpen ? "󰅖" : "󰋚"
              tooltipText: root.historyOpen ? "Back to conversation (Esc)" : "History (Ctrl+K)"
              enabled: root.connected && !root.thinking && !root.modelChangePending
              opacity: enabled ? 1.0 : 0.45
              foreground: root.historyOpen ? root.accent : root.foreground
              hoverColor: root.accent
              bordered: true
              fontFamily: Style.font.family
              fontSize: Style.font.body
              onClicked: root.toggleHistory()
            }

            // Close Settings / Help Button
            PanelActionButton {
              visible: root.settingsOpen || root.helpOpen
              size: Style.space(28)
              iconText: "󰅖"
              tooltipText: "Back to conversation (Esc)"
              foreground: root.accent
              hoverColor: root.accent
              bordered: true
              fontFamily: Style.font.family
              fontSize: Style.font.body
              onClicked: root.settingsOpen ? root.closeSettings() : root.closeHelp()
            }
          }
        }

        Rectangle { width: parent.width; height: 1; color: Color.popups.border }

        // ---------- Settings View ----------
        Flickable {
          id: settingsScroll
          visible: root.settingsOpen
          width: parent.width
          height: parent.height - Style.space(52)
          contentWidth: width
          contentHeight: settingsColumn.implicitHeight
          clip: true
          boundsBehavior: Flickable.StopAtBounds
          interactive: contentHeight > height
          ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }

          Keys.onPressed: function(event) {
            if (event.key === Qt.Key_Escape) {
              root.closeSettings()
              event.accepted = true
            } else if ((event.modifiers & Qt.ControlModifier) && event.key === Qt.Key_W) {
              root.dismiss()
              event.accepted = true
            } else if ((event.modifiers & Qt.ControlModifier) && event.key === Qt.Key_Comma) {
              root.closeSettings()
              event.accepted = true
            }
          }

          Column {
            id: settingsColumn
            width: settingsScroll.width
            spacing: Style.space(14)

            // Global Shortcut Card
            BorderSurface {
              width: parent.width
              implicitHeight: shortcutCardColumn.implicitHeight + Style.space(28)
              color: Style.normalFillFor(root.foreground, root.accent)
              borderSpec: Border.controlSpec("normal", root.foreground, root.accent)
              radius: Style.cornerRadius
              padding: Style.space(14)

              Column {
                id: shortcutCardColumn
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.top: parent.top
                anchors.margins: Style.space(14)
                spacing: Style.space(10)

                Item {
                  width: parent.width
                  height: Style.spacing.controlHeight

                  Text {
                    textFormat: Text.PlainText
                    anchors.left: parent.left
                    anchors.verticalCenter: parent.verticalCenter
                    text: "Global shortcut"
                    color: root.foreground
                    font.family: Style.font.family
                    font.pixelSize: Style.font.subtitle
                    font.bold: true
                  }

                  Row {
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: Style.space(6)

                    BorderSurface {
                      id: shortcutRecorderButton
                      focus: true
                      width: Math.max(Style.space(135), shortcutRecorderLabel.implicitWidth + Style.space(24))
                      height: Style.spacing.controlHeight
                      radius: Style.cornerRadius

                      readonly property bool _hot: shortcutRecorderMouse.containsMouse || root.recordingShortcut
                      color: Style.controlFill(root.recordingShortcut, _hot, root.foreground, root.accent)
                      borderSpec: Border.controlSpec(
                        root.recordingShortcut ? "focus" : (_hot ? "hover-cursor" : "normal"),
                        root.foreground,
                        root.accent
                      )

                      Text {
                        id: shortcutRecorderLabel
                        textFormat: Text.PlainText
                        anchors.centerIn: parent
                        text: root.recordingShortcut ? "Press shortcut…" : root.shortcutLabel
                        color: root.recordingShortcut ? root.accent : root.foreground
                        font.family: Style.font.family
                        font.pixelSize: Style.font.bodySmall
                        font.bold: true
                      }

                      MouseArea {
                        id: shortcutRecorderMouse
                        anchors.fill: parent
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onClicked: {
                          if (root.recordingShortcut) root.cancelShortcutRecording()
                          else root.beginShortcutRecording()
                        }
                      }

                      Keys.priority: Keys.BeforeItem
                      Keys.onPressed: function(event) {
                        if (!root.recordingShortcut) return
                        if (event.key === Qt.Key_Escape) {
                          root.cancelShortcutRecording()
                          event.accepted = true
                          return
                        }
                        var parsed = root.keyEventToShortcutSpec(event)
                        if (!parsed) {
                          event.accepted = true
                          return
                        }
                        if (parsed.error) {
                          root.shortcutStatus = parsed.error
                          event.accepted = true
                          return
                        }
                        root.applyShortcutSpec(parsed.spec)
                        event.accepted = true
                      }
                    }

                    Button {
                      visible: root.shortcutLabel !== "Option+Space"
                      text: "Reset"
                      height: Style.spacing.controlHeight
                      bordered: true
                      foreground: root.foreground
                      accent: root.accent
                      fontFamily: Style.font.family
                      fontSize: Style.font.caption
                      tooltipText: "Reset shortcut to Option+Space"
                      onClicked: root.applyShortcutSpec("Option+Space")
                    }
                  }
                }

                Text {
                  textFormat: Text.PlainText
                  width: parent.width
                  text: root.shortcutStatus
                  color: root.recordingShortcut ? root.accent : root.dim
                  wrapMode: Text.WordWrap
                  font.family: Style.font.family
                  font.pixelSize: Style.font.caption
                }
              }
            }

            // OpenRouter Configuration Card
            BorderSurface {
              width: parent.width
              implicitHeight: openRouterCardColumn.implicitHeight + Style.space(28)
              color: Style.normalFillFor(root.foreground, root.accent)
              borderSpec: Border.controlSpec("normal", root.foreground, root.accent)
              radius: Style.cornerRadius
              padding: Style.space(14)

              Column {
                id: openRouterCardColumn
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.top: parent.top
                anchors.margins: Style.space(14)
                spacing: Style.space(10)

                Item {
                  width: parent.width
                  height: Style.space(22)

                  Text {
                    textFormat: Text.PlainText
                    anchors.left: parent.left
                    anchors.verticalCenter: parent.verticalCenter
                    text: "OpenRouter"
                    color: root.foreground
                    font.family: Style.font.family
                    font.pixelSize: Style.font.subtitle
                    font.bold: true
                  }

                  Row {
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: Style.space(6)

                    Rectangle {
                      width: Style.space(8)
                      height: Style.space(8)
                      radius: width / 2
                      anchors.verticalCenter: parent.verticalCenter
                      color: root.openRouterConfigured ? "#3fb950" : root.dim
                    }

                    Text {
                      textFormat: Text.PlainText
                      anchors.verticalCenter: parent.verticalCenter
                      text: root.openRouterConfigured ? "Active" : "Not configured"
                      color: root.openRouterConfigured ? root.foreground : root.dim
                      font.family: Style.font.family
                      font.pixelSize: Style.font.caption
                    }
                  }
                }

                Item {
                  width: parent.width
                  height: Style.spacing.controlHeight

                  TextField {
                    id: keyField
                    anchors.left: parent.left
                    anchors.right: keyButtonsRow.left
                    anchors.rightMargin: Style.space(6)
                    anchors.verticalCenter: parent.verticalCenter
                    height: Style.spacing.controlHeight
                    password: !root.showOpenRouterKey
                    placeholderText: "OpenRouter API key (sk-or-v1-…)"
                    text: root.openRouterKey
                    foreground: root.foreground
                    accent: root.accent
                    onAccepted: root.saveOpenRouter()
                    Keys.onEscapePressed: root.closeSettings()
                  }

                  Row {
                    id: keyButtonsRow
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: Style.space(6)

                    PanelActionButton {
                      size: Style.spacing.controlHeight
                      iconText: root.showOpenRouterKey ? "󰈉" : "󰈈"
                      tooltipText: root.showOpenRouterKey ? "Hide API key" : "Show API key"
                      foreground: root.foreground
                      hoverColor: root.accent
                      bordered: true
                      fontFamily: Style.font.family
                      onClicked: root.showOpenRouterKey = !root.showOpenRouterKey
                    }

                    Button {
                      text: "Paste"
                      height: Style.spacing.controlHeight
                      bordered: true
                      foreground: root.foreground
                      accent: root.accent
                      fontFamily: Style.font.family
                      fontSize: Style.font.caption
                      tooltipText: "Paste API key from clipboard and save"
                      onClicked: root.pasteOpenRouterKey()
                    }

                    Button {
                      text: "Save Key"
                      height: Style.spacing.controlHeight
                      bordered: true
                      selected: true
                      foreground: root.foreground
                      accent: root.accent
                      fontFamily: Style.font.family
                      fontSize: Style.font.caption
                      onClicked: root.saveOpenRouter()
                    }
                  }
                }

                Text {
                  textFormat: Text.PlainText
                  width: parent.width
                  text: root.openRouterStatus
                  color: root.dim
                  wrapMode: Text.WordWrap
                  font.family: Style.font.family
                  font.pixelSize: Style.font.caption
                }

                PanelSeparator { foreground: root.foreground }

                Item {
                  width: parent.width
                  height: Style.space(26)

                  Text {
                    textFormat: Text.PlainText
                    anchors.left: parent.left
                    anchors.verticalCenter: parent.verticalCenter
                    text: "Open-source models"
                    color: root.foreground
                    font.family: Style.font.family
                    font.pixelSize: Style.font.body
                    font.bold: true
                  }

                  Button {
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    text: "Reset Defaults"
                    bordered: true
                    foreground: root.foreground
                    accent: root.accent
                    fontFamily: Style.font.family
                    fontSize: Style.font.caption
                    horizontalPadding: Style.space(8)
                    verticalPadding: Style.space(3)
                    onClicked: root.resetOpenRouterModels()
                  }
                }

                Column {
                  width: parent.width
                  spacing: Style.space(5)

                  Repeater {
                    model: root.openRouterModels
                    delegate: BorderSurface {
                      required property var modelData
                      width: parent.width
                      height: Style.space(30)
                      radius: Style.cornerRadius
                      color: Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.05)
                      borderSpec: Border.none()

                      Item {
                        anchors.fill: parent
                        anchors.leftMargin: Style.space(10)
                        anchors.rightMargin: Style.space(6)

                        Text {
                          id: rowDisplayName
                          textFormat: Text.PlainText
                          anchors.left: parent.left
                          anchors.verticalCenter: parent.verticalCenter
                          text: String(modelData.displayName || modelData.model)
                          color: root.foreground
                          font.family: Style.font.family
                          font.pixelSize: Style.font.bodySmall
                          font.bold: true
                          elide: Text.ElideRight
                        }

                        Text {
                          textFormat: Text.PlainText
                          anchors.left: rowDisplayName.right
                          anchors.leftMargin: Style.space(8)
                          anchors.right: removeModelButton.left
                          anchors.rightMargin: Style.space(6)
                          anchors.verticalCenter: parent.verticalCenter
                          text: String(modelData.model || "")
                          color: root.dim
                          font.family: Style.font.family
                          font.pixelSize: Style.font.caption
                          elide: Text.ElideRight
                        }

                        PanelActionButton {
                          id: removeModelButton
                          anchors.right: parent.right
                          anchors.verticalCenter: parent.verticalCenter
                          size: Style.space(22)
                          iconText: "󰅖"
                          tooltipText: "Remove " + String(modelData.displayName || modelData.model)
                          enabled: root.openRouterModels.length > 1
                          foreground: root.dim
                          hoverColor: root.urgent
                          fontFamily: Style.font.family
                          fontSize: Style.font.caption
                          onClicked: root.removeOpenRouterModel(modelData.model)
                        }
                      }
                    }
                  }
                }

                Item {
                  width: parent.width
                  height: Style.spacing.controlHeight

                  TextField {
                    id: addModelField
                    anchors.left: parent.left
                    anchors.right: addModelButton.left
                    anchors.rightMargin: Style.space(6)
                    anchors.verticalCenter: parent.verticalCenter
                    height: Style.spacing.controlHeight
                    placeholderText: "Add model (slug or slug | Display Name)"
                    text: root.newModelInput
                    foreground: root.foreground
                    accent: root.accent
                    onTextChanged: root.newModelInput = text
                    onAccepted: root.addOpenRouterModel()
                    Keys.onEscapePressed: root.closeSettings()
                  }

                  Button {
                    id: addModelButton
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    text: "Add"
                    height: Style.spacing.controlHeight
                    bordered: true
                    enabled: String(addModelField.text || "").trim() !== ""
                    opacity: enabled ? 1.0 : 0.5
                    foreground: root.foreground
                    accent: root.accent
                    fontFamily: Style.font.family
                    fontSize: Style.font.caption
                    onClicked: root.addOpenRouterModel()
                  }
                }
              }
            }

            // Conversation History Card
            BorderSurface {
              width: parent.width
              implicitHeight: historySettingsColumn.implicitHeight + Style.space(28)
              color: Style.normalFillFor(root.foreground, root.accent)
              borderSpec: Border.controlSpec("normal", root.foreground, root.accent)
              radius: Style.cornerRadius
              padding: Style.space(14)

              Column {
                id: historySettingsColumn
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.top: parent.top
                anchors.margins: Style.space(14)
                spacing: Style.space(10)

                Text {
                  textFormat: Text.PlainText
                  text: "Conversation History"
                  color: root.foreground
                  font.family: Style.font.family
                  font.pixelSize: Style.font.subtitle
                  font.bold: true
                }

                Text {
                  textFormat: Text.PlainText
                  width: parent.width
                  text: "Keep saved conversations based on their last message activity. Old conversations are pruned automatically on startup."
                  color: root.dim
                  wrapMode: Text.WordWrap
                  font.family: Style.font.family
                  font.pixelSize: Style.font.caption
                }

                Flow {
                  width: parent.width
                  spacing: Style.space(6)

                  Repeater {
                    model: root.retentionOptions
                    delegate: Button {
                      required property var modelData
                      text: String(modelData.label)
                      bordered: true
                      selected: root.historyRetention === String(modelData.value)
                      enabled: root.connected && !root.thinking && !root.modelChangePending
                      opacity: enabled ? 1.0 : 0.5
                      foreground: root.foreground
                      accent: root.accent
                      fontFamily: Style.font.family
                      fontSize: Style.font.caption
                      horizontalPadding: Style.space(10)
                      verticalPadding: Style.space(4)
                      onClicked: root.requestRetentionChange(modelData.value)
                    }
                  }
                }

                // Shortening retention confirmation banner
                BorderSurface {
                  visible: root.pendingRetention !== ""
                  width: parent.width
                  implicitHeight: retentionConfirmColumn.implicitHeight + Style.space(18)
                  color: Qt.rgba(root.urgent.r, root.urgent.g, root.urgent.b, 0.14)
                  borderSpec: Border.controlSpec("focus", root.urgent, root.urgent)
                  radius: Style.cornerRadius

                  Column {
                    id: retentionConfirmColumn
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.leftMargin: Style.space(10)
                    anchors.rightMargin: Style.space(10)
                    spacing: Style.space(8)

                    Text {
                      textFormat: Text.PlainText
                      width: parent.width
                      text: "Shortening retention to " + root.retentionDisplayName(root.pendingRetention)
                        + " will permanently delete " + root.pendingRetentionPruneCount + " saved "
                        + (root.pendingRetentionPruneCount === 1 ? "conversation" : "conversations") + "."
                      color: root.foreground
                      wrapMode: Text.WordWrap
                      font.family: Style.font.family
                      font.pixelSize: Style.font.bodySmall
                      font.bold: true
                    }

                    Row {
                      spacing: Style.space(6)

                      Button {
                        text: "Cancel"
                        bordered: true
                        foreground: root.foreground
                        accent: root.accent
                        fontFamily: Style.font.family
                        fontSize: Style.font.caption
                        horizontalPadding: Style.space(8)
                        verticalPadding: Style.space(3)
                        onClicked: root.cancelRetentionChange()
                      }

                      Button {
                        text: "Delete " + root.pendingRetentionPruneCount + " & Apply"
                        bordered: true
                        selected: true
                        foreground: root.foreground
                        accent: root.urgent
                        fontFamily: Style.font.family
                        fontSize: Style.font.caption
                        horizontalPadding: Style.space(8)
                        verticalPadding: Style.space(3)
                        onClicked: root.confirmRetentionChange()
                      }
                    }
                  }
                }

                // Clear All History confirmation banner
                BorderSurface {
                  visible: root.pendingClearAllHistory
                  width: parent.width
                  implicitHeight: clearAllConfirmColumn.implicitHeight + Style.space(18)
                  color: Qt.rgba(root.urgent.r, root.urgent.g, root.urgent.b, 0.14)
                  borderSpec: Border.controlSpec("focus", root.urgent, root.urgent)
                  radius: Style.cornerRadius

                  Column {
                    id: clearAllConfirmColumn
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.leftMargin: Style.space(10)
                    anchors.rightMargin: Style.space(10)
                    spacing: Style.space(8)

                    Text {
                      textFormat: Text.PlainText
                      width: parent.width
                      text: "Delete all saved conversations and local image attachments? This cannot be undone."
                      color: root.foreground
                      wrapMode: Text.WordWrap
                      font.family: Style.font.family
                      font.pixelSize: Style.font.bodySmall
                      font.bold: true
                    }

                    Row {
                      spacing: Style.space(6)

                      Button {
                        text: "Cancel"
                        bordered: true
                        foreground: root.foreground
                        accent: root.accent
                        fontFamily: Style.font.family
                        fontSize: Style.font.caption
                        horizontalPadding: Style.space(8)
                        verticalPadding: Style.space(3)
                        onClicked: root.cancelClearAllHistory()
                      }

                      Button {
                        text: "Clear All History"
                        bordered: true
                        selected: true
                        foreground: root.foreground
                        accent: root.urgent
                        fontFamily: Style.font.family
                        fontSize: Style.font.caption
                        horizontalPadding: Style.space(8)
                        verticalPadding: Style.space(3)
                        onClicked: root.confirmClearAllHistory()
                      }
                    }
                  }
                }

                Item {
                  width: parent.width
                  height: Style.spacing.controlHeight

                  Text {
                    textFormat: Text.PlainText
                    anchors.left: parent.left
                    anchors.right: clearAllHistoryButton.left
                    anchors.rightMargin: Style.space(8)
                    anchors.verticalCenter: parent.verticalCenter
                    text: root.historySettingsStatus !== ""
                      ? root.historySettingsStatus
                      : "Removes all saved conversations and attachments."
                    color: root.dim
                    elide: Text.ElideRight
                    font.family: Style.font.family
                    font.pixelSize: Style.font.caption
                  }

                  Button {
                    id: clearAllHistoryButton
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    text: "Clear All History…"
                    bordered: true
                    enabled: root.connected && !root.thinking && !root.modelChangePending
                    opacity: enabled ? 1.0 : 0.5
                    foreground: root.urgent
                    accent: root.urgent
                    fontFamily: Style.font.family
                    fontSize: Style.font.caption
                    horizontalPadding: Style.space(10)
                    verticalPadding: Style.space(4)
                    onClicked: root.requestClearAllHistory()
                  }
                }
              }
            }

            // Shortcut & Bar Info Card
            BorderSurface {
              width: parent.width
              implicitHeight: infoCardColumn.implicitHeight + Style.space(28)
              color: Style.normalFillFor(root.foreground, root.accent)
              borderSpec: Border.controlSpec("normal", root.foreground, root.accent)
              radius: Style.cornerRadius
              padding: Style.space(14)

              Column {
                id: infoCardColumn
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.top: parent.top
                anchors.margins: Style.space(14)
                spacing: Style.space(8)

                Text {
                  textFormat: Text.PlainText
                  text: "Omarchy Bar & Shortcuts"
                  color: root.foreground
                  font.family: Style.font.family
                  font.pixelSize: Style.font.subtitle
                  font.bold: true
                }

                Text {
                  textFormat: Text.PlainText
                  width: parent.width
                  text: "• Bar icon: Click to open the pull-down menu (Open Chat, New Chat, History, Settings…).\n• Summon from anywhere with " + root.shortcutLabel + " (or `omarchy-shell shell toggle dpellerin.omachatgpt '{}'`).\n• Models run over HTTPS through OpenRouter using your API key above."
                  color: root.dim
                  wrapMode: Text.WordWrap
                  font.family: Style.font.family
                  font.pixelSize: Style.font.caption
                }
              }
            }

            Text {
              visible: root.settingsError !== ""
              textFormat: Text.PlainText
              width: parent.width
              text: root.settingsError
              color: root.urgent
              wrapMode: Text.WordWrap
              font.family: Style.font.family
              font.pixelSize: Style.font.caption
            }
          }
        }

        // ---------- Help View ----------
        Flickable {
          id: helpScroll
          visible: !root.settingsOpen && root.helpOpen
          focus: root.helpOpen
          width: parent.width
          height: parent.height - Style.space(52)
          contentWidth: width
          contentHeight: helpColumn.implicitHeight
          clip: true
          boundsBehavior: Flickable.StopAtBounds
          interactive: contentHeight > height
          ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }

          Keys.onPressed: function(event) {
            if (event.key === Qt.Key_Escape) {
              root.closeHelp()
              event.accepted = true
            } else if ((event.modifiers & Qt.ControlModifier) && event.key === Qt.Key_W) {
              root.dismiss()
              event.accepted = true
            } else if ((event.modifiers & Qt.ControlModifier) && event.key === Qt.Key_Comma) {
              root.openSettings()
              event.accepted = true
            } else if ((event.modifiers & Qt.ControlModifier) && event.key === Qt.Key_K) {
              root.openHistory()
              event.accepted = true
            }
          }

          Column {
            id: helpColumn
            width: helpScroll.width
            spacing: Style.space(12)

            BorderSurface {
              width: parent.width
              implicitHeight: helpConvColumn.implicitHeight + Style.space(28)
              color: Style.normalFillFor(root.foreground, root.accent)
              borderSpec: Border.controlSpec("normal", root.foreground, root.accent)
              radius: Style.cornerRadius
              padding: Style.space(14)

              Column {
                id: helpConvColumn
                width: parent.width
                spacing: Style.space(6)

                Text {
                  text: "CONVERSATION & PANEL"
                  color: root.accent
                  font.family: Style.font.family
                  font.pixelSize: Style.font.caption
                  font.bold: true
                }
                Text {
                  width: parent.width
                  textFormat: Text.PlainText
                  wrapMode: Text.WordWrap
                  color: root.foreground
                  font.family: Style.font.family
                  font.pixelSize: Style.font.caption
                  lineHeight: 1.45
                  text: root.configuredShortcutLabel + "  —  Toggle Panel\n"
                    + "Enter  —  Send message\n"
                    + "Shift+Enter  —  Insert newline\n"
                    + "Super+N / Ctrl+N  —  New Chat\n"
                    + "Ctrl+W  —  Hide Panel (active response continues)\n"
                    + "PageUp / PageDown  —  Scroll transcript\n"
                    + "Esc  —  Close lightbox / popup / view, stop response, or hide Panel"
                }
              }
            }

            BorderSurface {
              width: parent.width
              implicitHeight: helpImageColumn.implicitHeight + Style.space(28)
              color: Style.normalFillFor(root.foreground, root.accent)
              borderSpec: Border.controlSpec("normal", root.foreground, root.accent)
              radius: Style.cornerRadius
              padding: Style.space(14)

              Column {
                id: helpImageColumn
                width: parent.width
                spacing: Style.space(6)

                Text {
                  text: "COMPOSER & IMAGE ATTACHMENTS"
                  color: root.accent
                  font.family: Style.font.family
                  font.pixelSize: Style.font.caption
                  font.bold: true
                }
                Text {
                  width: parent.width
                  textFormat: Text.PlainText
                  wrapMode: Text.WordWrap
                  color: root.foreground
                  font.family: Style.font.family
                  font.pixelSize: Style.font.caption
                  lineHeight: 1.45
                  text: "Ctrl+V  —  Paste image from clipboard (or text if no image)\n"
                    + "Paperclip button / Drag & drop  —  Attach up to 5 images per message\n"
                    + "Click thumbnail  —  Open full-panel image lightbox\n"
                    + "Copy button on image-only message  —  Copy image to clipboard"
                }
              }
            }

            BorderSurface {
              width: parent.width
              implicitHeight: helpHistoryColumn.implicitHeight + Style.space(28)
              color: Style.normalFillFor(root.foreground, root.accent)
              borderSpec: Border.controlSpec("normal", root.foreground, root.accent)
              radius: Style.cornerRadius
              padding: Style.space(14)

              Column {
                id: helpHistoryColumn
                width: parent.width
                spacing: Style.space(6)

                Text {
                  text: "HISTORY & SETTINGS"
                  color: root.accent
                  font.family: Style.font.family
                  font.pixelSize: Style.font.caption
                  font.bold: true
                }
                Text {
                  width: parent.width
                  textFormat: Text.PlainText
                  wrapMode: Text.WordWrap
                  color: root.foreground
                  font.family: Style.font.family
                  font.pixelSize: Style.font.caption
                  lineHeight: 1.45
                  text: "Ctrl+K  —  Toggle History\n"
                    + "Up / Down / Enter  —  Select and reopen saved conversation\n"
                    + "Ctrl+Backspace / Ctrl+Delete  —  Delete selected conversation\n"
                    + "Ctrl+,  —  Open Settings (API key, models, shortcut, retention)"
                }
              }
            }
          }
        }

        // ---------- History View ----------
        Item {
          id: historyContainer
          visible: !root.settingsOpen && !root.helpOpen && root.historyOpen
          focus: root.historyOpen
          width: parent.width
          height: parent.height - Style.space(52)

          Keys.onPressed: function(event) {
            if (event.key === Qt.Key_Escape) {
              if (root.pendingDeleteEntry) root.cancelDeleteHistoryConversation()
              else root.closeHistory()
              event.accepted = true
            } else if ((event.modifiers & Qt.ControlModifier) && event.key === Qt.Key_K) {
              root.closeHistory()
              event.accepted = true
            } else if ((event.modifiers & (Qt.ControlModifier | Qt.MetaModifier)) && event.key === Qt.Key_N) {
              root.newChat()
              event.accepted = true
            } else if (event.key === Qt.Key_Up) {
              root.moveHistorySelection(-1)
              event.accepted = true
            } else if (event.key === Qt.Key_Down) {
              root.moveHistorySelection(1)
              event.accepted = true
            } else if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) {
              if (root.pendingDeleteEntry) root.confirmDeleteHistoryConversation()
              else root.openSelectedHistoryConversation()
              event.accepted = true
            } else if ((event.modifiers & Qt.ControlModifier)
                       && (event.key === Qt.Key_Backspace || event.key === Qt.Key_Delete)) {
              root.requestDeleteSelectedHistoryConversation()
              event.accepted = true
            }
          }

          Column {
            anchors.fill: parent
            spacing: Style.space(8)

            // History search bar
            Item {
              id: historySearchRow
              width: parent.width
              height: Style.spacing.controlHeight

              TextField {
                id: historySearchField
                anchors.left: parent.left
                anchors.right: clearHistorySearchButton.visible ? clearHistorySearchButton.left : parent.right
                anchors.rightMargin: clearHistorySearchButton.visible ? Style.space(6) : 0
                anchors.verticalCenter: parent.verticalCenter
                height: Style.spacing.controlHeight
                placeholderText: "Search conversations…"
                text: root.historyQuery
                foreground: root.foreground
                accent: root.accent
                onTextChanged: root.updateHistoryQuery(text)
                Keys.priority: Keys.BeforeItem
                Keys.onPressed: function(event) {
                  if (event.key === Qt.Key_Escape) {
                    if (root.pendingDeleteEntry) root.cancelDeleteHistoryConversation()
                    else root.closeHistory()
                    event.accepted = true
                  } else if ((event.modifiers & Qt.ControlModifier) && event.key === Qt.Key_K) {
                    root.closeHistory()
                    event.accepted = true
                  } else if ((event.modifiers & (Qt.ControlModifier | Qt.MetaModifier)) && event.key === Qt.Key_N) {
                    root.newChat()
                    event.accepted = true
                  } else if (event.key === Qt.Key_Up) {
                    root.moveHistorySelection(-1)
                    event.accepted = true
                  } else if (event.key === Qt.Key_Down) {
                    root.moveHistorySelection(1)
                    event.accepted = true
                  } else if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) {
                    if (root.pendingDeleteEntry) root.confirmDeleteHistoryConversation()
                    else root.openSelectedHistoryConversation()
                    event.accepted = true
                  } else if ((event.modifiers & Qt.ControlModifier)
                             && (event.key === Qt.Key_Backspace || event.key === Qt.Key_Delete)) {
                    root.requestDeleteSelectedHistoryConversation()
                    event.accepted = true
                  }
                }
              }

              PanelActionButton {
                id: clearHistorySearchButton
                visible: root.historyQuery !== ""
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
                size: Style.space(26)
                iconText: "󰅖"
                tooltipText: "Clear search"
                foreground: root.dim
                hoverColor: root.foreground
                fontFamily: Style.font.family
                fontSize: Style.font.caption
                onClicked: {
                  root.updateHistoryQuery("")
                  historySearchField.forceActiveFocus()
                }
              }
            }

            // Delete confirmation banner
            BorderSurface {
              visible: root.pendingDeleteEntry !== null
              width: parent.width
              implicitHeight: deleteConfirmRow.implicitHeight + Style.space(18)
              color: Qt.rgba(root.urgent.r, root.urgent.g, root.urgent.b, 0.14)
              borderSpec: Border.controlSpec("focus", root.urgent, root.urgent)
              radius: Style.cornerRadius

              Item {
                id: deleteConfirmRow
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
                anchors.leftMargin: Style.space(10)
                anchors.rightMargin: Style.space(10)
                implicitHeight: Math.max(deleteConfirmText.implicitHeight, deleteConfirmButtons.implicitHeight)

                Text {
                  id: deleteConfirmText
                  textFormat: Text.PlainText
                  anchors.left: parent.left
                  anchors.right: deleteConfirmButtons.left
                  anchors.rightMargin: Style.space(8)
                  anchors.verticalCenter: parent.verticalCenter
                  text: root.pendingDeleteEntry
                    ? ("Delete \"" + String(root.pendingDeleteEntry.title || "conversation") + "\"?")
                    : ""
                  color: root.foreground
                  wrapMode: Text.Wrap
                  font.family: Style.font.family
                  font.pixelSize: Style.font.bodySmall
                  font.bold: true
                }

                Row {
                  id: deleteConfirmButtons
                  anchors.right: parent.right
                  anchors.verticalCenter: parent.verticalCenter
                  spacing: Style.space(6)

                  Button {
                    text: "Cancel"
                    bordered: true
                    foreground: root.foreground
                    accent: root.accent
                    fontFamily: Style.font.family
                    fontSize: Style.font.caption
                    horizontalPadding: Style.space(8)
                    verticalPadding: Style.space(3)
                    onClicked: root.cancelDeleteHistoryConversation()
                  }

                  Button {
                    text: "Delete"
                    bordered: true
                    selected: true
                    foreground: root.foreground
                    accent: root.urgent
                    fontFamily: Style.font.family
                    fontSize: Style.font.caption
                    horizontalPadding: Style.space(8)
                    verticalPadding: Style.space(3)
                    onClicked: root.confirmDeleteHistoryConversation()
                  }
                }
              }
            }

            Flickable {
              id: historyScroll
              width: parent.width
              height: parent.height - historySearchRow.height - Style.space(8) - (root.pendingDeleteEntry !== null ? Style.space(52) : 0)
              contentWidth: width
              contentHeight: historyColumn.implicitHeight
              clip: true
              boundsBehavior: Flickable.StopAtBounds
              interactive: contentHeight > height
              ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }

              Column {
                id: historyColumn
                width: historyScroll.width
                spacing: Style.space(6)

                Repeater {
                  model: root.historyEntries
                  delegate: BorderSurface {
                    id: historyRow
                    required property var modelData
                    required property int index
                    readonly property bool isSelected: root.selectedHistoryIndex === index
                    readonly property bool isCurrent: String(modelData.id || "") !== "" && String(modelData.id) === root.activeConversationId
                    readonly property bool isHovered: historyRowMouse.containsMouse

                    width: historyColumn.width
                    implicitHeight: historyRowContent.implicitHeight + Style.space(18)
                    radius: Style.cornerRadius
                    color: isSelected
                      ? Style.selectedFillFor(root.foreground, root.accent)
                      : (isHovered ? Style.hoverFillFor(root.foreground, root.accent) : Style.normalFillFor(root.foreground, root.accent))
                    borderSpec: Border.controlSpec(isSelected ? "focus" : (isHovered ? "hover-cursor" : "normal"), root.foreground, root.accent)

                    MouseArea {
                      id: historyRowMouse
                      anchors.fill: parent
                      hoverEnabled: true
                      cursorShape: Qt.PointingHandCursor
                      onEntered: root.selectedHistoryIndex = historyRow.index
                      onClicked: root.openHistoryConversation(historyRow.modelData.id, historyRow.modelData.firstMatchingMessageId || "")
                    }

                    Column {
                      id: historyRowContent
                      anchors.left: parent.left
                      anchors.right: parent.right
                      anchors.verticalCenter: parent.verticalCenter
                      anchors.leftMargin: Style.space(12)
                      anchors.rightMargin: Style.space(10)
                      spacing: Style.space(4)

                      Item {
                        width: parent.width
                        height: Style.space(20)

                        Row {
                          id: titleAndBadge
                          anchors.left: parent.left
                          anchors.right: rowRightControls.left
                          anchors.rightMargin: Style.space(8)
                          anchors.verticalCenter: parent.verticalCenter
                          spacing: Style.space(6)

                          Text {
                            textFormat: Text.RichText
                            width: Math.min(implicitWidth, titleAndBadge.width - (currentBadge.visible ? currentBadge.width + Style.space(6) : 0))
                            anchors.verticalCenter: parent.verticalCenter
                            text: root.highlightRangesHtml(String(historyRow.modelData.title || "New chat"), historyRow.modelData.titleMatchRanges)
                            color: root.foreground
                            font.family: Style.font.family
                            font.pixelSize: Style.font.bodySmall
                            font.bold: true
                            elide: Text.ElideRight
                          }

                          Rectangle {
                            id: currentBadge
                            visible: historyRow.isCurrent
                            anchors.verticalCenter: parent.verticalCenter
                            width: currentBadgeLabel.implicitWidth + Style.space(10)
                            height: Style.space(16)
                            radius: Style.space(4)
                            color: Qt.rgba(root.accent.r, root.accent.g, root.accent.b, 0.2)
                            border.width: 1
                            border.color: Qt.rgba(root.accent.r, root.accent.g, root.accent.b, 0.5)

                            Text {
                              id: currentBadgeLabel
                              textFormat: Text.PlainText
                              anchors.centerIn: parent
                              text: "Current"
                              color: root.accent
                              font.family: Style.font.family
                              font.pixelSize: Math.max(10, Style.font.caption - 1)
                              font.bold: true
                            }
                          }
                        }

                        Row {
                          id: rowRightControls
                          anchors.right: parent.right
                          anchors.verticalCenter: parent.verticalCenter
                          spacing: Style.space(6)

                          Text {
                            textFormat: Text.PlainText
                            anchors.verticalCenter: parent.verticalCenter
                            text: root.relativeTimestamp(historyRow.modelData.updatedAt)
                            color: root.dim
                            font.family: Style.font.family
                            font.pixelSize: Style.font.caption
                          }

                          PanelActionButton {
                            visible: historyRow.isHovered || historyRow.isSelected
                            size: Style.space(20)
                            iconText: "󰆴"
                            tooltipText: "Delete conversation (Ctrl+Backspace)"
                            foreground: root.dim
                            hoverColor: root.urgent
                            fontFamily: Style.font.family
                            fontSize: Style.font.caption
                            onClicked: root.requestDeleteHistoryConversation(historyRow.modelData)
                          }
                        }
                      }

                      Text {
                        visible: String(historyRow.modelData.preview || "") !== ""
                        textFormat: Text.RichText
                        width: parent.width
                        text: root.highlightRangesHtml(String(historyRow.modelData.preview || ""), historyRow.modelData.previewMatchRanges)
                        color: root.dim
                        font.family: Style.font.family
                        font.pixelSize: Style.font.caption
                        elide: Text.ElideRight
                        maximumLineCount: 1
                      }
                    }
                  }
                }
              }

              Text {
                anchors.centerIn: parent
                width: parent.width - Style.space(36)
                visible: root.historyEntries.length === 0
                text: root.historyQuery.trim() !== ""
                  ? "No matching conversations."
                  : "No saved conversations yet.\n\nConversations with at least one message are saved automatically."
                color: root.dim
                horizontalAlignment: Text.AlignHCenter
                wrapMode: Text.Wrap
                font.family: Style.font.family
                font.pixelSize: Style.font.body
              }
            }
          }
        }

        // ---------- Chat Transcript View ----------
        Item {
          id: transcriptContainer
          visible: !root.settingsOpen && !root.helpOpen && !root.historyOpen
          width: parent.width
          height: Math.max(
            Style.space(120),
            parent.height - Style.space(116)
              - Math.max(0, composer.height - Style.spacing.controlHeight)
              - (stagedStrip.visible ? stagedStrip.height + Style.space(6) : 0)
          )

          Flickable {
            id: conversationView
            anchors.fill: parent
            contentWidth: width
            contentHeight: conversationColumn.implicitHeight
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            flickableDirection: Flickable.VerticalFlick
            interactive: contentHeight > height
            ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }

            readonly property real maxContentY: Math.max(0, contentHeight - height)

            function updateNearBottom() {
              if (!root.opened || height <= Style.space(200)) return
              root.nearBottom = (contentHeight <= height)
                || (contentY >= maxContentY - Style.space(60))
              if (root.nearBottom && root.userScrolled && contentY >= maxContentY - Style.space(12)) {
                root.userScrolled = false
              }
              root.savedScrollY = contentY
              root.savedNearBottom = root.nearBottom
            }

            function scrollBy(deltaY) {
              root.stickToBottomOnLayout = false
              if (contentHeight <= height) {
                contentY = 0
                updateNearBottom()
                return
              }
              root.userScrolled = true
              contentY = Math.max(0, Math.min(maxContentY, contentY + deltaY))
              updateNearBottom()
            }

            function scrollToBottom() {
              root.userScrolled = false
              contentY = maxContentY
              updateNearBottom()
            }

            function restoreScrollAfterOpen() {
              if (root.savedNearBottom || root.stickToBottomOnLayout) {
                contentY = maxContentY
              } else {
                contentY = Math.max(0, Math.min(root.savedScrollY, maxContentY))
              }
              updateNearBottom()
            }

            function scrollToLatestTop() {
              root.stickToBottomOnLayout = false
              if (conversation.count === 0) {
                contentY = 0
                updateNearBottom()
                return
              }
              var lastItem = messageRepeater.itemAt(conversation.count - 1)
              if (!lastItem) {
                contentY = maxContentY
                updateNearBottom()
                return
              }
              contentY = Math.max(0, Math.min(lastItem.y, maxContentY))
              updateNearBottom()
            }

            function scrollToMessageId(messageId) {
              var targetId = String(messageId || "")
              if (targetId === "" || conversation.count === 0) return
              for (var i = 0; i < conversation.count; i++) {
                if (conversation.get(i).messageId === targetId) {
                  var item = messageRepeater.itemAt(i)
                  if (item) {
                    root.stickToBottomOnLayout = false
                    root.userScrolled = true
                    contentY = Math.max(0, Math.min(item.y, maxContentY))
                    updateNearBottom()
                  }
                  return
                }
              }
            }

            onMovingChanged: {
              if (moving) {
                root.userScrolled = true
                root.stickToBottomOnLayout = false
              }
              updateNearBottom()
            }
            onContentYChanged: updateNearBottom()
            onContentHeightChanged: {
              if (!root.opened) return
              if (root.stickToBottomOnLayout && !root.userScrolled) {
                contentY = maxContentY
              } else if (contentY > maxContentY) {
                contentY = maxContentY
              }
              updateNearBottom()
            }
            onHeightChanged: {
              if (!root.opened || height <= Style.space(200)) return
              if (root.savedNearBottom || (root.stickToBottomOnLayout && !root.userScrolled)) {
                contentY = maxContentY
              } else if (contentY > maxContentY) {
                contentY = maxContentY
              }
              updateNearBottom()
            }

            WheelHandler {
              acceptedDevices: PointerDevice.Mouse | PointerDevice.TouchPad
              onWheel: function(event) {
                var dy = 0
                if (event.pixelDelta && event.pixelDelta.y !== 0) {
                  dy = -event.pixelDelta.y
                } else if (event.angleDelta && event.angleDelta.y !== 0) {
                  dy = -(event.angleDelta.y / 120.0) * Style.space(64)
                }
                if (dy !== 0) {
                  conversationView.scrollBy(dy)
                  event.accepted = true
                }
              }
            }

            Column {
              id: conversationColumn
              width: conversationView.width
              spacing: Style.space(14)

              Repeater {
                id: messageRepeater
                model: conversation

                delegate: Item {
                  id: messageDelegate
                  required property string messageId
                  required property string messageRole
                  required property string body
                  required property string attachmentsJson
                  required property bool messageFinal
                  readonly property bool fromUser: messageRole === "user"
                  readonly property var messageAttachments: root.parseAttachmentsJson(attachmentsJson)
                  width: conversationColumn.width
                  height: messageBubble.height

                  Rectangle {
                    id: messageBubble
                    width: parent.width
                    height: messageColumn.implicitHeight + Style.space(24)
                    color: parent.fromUser
                      ? Qt.rgba(root.accent.r, root.accent.g, root.accent.b, 0.08)
                      : "transparent"
                    radius: Style.cornerRadius
                    border.width: 0

                    HoverHandler { id: messageHover }

                    Column {
                      id: messageColumn
                      anchors.top: parent.top
                      anchors.left: parent.left
                      anchors.right: parent.right
                      anchors.margins: Style.space(12)
                      spacing: Style.space(8)

                      Item {
                        width: parent.width
                        height: Math.max(senderLabel.implicitHeight, messageCopyButton.implicitHeight)

                        Text {
                          id: senderLabel
                          textFormat: Text.PlainText
                          anchors.left: parent.left
                          anchors.verticalCenter: parent.verticalCenter
                          text: messageDelegate.fromUser ? "You" : "OmachatGPT"
                          color: root.dim
                          font.family: Style.font.family
                          font.pixelSize: Style.font.caption
                          font.bold: true
                        }

                        PanelActionButton {
                          id: messageCopyButton
                          anchors.right: parent.right
                          anchors.verticalCenter: parent.verticalCenter
                          size: Style.space(20)
                          iconText: "\uDB80\uDD8F"
                          tooltipText: "Copy message"
                          foreground: root.dim
                          hoverColor: root.accent
                          opacity: messageHover.hovered ? 1.0 : 0.72
                          fontFamily: Style.font.family
                          fontSize: Style.font.caption
                          onClicked: root.copyMessage(messageDelegate.body, messageDelegate.attachmentsJson)
                        }
                      }

                      Flow {
                        id: messageAttachmentFlow
                        visible: messageDelegate.messageAttachments.length > 0
                        width: parent.width
                        spacing: Style.space(6)

                        Repeater {
                          model: messageDelegate.messageAttachments

                          delegate: Rectangle {
                            required property var modelData
                            readonly property string thumbUrl: String(modelData && modelData.previewUrl ? modelData.previewUrl : "")
                            width: Style.space(88)
                            height: Style.space(88)
                            radius: Math.max(4, Style.cornerRadius)
                            color: root.codeBackground
                            border.width: 1
                            border.color: Color.popups.border
                            clip: true

                            Image {
                              id: savedThumbImage
                              anchors.fill: parent
                              source: parent.thumbUrl
                              fillMode: Image.PreserveAspectCrop
                              asynchronous: true
                              cache: false
                              visible: status === Image.Ready
                            }

                            Column {
                              anchors.centerIn: parent
                              width: parent.width - Style.space(8)
                              spacing: Style.space(4)
                              visible: savedThumbImage.status === Image.Error || parent.thumbUrl === ""

                              Text {
                                anchors.horizontalCenter: parent.horizontalCenter
                                text: "󰋩"
                                color: root.dim
                                font.family: Style.font.family
                                font.pixelSize: Style.font.body
                              }

                              Text {
                                width: parent.width
                                text: "Image unavailable"
                                color: root.dim
                                font.family: Style.font.family
                                font.pixelSize: Math.max(9, Style.font.caption - 1)
                                horizontalAlignment: Text.AlignHCenter
                                wrapMode: Text.Wrap
                              }
                            }

                            MouseArea {
                              anchors.fill: parent
                              enabled: savedThumbImage.status === Image.Ready
                              cursorShape: enabled ? Qt.PointingHandCursor : Qt.ArrowCursor
                              onClicked: root.openLightbox(parent.thumbUrl)
                            }
                          }
                        }
                      }

                      Repeater {
                        model: parent.parent.parent.fromUser
                          ? (parent.parent.parent.body !== ""
                            ? [{ kind: "plain", content: parent.parent.parent.body, language: "" }]
                            : [])
                          : root.messageParts(parent.parent.parent.body)

                        delegate: Item {
                          required property var modelData
                          readonly property bool isCode: modelData.kind === "code"
                          readonly property bool isList: modelData.kind === "list"
                          width: messageColumn.width
                          height: isCode
                            ? codeBlock.height
                            : proseText.implicitHeight + (isList ? Style.space(8) : 0)

                          Text {
                            id: proseText
                            visible: !parent.isCode
                            y: parent.isList ? Style.space(4) : 0
                            width: parent.width
                            text: parent.modelData.kind === "plain"
                              ? parent.modelData.content
                              : root.richMarkdown(parent.modelData.content, messageDelegate.messageFinal)
                            wrapMode: Text.Wrap
                            textFormat: parent.modelData.kind === "plain"
                              ? Text.PlainText
                              : Text.RichText
                            color: root.foreground
                            linkColor: root.accent
                            font.family: Style.font.family
                            font.pixelSize: Style.font.body

                            HoverHandler {
                              cursorShape: proseText.linkAt(point.position.x, point.position.y) !== ""
                                ? Qt.PointingHandCursor
                                : Qt.IBeamCursor
                            }

                            onLinkActivated: function(link) {
                              Quickshell.execDetached(["omarchy-launch-browser", String(link)])
                              root.dismiss()
                            }
                          }

                          Rectangle {
                            id: codeBlock
                            visible: parent.isCode
                            width: parent.width
                            height: codeColumn.implicitHeight + Style.space(18)
                            color: root.codeBackground
                            radius: Math.max(4, Style.cornerRadius)
                            border.width: 1
                            border.color: root.codeBorder

                            HoverHandler { id: codeHover }

                            Column {
                              id: codeColumn
                              anchors.top: parent.top
                              anchors.left: parent.left
                              anchors.right: parent.right
                              anchors.margins: Style.space(9)
                              spacing: Style.space(6)

                              Item {
                                width: parent.width
                                height: Math.max(codeLanguage.implicitHeight, codeCopyButton.implicitHeight)

                                Text {
                                  id: codeLanguage
                                  anchors.left: parent.left
                                  anchors.verticalCenter: parent.verticalCenter
                                  text: String(codeBlock.parent.modelData.language || "code").toUpperCase()
                                  color: root.codeMuted
                                  font.family: Style.font.family
                                  font.pixelSize: Style.font.caption
                                  font.bold: true
                                }

                                PanelActionButton {
                                  id: codeCopyButton
                                  anchors.right: parent.right
                                  anchors.verticalCenter: parent.verticalCenter
                                  size: Style.space(20)
                                  iconText: "\uDB80\uDD8F"
                                  foreground: root.codeMuted
                                  hoverColor: root.codeForeground
                                  opacity: codeHover.hovered ? 1.0 : 0.72
                                  fontFamily: Style.font.family
                                  fontSize: Style.font.caption
                                  onClicked: root.copyToClipboard(codeBlock.parent.modelData.content, "Code")
                                }
                              }

                              Rectangle {
                                width: parent.width
                                height: 1
                                color: root.codeBorder
                              }

                              TextEdit {
                                width: parent.width
                                height: contentHeight
                                text: String(codeBlock.parent.modelData.content || "")
                                readOnly: true
                                selectByMouse: true
                                wrapMode: TextEdit.WrapAnywhere
                                textFormat: TextEdit.PlainText
                                color: root.codeForeground
                                selectionColor: "#3a4655"
                                selectedTextColor: root.codeForeground
                                font.family: Style.font.family
                                font.pixelSize: Style.font.body
                                horizontalAlignment: String(codeBlock.parent.modelData.language || "").toLowerCase() === "math"
                                  ? Text.AlignHCenter
                                  : Text.AlignLeft
                              }
                            }
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
          }

          Column {
            anchors.centerIn: parent
            width: parent.width - Style.space(36)
            visible: conversation.count === 0 && (root.connected || !backend.running)
            spacing: Style.space(10)

            Text {
              width: parent.width
              text: root.connected && root.openRouterConfigured
                ? "What’s on your mind?\n\nChat with OpenRouter models — your conversation resumes when you reopen it."
                : "Add an OpenRouter API key in Settings to start chatting."
              color: root.dim
              horizontalAlignment: Text.AlignHCenter
              wrapMode: Text.Wrap
              font.family: Style.font.family
              font.pixelSize: Style.font.body
            }

            Button {
              visible: !root.connected || !root.openRouterConfigured
              anchors.horizontalCenter: parent.horizontalCenter
              text: "Configure OpenRouter in Settings…"
              bordered: true
              selected: true
              foreground: root.foreground
              accent: root.accent
              fontFamily: Style.font.family
              fontSize: Style.font.caption
              onClicked: root.openSettings()
            }
          }

          Rectangle {
            id: latestPill
            visible: conversation.count > 0 && !root.nearBottom
            anchors.right: parent.right
            anchors.bottom: parent.bottom
            anchors.margins: Style.space(10)
            z: 10
            width: latestRow.implicitWidth + Style.space(22)
            height: Style.space(28)
            radius: Style.cornerRadius
            color: latestMouse.containsMouse ? Qt.lighter(root.accent, 1.12) : root.accent
            border.width: 1
            border.color: Qt.lighter(root.accent, 1.25)

            Row {
              id: latestRow
              anchors.centerIn: parent
              spacing: Style.space(6)

              Text {
                textFormat: Text.PlainText
                anchors.verticalCenter: parent.verticalCenter
                text: "↓"
                color: Color.popups.background
                font.family: Style.font.family
                font.pixelSize: Style.font.caption
                font.bold: true
              }

              Text {
                textFormat: Text.PlainText
                anchors.verticalCenter: parent.verticalCenter
                text: "Latest"
                color: Color.popups.background
                font.family: Style.font.family
                font.pixelSize: Style.font.caption
                font.bold: true
              }
            }

            MouseArea {
              id: latestMouse
              anchors.fill: parent
              hoverEnabled: true
              cursorShape: Qt.PointingHandCursor
              onClicked: root.scrollToEnd()
            }
          }
        }

        Rectangle {
          visible: !root.settingsOpen && !root.helpOpen && !root.historyOpen
          width: parent.width
          height: 1
          color: Color.popups.border
        }

        // ---------- Status & Action Row ----------
        Item {
          visible: !root.settingsOpen && !root.helpOpen && !root.historyOpen
          width: parent.width
          height: Style.space(22)

          Row {
            anchors.left: parent.left
            anchors.right: statusActionsRow.left
            anchors.rightMargin: Style.space(8)
            anchors.verticalCenter: parent.verticalCenter
            spacing: Style.space(6)

            Rectangle {
              width: Style.space(6)
              height: Style.space(6)
              radius: width / 2
              anchors.verticalCenter: parent.verticalCenter
              color: root.lastTurnFailed || !root.connected
                ? root.urgent
                : (!root.openRouterConfigured ? root.accent : (root.thinking ? root.accent : "#3fb950"))
            }

            Text {
              textFormat: Text.PlainText
              width: parent.width - Style.space(14)
              text: root.notice
              color: root.thinking ? root.accent : (root.connected && !root.lastTurnFailed ? root.dim : root.urgent)
              elide: Text.ElideRight
              font.family: Style.font.family
              font.pixelSize: Style.font.caption
              anchors.verticalCenter: parent.verticalCenter
            }
          }

          Row {
            id: statusActionsRow
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            spacing: Style.space(6)

            Button {
              visible: root.thinking
              text: "Stop"
              bordered: true
              foreground: root.foreground
              accent: root.urgent
              fontFamily: Style.font.family
              fontSize: Style.font.caption
              horizontalPadding: Style.space(8)
              verticalPadding: Style.space(2)
              tooltipText: "Stop response (Esc)"
              onClicked: root.interrupt()
            }

            Button {
              id: errorDetailsButton
              visible: root.lastTurnFailed && !root.thinking && root.errorDetailsText !== ""
              text: "Details"
              bordered: true
              selected: errorDetailsPopup.opened
              foreground: root.foreground
              accent: root.accent
              fontFamily: Style.font.family
              fontSize: Style.font.caption
              horizontalPadding: Style.space(8)
              verticalPadding: Style.space(2)
              tooltipText: "Inspect error diagnostics"
              onClicked: {
                if (errorDetailsPopup.opened) errorDetailsPopup.close()
                else errorDetailsPopup.open()
              }

              Popup {
                id: errorDetailsPopup
                x: Math.min(0, errorDetailsButton.width - width)
                y: -height - Style.space(6)
                width: Math.min(Style.space(440), card.width - Style.space(32))
                padding: Style.space(10)
                modal: false
                focus: true
                closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside

                background: BorderSurface {
                  color: Color.popups.background
                  borderSpec: root.borderSpec
                  radius: Style.cornerRadius
                }

                contentItem: Column {
                  width: errorDetailsPopup.availableWidth
                  spacing: Style.space(8)

                  Item {
                    width: parent.width
                    height: Style.space(24)

                    Text {
                      textFormat: Text.PlainText
                      anchors.left: parent.left
                      anchors.verticalCenter: parent.verticalCenter
                      text: "Error Details"
                      color: root.foreground
                      font.family: Style.font.family
                      font.pixelSize: Style.font.bodySmall
                      font.bold: true
                    }

                    Row {
                      anchors.right: parent.right
                      anchors.verticalCenter: parent.verticalCenter
                      spacing: Style.space(6)

                      Button {
                        text: "Copy"
                        bordered: true
                        foreground: root.foreground
                        accent: root.accent
                        fontFamily: Style.font.family
                        fontSize: Style.font.caption
                        horizontalPadding: Style.space(8)
                        verticalPadding: Style.space(2)
                        tooltipText: "Copy error diagnostics"
                        onClicked: root.copyToClipboard(root.errorDetailsText, "Error details")
                      }

                      PanelActionButton {
                        size: Style.space(22)
                        iconText: "󰅖"
                        tooltipText: "Close details (Esc)"
                        foreground: root.dim
                        hoverColor: root.foreground
                        fontFamily: Style.font.family
                        fontSize: Style.font.caption
                        onClicked: errorDetailsPopup.close()
                      }
                    }
                  }

                  Rectangle {
                    width: parent.width
                    height: 1
                    color: Color.popups.border
                  }

                  Flickable {
                    width: parent.width
                    height: Math.min(Style.space(200), Math.max(Style.space(56), errorDetailsEdit.contentHeight + Style.space(8)))
                    contentWidth: width
                    contentHeight: errorDetailsEdit.contentHeight + Style.space(8)
                    clip: true
                    boundsBehavior: Flickable.StopAtBounds
                    interactive: contentHeight > height
                    ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }

                    TextEdit {
                      id: errorDetailsEdit
                      width: parent.width
                      text: root.errorDetailsText
                      readOnly: true
                      selectByMouse: true
                      wrapMode: TextEdit.Wrap
                      textFormat: TextEdit.PlainText
                      color: root.foreground
                      selectionColor: Style.selectionFillFor(root.foreground, root.accent)
                      selectedTextColor: root.foreground
                      font.family: Style.font.family
                      font.pixelSize: Style.font.caption
                    }
                  }
                }
              }
            }

            Button {
              visible: root.lastTurnFailed && root.connected && root.openRouterConfigured && !root.thinking && root.lastUserMessageId !== ""
              text: "Retry"
              bordered: true
              foreground: root.foreground
              accent: root.accent
              fontFamily: Style.font.family
              fontSize: Style.font.caption
              horizontalPadding: Style.space(8)
              verticalPadding: Style.space(2)
              onClicked: root.retryLastMessage()
            }

            Button {
              visible: !root.connected
              text: "Reconnect"
              bordered: true
              foreground: root.foreground
              accent: root.accent
              fontFamily: Style.font.family
              fontSize: Style.font.caption
              horizontalPadding: Style.space(8)
              verticalPadding: Style.space(2)
              onClicked: root.reconnectBackend()
            }

            Button {
              visible: !root.openRouterConfigured
              text: "Settings"
              bordered: true
              selected: true
              foreground: root.foreground
              accent: root.accent
              fontFamily: Style.font.family
              fontSize: Style.font.caption
              horizontalPadding: Style.space(8)
              verticalPadding: Style.space(2)
              onClicked: root.openSettings()
            }
          }
        }

        // ---------- Composer ----------
        Column {
          id: composerArea
          visible: !root.settingsOpen && !root.helpOpen && !root.historyOpen
          width: parent.width
          spacing: Style.space(6)

          Flickable {
            id: stagedStrip
            visible: root.stagedAttachments && root.stagedAttachments.length > 0
            width: parent.width
            height: visible ? Style.space(62) : 0
            contentWidth: stagedRow.implicitWidth
            contentHeight: height
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            flickableDirection: Flickable.HorizontalFlick
            interactive: contentWidth > width

            Row {
              id: stagedRow
              spacing: Style.space(8)
              height: stagedStrip.height

              Repeater {
                model: root.stagedAttachments

                delegate: Item {
                  required property var modelData
                  width: Style.space(58)
                  height: Style.space(58)

                  Rectangle {
                    anchors.fill: parent
                    anchors.topMargin: Style.space(4)
                    anchors.rightMargin: Style.space(4)
                    radius: Math.max(4, Style.cornerRadius)
                    color: root.codeBackground
                    border.width: 1
                    border.color: Color.popups.border
                    clip: true

                    Image {
                      anchors.fill: parent
                      source: String(modelData.previewUrl || "")
                      fillMode: Image.PreserveAspectCrop
                      asynchronous: true
                    }

                    MouseArea {
                      anchors.fill: parent
                      cursorShape: Qt.PointingHandCursor
                      onClicked: root.openLightbox(String(modelData.previewUrl || ""))
                    }
                  }

                  Rectangle {
                    width: Style.space(18)
                    height: Style.space(18)
                    radius: width / 2
                    anchors.top: parent.top
                    anchors.right: parent.right
                    color: removeThumbMouse.containsMouse ? root.urgent : Color.popups.background
                    border.width: 1
                    border.color: Color.popups.border

                    Text {
                      anchors.centerIn: parent
                      text: "×"
                      color: removeThumbMouse.containsMouse ? Color.popups.background : root.foreground
                      font.family: Style.font.family
                      font.pixelSize: Style.font.caption
                      font.bold: true
                    }

                    MouseArea {
                      id: removeThumbMouse
                      anchors.fill: parent
                      hoverEnabled: true
                      cursorShape: Qt.PointingHandCursor
                      onClicked: root.removeStagedAttachment(modelData.id)
                    }
                  }
                }
              }
            }
          }

          Item {
            id: composerRow
            width: parent.width
            height: composer.height

            property real singleLineHeight: Math.max(
              Style.spacing.controlHeight,
              Math.ceil(prompt.font.pixelSize * 1.45) + prompt.topPadding + prompt.bottomPadding
            )

            PanelActionButton {
              id: attachImageButton
              anchors.left: parent.left
              anchors.bottom: parent.bottom
              size: composerRow.singleLineHeight
              iconText: "󰁦"
              tooltipText: root.stagedAttachments && root.stagedAttachments.length >= 5
                ? "Maximum 5 images attached"
                : "Attach images"
              enabled: root.connected && root.openRouterConfigured && !root.thinking && !root.modelChangePending && (!root.stagedAttachments || root.stagedAttachments.length < 5)
              opacity: enabled ? 1.0 : 0.45
              foreground: root.foreground
              hoverColor: root.accent
              bordered: true
              fontFamily: Style.font.family
              fontSize: Style.font.body
              onClicked: root.openImagePicker()
            }

            ScrollView {
              id: composer
              anchors.left: attachImageButton.right
              anchors.leftMargin: Style.space(6)
              anchors.right: parent.right
              anchors.top: parent.top
              height: Math.min(
                Style.space(120),
                Math.max(
                  Style.spacing.controlHeight,
                  prompt.contentHeight + prompt.topPadding + prompt.bottomPadding
                )
              )
              onHeightChanged: {
                if (prompt.lineCount <= 1 && height > 0) {
                  composerRow.singleLineHeight = height
                }
              }
              clip: true
              ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
              ScrollBar.vertical.policy: height >= Style.space(120)
                ? ScrollBar.AsNeeded
                : ScrollBar.AlwaysOff

              readonly property var composerBorderSpec: Border.controlSpec(
                prompt.activeFocus ? "focus" : (hovered ? "hover-cursor" : "normal"),
                root.foreground,
                root.accent
              )

              background: BorderSurface {
                color: Style.controlFill(prompt.activeFocus, composer.hovered, root.foreground, root.accent)
                borderSpec: composer.composerBorderSpec
                radius: Style.cornerRadius
              }

              TextArea {
                id: prompt
                width: composer.availableWidth
                enabled: root.connected && root.openRouterConfigured && !root.thinking && !root.modelChangePending
                placeholderText: !root.openRouterConfigured
                  ? "Add an OpenRouter API key in Settings to chat"
                  : (root.thinking ? "Press Esc to stop" : "Message OmachatGPT")
                wrapMode: TextEdit.Wrap
                font.family: Style.font.family
                font.pixelSize: Style.font.body
                color: root.foreground
                selectionColor: Style.selectionFillFor(root.foreground, root.accent)
                selectedTextColor: root.foreground
                placeholderTextColor: Qt.darker(root.foreground, 1.6)
                leftPadding: Style.spacing.controlPaddingX + Border.left(composer.composerBorderSpec)
                rightPadding: Style.spacing.controlPaddingX + Border.right(composer.composerBorderSpec)
                topPadding: Style.spacing.inputPaddingY + Border.top(composer.composerBorderSpec)
                bottomPadding: Style.spacing.inputPaddingY + Border.bottom(composer.composerBorderSpec)
                background: null

                Keys.priority: Keys.BeforeItem
                Keys.onPressed: function(event) {
                  if (event.key === Qt.Key_Escape) {
                    if (root.lightboxOpen) root.closeLightbox()
                    else if (errorDetailsPopup.opened) errorDetailsPopup.close()
                    else if (modelPopup.opened) modelPopup.close()
                    else if (root.settingsOpen) root.closeSettings()
                    else if (root.helpOpen) root.closeHelp()
                    else if (root.historyOpen) root.closeHistory()
                    else if (root.thinking) root.interrupt()
                    else root.dismiss()
                    event.accepted = true
                  } else if ((event.modifiers & Qt.ControlModifier) && !(event.modifiers & Qt.ShiftModifier) && event.key === Qt.Key_V) {
                    root.pasteFromClipboard()
                    event.accepted = true
                  } else if ((event.modifiers & Qt.ControlModifier) && event.key === Qt.Key_W) {
                    root.dismiss()
                    event.accepted = true
                  } else if ((event.modifiers & Qt.ControlModifier) && event.key === Qt.Key_K) {
                    root.toggleHistory()
                    event.accepted = true
                  } else if ((event.modifiers & (Qt.ControlModifier | Qt.MetaModifier)) && event.key === Qt.Key_N) {
                    root.newChat()
                    event.accepted = true
                  } else if ((event.modifiers & Qt.ControlModifier) && event.key === Qt.Key_Comma) {
                    root.toggleSettings()
                    event.accepted = true
                  } else if ((event.key === Qt.Key_Return || event.key === Qt.Key_Enter)
                             && !(event.modifiers & Qt.ShiftModifier)) {
                    root.sendMessage()
                    event.accepted = true
                  } else if (event.key === Qt.Key_PageUp) {
                    conversationView.scrollBy(-conversationView.height * 0.75)
                    event.accepted = true
                  } else if (event.key === Qt.Key_PageDown) {
                    conversationView.scrollBy(conversationView.height * 0.75)
                    event.accepted = true
                  }
                }
              }
            }
          }
        }
      }

      // ---------- Drag-and-Drop Overlay ----------
      Rectangle {
        id: dropTargetOverlay
        anchors.fill: parent
        z: 80
        visible: root.dropTargetActive
        radius: card.radius
        color: Qt.rgba(Color.popups.background.r, Color.popups.background.g, Color.popups.background.b, 0.90)

        Canvas {
          id: dropDashedBorder
          anchors.fill: parent
          anchors.margins: Style.space(12)
          onWidthChanged: requestPaint()
          onHeightChanged: requestPaint()
          onVisibleChanged: if (visible) requestPaint()
          onPaint: {
            var ctx = getContext("2d")
            ctx.reset()
            ctx.strokeStyle = root.accent.toString()
            ctx.lineWidth = 2
            ctx.setLineDash([8, 6])
            var r = Math.max(6, Style.cornerRadius)
            var x = 2
            var y = 2
            var w = width - 4
            var h = height - 4
            ctx.beginPath()
            ctx.moveTo(x + r, y)
            ctx.lineTo(x + w - r, y)
            ctx.quadraticCurveTo(x + w, y, x + w, y + r)
            ctx.lineTo(x + w, y + h - r)
            ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
            ctx.lineTo(x + r, y + h)
            ctx.quadraticCurveTo(x, y + h, x, y + h - r)
            ctx.lineTo(x, y + r)
            ctx.quadraticCurveTo(x, y, x + r, y)
            ctx.closePath()
            ctx.stroke()
          }
        }

        Column {
          anchors.centerIn: parent
          spacing: Style.space(8)

          Text {
            anchors.horizontalCenter: parent.horizontalCenter
            text: "󰋩"
            color: root.accent
            font.family: Style.font.family
            font.pixelSize: Style.space(28)
          }

          Text {
            anchors.horizontalCenter: parent.horizontalCenter
            text: "Drop images to attach"
            color: root.foreground
            font.family: Style.font.family
            font.pixelSize: Style.font.body
            font.bold: true
          }
        }
      }

      // ---------- Full-Panel Image Lightbox ----------
      Rectangle {
        id: imageLightboxOverlay
        anchors.fill: parent
        z: 100
        visible: root.lightboxOpen
        radius: card.radius
        color: Qt.rgba(0, 0, 0, 0.84)

        MouseArea {
          anchors.fill: parent
          onClicked: root.closeLightbox()
        }

        Image {
          id: lightboxImage
          anchors.centerIn: parent
          width: Math.min(parent.width - Style.space(48), implicitWidth > 0 ? implicitWidth : parent.width - Style.space(48))
          height: Math.min(parent.height - Style.space(72), implicitHeight > 0 ? implicitHeight : parent.height - Style.space(72))
          source: root.lightboxImageUrl
          fillMode: Image.PreserveAspectFit
          asynchronous: true
          cache: false

          MouseArea {
            anchors.fill: parent
            onClicked: function(mouse) { mouse.accepted = true }
          }
        }

        PanelActionButton {
          id: lightboxCloseButton
          anchors.top: parent.top
          anchors.topMargin: Style.space(12)
          anchors.right: parent.right
          anchors.rightMargin: Style.space(12)
          size: Style.space(28)
          iconText: "×"
          tooltipText: "Close preview (Esc)"
          foreground: "#ffffff"
          hoverColor: root.accent
          bordered: true
          fontFamily: Style.font.family
          fontSize: Style.font.body
          onClicked: root.closeLightbox()
        }

        Text {
          anchors.bottom: parent.bottom
          anchors.bottomMargin: Style.space(12)
          anchors.horizontalCenter: parent.horizontalCenter
          text: "Click outside or press Esc to close"
          color: Qt.rgba(1, 1, 1, 0.72)
          font.family: Style.font.family
          font.pixelSize: Style.font.caption
        }
      }
    }
  }

  component ModelMenuItem: Rectangle {
    id: menuItem
    property string label: ""
    property bool selected: false
    property bool accentText: false
    signal triggered()

    height: Style.space(28)
    radius: Style.cornerRadius
    color: menuItemMouse.containsMouse
      ? Style.hoverFillFor(root.foreground, root.accent)
      : (selected ? Style.selectedFillFor(root.foreground, root.accent) : "transparent")

    Row {
      anchors.left: parent.left
      anchors.leftMargin: Style.space(8)
      anchors.right: parent.right
      anchors.rightMargin: Style.space(8)
      anchors.verticalCenter: parent.verticalCenter
      spacing: Style.space(8)

      Text {
        textFormat: Text.PlainText
        width: Style.space(14)
        text: menuItem.selected ? "✓" : ""
        color: root.accent
        font.family: Style.font.family
        font.pixelSize: Style.font.caption
        font.bold: true
        anchors.verticalCenter: parent.verticalCenter
      }

      Text {
        textFormat: Text.PlainText
        width: parent.width - Style.space(22)
        text: menuItem.label
        color: menuItem.accentText ? root.accent : root.foreground
        font.family: Style.font.family
        font.pixelSize: Style.font.bodySmall
        font.bold: menuItem.selected
        elide: Text.ElideRight
        anchors.verticalCenter: parent.verticalCenter
      }
    }

    MouseArea {
      id: menuItemMouse
      anchors.fill: parent
      hoverEnabled: true
      cursorShape: Qt.PointingHandCursor
      onClicked: menuItem.triggered()
    }
  }
}
