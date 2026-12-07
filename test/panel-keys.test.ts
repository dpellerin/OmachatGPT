import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import test from "node:test";

const panel = readFileSync(new URL("../Panel.qml", import.meta.url), "utf8");
const barWidget = readFileSync(new URL("../BarWidget.qml", import.meta.url), "utf8");

const composer = panel.slice(panel.indexOf("id: prompt"));
const composerHandler = composer.match(/Keys\.priority: Keys\.BeforeItem\s+Keys\.onPressed: function\(event\) \{([\s\S]*?)\n                \}/)?.[1];
assert.ok(composerHandler, "composer key handler exists");

const Qt = {
  Key_N: 78, Key_W: 87, Key_K: 75, Key_V: 86, Key_Escape: 27, Key_Comma: 44, Key_Return: 13,
  Key_Enter: 16777221, Key_PageUp: 16777238, Key_PageDown: 16777239,
  Key_Up: 16777235, Key_Down: 16777237, Key_Backspace: 16777219, Key_Delete: 16777223,
  ControlModifier: 0x04000000, MetaModifier: 0x10000000,
  ShiftModifier: 0x02000000, AltModifier: 0x08000000,
};

for (const [label, modifiers, expected] of [
  ["Super+N", Qt.MetaModifier, true],
  ["Ctrl+N", Qt.ControlModifier, true],
  ["N", 0, false],
  ["Alt+N", Qt.AltModifier, false],
] as const) {
  test(`focused composer ${label} ${expected ? "starts" : "does not start"} a new chat`, () => {
    let calls = 0;
    const event = {key: Qt.Key_N, modifiers, accepted: false};
    runInNewContext(composerHandler!, {Qt, event, root: {newChat() { calls++; }}});
    assert.equal(calls, expected ? 1 : 0);
    assert.equal(event.accepted, expected);
  });
}

test("Ctrl+W hides the panel without stopping an active turn", () => {
  const actions: string[] = [];
  const event = {key: Qt.Key_W, modifiers: Qt.ControlModifier, accepted: false};
  runInNewContext(composerHandler!, {
    Qt,
    event,
    modelPopup: {opened: false, close() { actions.push("closeModelPopup"); }},
    errorDetailsPopup: {opened: false, close() { actions.push("closeErrorDetailsPopup"); }},
    root: {
      settingsOpen: false,
      historyOpen: false,
      thinking: true,
      closeSettings() { actions.push("closeSettings"); },
      closeHistory() { actions.push("closeHistory"); },
      interrupt() { actions.push("interrupt"); },
      dismiss() { actions.push("dismiss"); },
    },
  });
  assert.deepEqual(actions, ["dismiss"]);
  assert.equal(event.accepted, true);
});

test("Esc unwinds UI state in priority order: popup/menu -> Settings/History -> Stop Active turn -> hide Panel", () => {
  const runEsc = (state: {
    errorDetailsOpen?: boolean;
    modelPopupOpen?: boolean;
    settingsOpen?: boolean;
    historyOpen?: boolean;
    thinking?: boolean;
  }) => {
    const actions: string[] = [];
    const event = {key: Qt.Key_Escape, modifiers: 0, accepted: false};
    runInNewContext(composerHandler!, {
      Qt,
      event,
      errorDetailsPopup: {opened: Boolean(state.errorDetailsOpen), close() { actions.push("closeErrorDetailsPopup"); }},
      modelPopup: {opened: Boolean(state.modelPopupOpen), close() { actions.push("closeModelPopup"); }},
      root: {
        settingsOpen: Boolean(state.settingsOpen),
        historyOpen: Boolean(state.historyOpen),
        thinking: Boolean(state.thinking),
        closeSettings() { actions.push("closeSettings"); },
        closeHistory() { actions.push("closeHistory"); },
        interrupt() { actions.push("interrupt"); },
        dismiss() { actions.push("dismiss"); },
      },
    });
    assert.equal(event.accepted, true);
    return actions;
  };

  assert.deepEqual(
    runEsc({errorDetailsOpen: true, modelPopupOpen: true, settingsOpen: true, historyOpen: true, thinking: true}),
    ["closeErrorDetailsPopup"],
  );
  assert.deepEqual(
    runEsc({modelPopupOpen: true, settingsOpen: true, historyOpen: true, thinking: true}),
    ["closeModelPopup"],
  );
  assert.deepEqual(
    runEsc({settingsOpen: true, historyOpen: true, thinking: true}),
    ["closeSettings"],
  );
  assert.deepEqual(
    runEsc({historyOpen: true, thinking: true}),
    ["closeHistory"],
  );
  assert.deepEqual(
    runEsc({thinking: true}),
    ["interrupt"],
  );
  assert.deepEqual(
    runEsc({}),
    ["dismiss"],
  );
});

test("Panel close() keeps an active turn streaming in background and pauses warm shutdown timer", () => {
  const closeBody = panel.match(/function close\(\) \{([\s\S]*?)\n  \}/)?.[1];
  assert.ok(closeBody, "close() function exists");

  const runClose = (thinking: boolean) => {
    const actions: string[] = [];
    const root: Record<string, unknown> = {
      opened: true,
      thinking,
      historyOpen: false,
      pendingDeleteEntry: null,
      recordingShortcut: true,
      savedScrollY: 0,
      savedNearBottom: true,
      nearBottom: true,
      interrupt() { actions.push("interrupt"); },
    };
    runInNewContext(closeBody!, {
      root,
      conversationView: null,
      Style: {space: (n: number) => n},
      modelPopup: {close() { actions.push("closeModelPopup"); }},
      errorDetailsPopup: {close() { actions.push("closeErrorDetailsPopup"); }},
      backend: {running: true},
      warmShutdownTimer: {
        restart() { actions.push("restartWarmTimer"); },
        stop() { actions.push("stopWarmTimer"); },
      },
    });
    return {actions, opened: root.opened};
  };

  const whileThinking = runClose(true);
  assert.equal(whileThinking.opened, false);
  assert.equal(whileThinking.actions.includes("interrupt"), false);
  assert.equal(whileThinking.actions.includes("restartWarmTimer"), false);
  assert.equal(whileThinking.actions.includes("stopWarmTimer"), true);

  const whileIdle = runClose(false);
  assert.equal(whileIdle.opened, false);
  assert.equal(whileIdle.actions.includes("restartWarmTimer"), true);
});

test("handleBackendLine resumes warm shutdown timer when a background turn settles", () => {
  const handleBody = panel.match(/function handleBackendLine\(line\) \{([\s\S]*?)\n  \}/)?.[1];
  assert.ok(handleBody, "handleBackendLine() function exists");

  const runEvent = (opened: boolean, event: Record<string, unknown>) => {
    const actions: string[] = [];
    const root: Record<string, unknown> = {
      opened,
      connected: true,
      thinking: true,
      activeExecutionId: "exec-1",
      modelChangePending: false,
      lastTurnFailed: false,
      streamingId: "or-msg-1",
      selectedModel: "deepseek/deepseek-v4.1-flash",
      errorDetails: null,
      errorDetailsText: "",
      notice: "Thinking…",
      settingsOpen: false,
      applyOpenRouterPayload() {},
      updateModelSelection() {},
    };
    runInNewContext(`(function() {${handleBody!}})()`, {
      line: JSON.stringify(event),
      root,
      backend: {running: true},
      warmShutdownTimer: {restart() { actions.push("restartWarmTimer"); }},
      Qt: {callLater(fn: () => void) { fn(); }},
      prompt: {forceActiveFocus() { actions.push("focusPrompt"); }},
    });
    return {actions, root};
  };

  const hiddenDone = runEvent(false, {type: "done", executionId: "exec-1"});
  assert.equal(hiddenDone.root.thinking, false);
  assert.deepEqual(hiddenDone.actions, ["restartWarmTimer"]);

  const openDone = runEvent(true, {type: "done", executionId: "exec-1"});
  assert.equal(openDone.root.thinking, false);
  assert.deepEqual(openDone.actions, ["focusPrompt"]);

  const hiddenError = runEvent(false, {
    type: "error",
    executionId: "exec-1",
    message: "OpenRouter rate limit reached.",
    busy: false,
    errorDetails: {status: 429, provider: "DeepInfra", summary: "OpenRouter rate limit reached.\nHTTP status: 429"},
  });
  assert.equal(hiddenError.root.thinking, false);
  assert.equal(hiddenError.root.lastTurnFailed, true);
  assert.equal(hiddenError.root.errorDetailsText, "OpenRouter rate limit reached.\nHTTP status: 429");
  assert.deepEqual(hiddenError.actions, ["restartWarmTimer"]);
});

test("focused composer Ctrl+K toggles History", () => {
  let calls = 0;
  const event = {key: Qt.Key_K, modifiers: Qt.ControlModifier, accepted: false};
  runInNewContext(composerHandler!, {Qt, event, root: {toggleHistory() { calls++; }}});
  assert.equal(calls, 1);
  assert.equal(event.accepted, true);
});

test("History view key handler supports navigation, reopen, delete confirmation, new chat, and Esc", () => {
  const historyIdx = panel.indexOf("id: historyContainer");
  assert.ok(historyIdx !== -1, "historyContainer exists in Panel.qml");
  const historySection = panel.slice(historyIdx);
  const historyHandler = historySection.match(/Keys\.onPressed: function\(event\) \{([\s\S]*?)\n          \}/)?.[1];
  assert.ok(historyHandler, "history key handler exists");

  const calls: string[] = [];
  const makeRoot = (pendingDelete: unknown = null) => ({
    pendingDeleteEntry: pendingDelete,
    moveHistorySelection(delta: number) { calls.push(`move:${delta}`); },
    openSelectedHistoryConversation() { calls.push("open"); },
    requestDeleteSelectedHistoryConversation() { calls.push("requestDelete"); },
    confirmDeleteHistoryConversation() { calls.push("confirmDelete"); },
    cancelDeleteHistoryConversation() { calls.push("cancelDelete"); },
    newChat() { calls.push("newChat"); },
    closeHistory() { calls.push("closeHistory"); },
  });

  // Up / Down
  for (const [key, expected] of [[Qt.Key_Up, "move:-1"], [Qt.Key_Down, "move:1"]] as const) {
    calls.length = 0;
    const event = {key, modifiers: 0, accepted: false};
    runInNewContext(historyHandler!, {Qt, event, root: makeRoot()});
    assert.deepEqual(calls, [expected]);
    assert.equal(event.accepted, true);
  }

  // Enter reopens selected conversation
  calls.length = 0;
  let event = {key: Qt.Key_Return, modifiers: 0, accepted: false};
  runInNewContext(historyHandler!, {Qt, event, root: makeRoot()});
  assert.deepEqual(calls, ["open"]);
  assert.equal(event.accepted, true);

  // Enter confirms when pendingDeleteEntry is set
  calls.length = 0;
  event = {key: Qt.Key_Return, modifiers: 0, accepted: false};
  runInNewContext(historyHandler!, {Qt, event, root: makeRoot({id: "c1", title: "Test"})});
  assert.deepEqual(calls, ["confirmDelete"]);
  assert.equal(event.accepted, true);

  // Ctrl+Backspace and Ctrl+Delete request delete; plain Backspace/Delete do not
  for (const key of [Qt.Key_Backspace, Qt.Key_Delete]) {
    calls.length = 0;
    event = {key, modifiers: Qt.ControlModifier, accepted: false};
    runInNewContext(historyHandler!, {Qt, event, root: makeRoot()});
    assert.deepEqual(calls, ["requestDelete"]);
    assert.equal(event.accepted, true);

    calls.length = 0;
    event = {key, modifiers: 0, accepted: false};
    runInNewContext(historyHandler!, {Qt, event, root: makeRoot()});
    assert.deepEqual(calls, []);
    assert.equal(event.accepted, false);
  }

  // Super+N / Ctrl+N starts New Chat
  for (const modifiers of [Qt.MetaModifier, Qt.ControlModifier]) {
    calls.length = 0;
    event = {key: Qt.Key_N, modifiers, accepted: false};
    runInNewContext(historyHandler!, {Qt, event, root: makeRoot()});
    assert.deepEqual(calls, ["newChat"]);
    assert.equal(event.accepted, true);
  }

  // Ctrl+K closes History
  calls.length = 0;
  event = {key: Qt.Key_K, modifiers: Qt.ControlModifier, accepted: false};
  runInNewContext(historyHandler!, {Qt, event, root: makeRoot()});
  assert.deepEqual(calls, ["closeHistory"]);
  assert.equal(event.accepted, true);

  // Esc cancels pending delete first, else closes History
  calls.length = 0;
  event = {key: Qt.Key_Escape, modifiers: 0, accepted: false};
  runInNewContext(historyHandler!, {Qt, event, root: makeRoot({id: "c1", title: "Test"})});
  assert.deepEqual(calls, ["cancelDelete"]);
  assert.equal(event.accepted, true);

  calls.length = 0;
  event = {key: Qt.Key_Escape, modifiers: 0, accepted: false};
  runInNewContext(historyHandler!, {Qt, event, root: makeRoot(null)});
  assert.deepEqual(calls, ["closeHistory"]);
  assert.equal(event.accepted, true);
});

test("BarWidget pull-down menu includes History with h accelerator", () => {
  assert.match(barWidget, /action:\s*"history"/);
  const textKeyHandler = barWidget.match(/onTextKey: function\(t\) \{([\s\S]*?)\n      \}/)?.[1];
  assert.ok(textKeyHandler, "BarWidget onTextKey handler exists");

  for (const key of ["h", "H"]) {
    const triggered: string[] = [];
    runInNewContext(textKeyHandler!, {
      t: key,
      root: {triggerAction(action: string) { triggered.push(action); }},
    });
    assert.deepEqual(triggered, ["history"]);
  }
});

test("History search input lets plain Backspace/Delete edit query while Ctrl+Backspace/Delete triggers delete", () => {
  const searchIdx = panel.indexOf("id: historySearchField");
  assert.ok(searchIdx !== -1, "historySearchField exists in Panel.qml");
  const searchSection = panel.slice(searchIdx);
  const searchHandler = searchSection.match(/Keys\.onPressed: function\(event\) \{([\s\S]*?)\n                \}/)?.[1];
  assert.ok(searchHandler, "historySearchField key handler exists");

  const calls: string[] = [];
  const root = {
    pendingDeleteEntry: null,
    moveHistorySelection(delta: number) { calls.push(`move:${delta}`); },
    openSelectedHistoryConversation() { calls.push("open"); },
    requestDeleteSelectedHistoryConversation() { calls.push("requestDelete"); },
    confirmDeleteHistoryConversation() { calls.push("confirmDelete"); },
    cancelDeleteHistoryConversation() { calls.push("cancelDelete"); },
    newChat() { calls.push("newChat"); },
    closeHistory() { calls.push("closeHistory"); },
  };

  for (const key of [Qt.Key_Backspace, Qt.Key_Delete]) {
    calls.length = 0;
    const plain = {key, modifiers: 0, accepted: false};
    runInNewContext(searchHandler!, {Qt, event: plain, root});
    assert.deepEqual(calls, []);
    assert.equal(plain.accepted, false);

    calls.length = 0;
    const ctrl = {key, modifiers: Qt.ControlModifier, accepted: false};
    runInNewContext(searchHandler!, {Qt, event: ctrl, root});
    assert.deepEqual(calls, ["requestDelete"]);
    assert.equal(ctrl.accepted, true);
  }
});

test("handleBackendLine handles retentionPreview confirmation, retentionUpdated, and historyCleared", () => {
  const handleBody = panel.match(/function handleBackendLine\(line\) \{([\s\S]*?)\n  \}/)?.[1];
  assert.ok(handleBody, "handleBackendLine() function exists");

  const runEvent = (event: Record<string, unknown>) => {
    const sent: Array<Record<string, unknown>> = [];
    const clearedDrafts: string[] = [];
    const root: Record<string, unknown> = {
      opened: true,
      connected: true,
      thinking: false,
      historyRetention: "30d",
      pendingRetention: "",
      pendingRetentionPruneCount: 0,
      pendingClearAllHistory: false,
      historySettingsStatus: "",
      historyEntries: [{id: "c1"}],
      historyQuery: "ramen",
      selectedHistoryIndex: 0,
      draftsByConversation: {c1: "draft"},
      blankDraft: "blank",
      sendCommand(cmd: Record<string, unknown>) { sent.push({...cmd}); },
      clearDraftForConversation(id: string) { clearedDrafts.push(id); },
      retentionDisplayName(r: string) { return r === "7d" ? "7 days" : r; },
    };
    runInNewContext(`(function() {${handleBody!}})()`, {
      line: JSON.stringify(event),
      root,
      backend: {running: true},
      Qt: {callLater(fn: () => void) { fn(); }},
    });
    return {sent, clearedDrafts, root};
  };

  // Shortening with pruneCount > 0 opens confirmation instead of sending setRetention immediately
  const confirmFlow = runEvent({type: "retentionPreview", retention: "7d", pruneCount: 3, isShorter: true, totalCount: 5});
  assert.equal(confirmFlow.root.pendingRetention, "7d");
  assert.equal(confirmFlow.root.pendingRetentionPruneCount, 3);
  assert.deepEqual(confirmFlow.sent, []);

  // Lengthening (or pruneCount === 0) applies setRetention immediately
  const immediateFlow = runEvent({type: "retentionPreview", retention: "90d", pruneCount: 0, isShorter: false, totalCount: 5});
  assert.equal(immediateFlow.root.pendingRetention, "");
  assert.deepEqual(immediateFlow.sent, [{type: "setRetention", retention: "90d"}]);

  // retentionUpdated updates policy and clears removed drafts
  const updated = runEvent({
    type: "retentionUpdated",
    retention: "7d",
    removedCount: 1,
    removedConversationIds: ["c1"],
    clearedActiveConversation: false,
    history: [],
  });
  assert.equal(updated.root.historyRetention, "7d");
  assert.deepEqual(updated.clearedDrafts, ["c1"]);
  assert.match(String(updated.root.historySettingsStatus), /7 days/);

  // historyCleared resets drafts, query, and history entries
  const cleared = runEvent({type: "historyCleared", removedCount: 2, removedConversationIds: ["c1", "c2"], history: []});
  assert.equal(cleared.root.pendingClearAllHistory, false);
  assert.equal(cleared.root.historyQuery, "");
  assert.deepEqual({...cleared.root.draftsByConversation as Record<string, unknown>}, {});
  assert.equal(cleared.root.blankDraft, "");
  assert.deepEqual([...(cleared.root.historyEntries as unknown[])], []);
});

test("Panel.qml supports highlightRangesHtml and jump-to-match scrollToMessageId", () => {
  const hlBody = panel.match(/function highlightRangesHtml\(text, ranges\) \{([\s\S]*?)\n  \}/)?.[1];
  assert.ok(hlBody, "highlightRangesHtml exists");
  const escapeHtml = (value: string) =>
    String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const html = runInNewContext(`(function() {${hlBody!}})()`, {
    text: "Best <ramen> in Kyoto",
    ranges: [{start: 6, end: 11}, {start: 16, end: 21}],
    root: {accent: "#7aa2f7", escapeHtml},
  });
  assert.match(String(html), /&lt;<span[^>]*><b>ramen<\/b><\/span>&gt;/);
  assert.match(String(html), /<span[^>]*><b>Kyoto<\/b><\/span>/);

  assert.match(panel, /function scrollToMessageId\(messageId\)/);
  assert.match(panel, /pendingJumpMessageId/);
});

test("Panel FileDialog yields WlrKeyboardFocus.Exclusive while open and restores on accept/reject", () => {
  assert.match(panel, /import QtQuick\.Dialogs/);
  assert.match(
    panel,
    /WlrLayershell\.keyboardFocus:\s*\(root\.opened && !root\.fileDialogOpen\)\s*\?\s*WlrKeyboardFocus\.Exclusive\s*:\s*WlrKeyboardFocus\.None/,
  );
  assert.match(panel, /FileDialog\s*\{[\s\S]*?id:\s*imageFileDialog[\s\S]*?fileMode:\s*FileDialog\.OpenFiles/);
});

test("Panel Draft helpers preserve both text and stagedAttachments per conversation", () => {
  const saveBody = panel.match(/function saveDraftForCurrentConversation\(\) \{([\s\S]*?)\n  \}/)?.[1];
  const restoreBody = panel.match(/function restoreDraftForConversation\(conversationId\) \{([\s\S]*?)\n  \}/)?.[1];
  assert.ok(saveBody, "saveDraftForCurrentConversation exists");
  assert.ok(restoreBody, "restoreDraftForConversation exists");

  const imgA = {id: "att-a", previewUrl: "data:image/png;base64,AAA"};
  const root: Record<string, unknown> = {
    activeConversationId: "conv-1",
    draftsByConversation: {},
    blankDraft: "",
    blankDraftAttachments: [],
    stagedAttachments: [imgA],
  };
  const prompt = {text: "unsent note"};

  runInNewContext(`(function() { ${saveBody!} })()`, {root, prompt});
  // Switch to conv-2 (empty)
  root.activeConversationId = "conv-2";
  runInNewContext(`(function() { ${restoreBody!} })()`, {root, prompt, conversationId: "conv-2"});
  assert.equal(prompt.text, "");
  assert.deepEqual(Array.from(root.stagedAttachments as unknown[]), []);

  // Switch back to conv-1 -> both text and staged attachment restored
  root.activeConversationId = "conv-1";
  runInNewContext(`(function() { ${restoreBody!} })()`, {root, prompt, conversationId: "conv-1"});
  assert.equal(prompt.text, "unsent note");
  assert.deepEqual(Array.from(root.stagedAttachments as unknown[]), [imgA]);
});

test("Panel sendMessage supports image-only messages and passes attachmentIds to bridge", () => {
  const sendBody = panel.match(/function sendMessage\(\) \{([\s\S]*?)\n  \}/)?.[1];
  assert.ok(sendBody, "sendMessage exists");

  const sentCommands: Array<Record<string, unknown>> = [];
  const appended: Array<Record<string, unknown>> = [];
  const root: Record<string, unknown> = {
    connected: true,
    openRouterConfigured: true,
    thinking: false,
    modelChangePending: false,
    activeConversationId: "",
    stagedAttachments: [
      {id: "att-1", mediaType: "image/png", previewUrl: "data:image/png;base64,AAA"},
    ],
    lastRequest: "",
    lastUserMessageId: "",
    activeExecutionId: "",
    lastTurnFailed: false,
    errorDetails: null,
    errorDetailsText: "",
    userScrolled: false,
    nearBottom: true,
    streamingId: "",
    notice: "",
    opened: true,
    clearDraftForConversation() {},
    sendCommand(cmd: Record<string, unknown>) { sentCommands.push(cmd); },
    scrollToEnd() {},
  };

  runInNewContext(`(function() { ${sendBody!} })()`, {
    root,
    prompt: {text: "   "},
    conversation: {append(item: Record<string, unknown>) { appended.push(item); }},
    errorDetailsPopup: {close() {}},
    card: {forceActiveFocus() {}},
    Qt: {callLater() {}},
  });

  assert.equal(sentCommands.length, 1);
  assert.equal(sentCommands[0]?.type, "send");
  assert.equal(sentCommands[0]?.text, "");
  assert.deepEqual(Array.from(sentCommands[0]?.attachmentIds as string[]), ["att-1"]);
  assert.deepEqual(Array.from(root.stagedAttachments as unknown[]), []);
  assert.equal(appended.length, 1);
});

test("focused composer Ctrl+V triggers clipboard image paste and handleBackendLine falls back to prompt.paste() when no image", () => {
  let pasteCalls = 0;
  const event = {key: Qt.Key_V, modifiers: Qt.ControlModifier, accepted: false};
  runInNewContext(composerHandler!, {
    Qt,
    event,
    root: {
      pasteFromClipboard() { pasteCalls++; },
    },
  });
  assert.equal(pasteCalls, 1);
  assert.equal(event.accepted, true);

  // Verify handleBackendLine clipboardPasteResult:
  // 1) hasImage: false -> calls prompt.paste() and surfaces any notice
  // 2) hasImage: true -> stages attachments without calling prompt.paste()
  const handleBody = panel.match(/function handleBackendLine\(line\) \{([\s\S]*?)\n  \}/)?.[1];
  assert.ok(handleBody, "handleBackendLine() exists");

  const runPasteEvent = (payload: Record<string, unknown>) => {
    let textPasteCount = 0;
    const root: Record<string, unknown> = {
      stagedAttachments: [],
      notice: "Ready",
    };
    runInNewContext(`(function() {${handleBody!}})()`, {
      line: JSON.stringify(payload),
      root,
      prompt: {paste() { textPasteCount++; }},
    });
    return {textPasteCount, root};
  };

  const textFallback = runPasteEvent({
    type: "clipboardPasteResult",
    hasImage: false,
    attachments: [],
    notice: "wl-clipboard is not installed.",
  });
  assert.equal(textFallback.textPasteCount, 1);
  assert.equal(textFallback.root.notice, "wl-clipboard is not installed.");

  const imagePaste = runPasteEvent({
    type: "clipboardPasteResult",
    hasImage: true,
    attachments: [{id: "att-clip-1", previewUrl: "data:image/png;base64,AAA"}],
  });
  assert.equal(imagePaste.textPasteCount, 0);
  assert.equal((imagePaste.root.stagedAttachments as unknown[]).length, 1);
});

test("Esc closes image lightbox at highest priority before errorDetailsPopup, modelPopup, Settings/History, Stop, and hide", () => {
  const cardIdx = panel.indexOf("id: card");
  assert.ok(cardIdx !== -1, "card exists in Panel.qml");
  const cardHandler = panel.slice(cardIdx).match(/Keys\.onPressed: function\(event\) \{([\s\S]*?)\n      \}/)?.[1];
  assert.ok(cardHandler, "card key handler exists");

  for (const [name, handler] of [
    ["composer", composerHandler!],
    ["card", cardHandler!],
  ] as const) {
    const actions: string[] = [];
    const event = {key: Qt.Key_Escape, modifiers: 0, accepted: false};
    runInNewContext(handler, {
      Qt,
      event,
      errorDetailsPopup: {opened: true, close() { actions.push("closeErrorDetailsPopup"); }},
      modelPopup: {opened: true, close() { actions.push("closeModelPopup"); }},
      root: {
        lightboxOpen: true,
        settingsOpen: true,
        historyOpen: true,
        thinking: true,
        closeLightbox() { actions.push("closeLightbox"); },
        closeSettings() { actions.push("closeSettings"); },
        closeHistory() { actions.push("closeHistory"); },
        interrupt() { actions.push("interrupt"); },
        dismiss() { actions.push("dismiss"); },
      },
    });
    assert.deepEqual(actions, ["closeLightbox"], `${name} Esc must close lightbox first`);
    assert.equal(event.accepted, true);
  }
});

test("copyMessage uses copyImageToClipboard for image-only user messages and copyToClipboard for text messages", () => {
  const copyMsgBody = panel.match(/function copyMessage\(body, attachmentsJson\) \{([\s\S]*?)\n  \}/)?.[1];
  assert.ok(copyMsgBody, "copyMessage() exists");

  const sent: Array<Record<string, unknown>> = [];
  const copiedText: Array<{value: string; label: string}> = [];
  const makeRoot = () => ({
    activeConversationId: "conv-42",
    parseAttachmentsJson(raw: string) {
      try {
        const parsed = JSON.parse(raw || "[]");
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    },
    sendCommand(cmd: Record<string, unknown>) { sent.push({...cmd}); },
    copyToClipboard(value: string, label: string) { copiedText.push({value, label}); },
  });

  // Image-only user message -> bridge copyImageToClipboard
  runInNewContext(`(function() {${copyMsgBody!}})()`, {
    body: "",
    attachmentsJson: JSON.stringify([{id: "att-99", mediaType: "image/png"}]),
    root: makeRoot(),
  });
  assert.deepEqual(sent, [{type: "copyImageToClipboard", attachmentId: "att-99", conversationId: "conv-42"}]);
  assert.deepEqual(copiedText, []);

  // Text message -> normal copyToClipboard
  sent.length = 0;
  runInNewContext(`(function() {${copyMsgBody!}})()`, {
    body: "Hello world",
    attachmentsJson: JSON.stringify([{id: "att-99", mediaType: "image/png"}]),
    root: makeRoot(),
  });
  assert.deepEqual(sent, []);
  assert.deepEqual(copiedText, [{value: "Hello world", label: "Message"}]);
});

test("Panel.qml includes DropArea overlay, 88x88 Transcript thumbnails with placeholder, and full-Panel lightbox", () => {
  assert.match(panel, /DropArea\s*\{/);
  assert.match(panel, /Drop images to attach/);
  assert.match(panel, /Style\.space\(88\)/);
  assert.match(panel, /Image unavailable/);
  assert.match(panel, /id:\s*imageLightboxOverlay/);
});

test("open() only queues pendingOpenAction when disconnected; during active turn or model change it shows a notice and leaves active conversation open", () => {
  const openBody = panel.match(/function open\(payloadJson\) \{([\s\S]*?)\n  \}/)?.[1];
  assert.ok(openBody, "open() function exists");

  const runOpen = (
    payload: Record<string, unknown>,
    opts: {connected: boolean; thinking?: boolean; modelChangePending?: boolean},
  ) => {
    const actions: string[] = [];
    const root: Record<string, unknown> = {
      opened: false,
      warmReopens: 0,
      connected: opts.connected,
      thinking: Boolean(opts.thinking),
      modelChangePending: Boolean(opts.modelChangePending),
      settingsOpen: false,
      historyOpen: false,
      pendingDeleteEntry: null,
      pendingOpenAction: "",
      notice: "",
      startBackend() { actions.push("startBackend"); },
      openSettings() { actions.push("openSettings"); },
      openHistory() { actions.push("openHistory"); },
      newChat() { actions.push("newChat"); },
      focusActiveView() { actions.push("focusActiveView"); },
    };
    runInNewContext(`(function(payloadJson) {${openBody!}})(payloadJson)`, {
      payloadJson: JSON.stringify(payload),
      root,
      backend: {running: opts.connected},
      warmShutdownTimer: {stop() {}},
      modelPopup: {close() {}},
      errorDetailsPopup: {close() {}},
      conversationView: {restoreScrollAfterOpen() {}},
      Qt: {callLater() {}},
    });
    return {root, actions};
  };

  // Disconnected -> queue pendingOpenAction
  const disconnectedHistory = runOpen({action: "history"}, {connected: false});
  assert.equal(disconnectedHistory.root.pendingOpenAction, "history");
  assert.equal(disconnectedHistory.root.notice, "");

  const disconnectedNewChat = runOpen({action: "newChat"}, {connected: false});
  assert.equal(disconnectedNewChat.root.pendingOpenAction, "newChat");
  assert.equal(disconnectedNewChat.root.notice, "");

  // Connected + thinking -> do NOT queue pendingOpenAction, show notice, do not open history or start new chat
  const busyHistory = runOpen({action: "history"}, {connected: true, thinking: true});
  assert.equal(busyHistory.root.pendingOpenAction, "");
  assert.equal(busyHistory.actions.includes("openHistory"), false);
  assert.match(String(busyHistory.root.notice), /wait|finish/i);

  const busyNewChat = runOpen({action: "newChat"}, {connected: true, thinking: true});
  assert.equal(busyNewChat.root.pendingOpenAction, "");
  assert.equal(busyNewChat.actions.includes("newChat"), false);
  assert.match(String(busyNewChat.root.notice), /wait|finish/i);

  // Connected + modelChangePending -> do NOT queue pendingOpenAction, show notice
  const modelPendingHistory = runOpen({action: "history"}, {connected: true, modelChangePending: true});
  assert.equal(modelPendingHistory.root.pendingOpenAction, "");
  assert.equal(modelPendingHistory.actions.includes("openHistory"), false);
  assert.match(String(modelPendingHistory.root.notice), /wait|finish/i);
});

test("handleBackendLine only sets lastTurnFailed on turn errors (with executionId), not non-turn command errors", () => {
  const handleBody = panel.match(/function handleBackendLine\(line\) \{([\s\S]*?)\n  \}/)?.[1];
  assert.ok(handleBody, "handleBackendLine() exists");

  const runErrorEvent = (event: Record<string, unknown>, initialLastTurnFailed = false) => {
    const root: Record<string, unknown> = {
      connected: true,
      opened: true,
      thinking: false,
      modelChangePending: false,
      selectedModel: "",
      streamingId: "",
      activeExecutionId: "exec-1",
      lastTurnFailed: initialLastTurnFailed,
      errorDetails: null,
      errorDetailsText: "",
      notice: "",
      applyOpenRouterPayload() {},
      updateModelSelection() {},
    };
    runInNewContext(`(function(line) {${handleBody!}})(line)`, {
      line: JSON.stringify(event),
      root,
      backend: {running: true},
      warmShutdownTimer: {restart() {}},
    });
    return root;
  };

  // Non-turn command error (no executionId) must NOT set lastTurnFailed
  const nonTurn = runErrorEvent({type: "error", message: "Could not open conversation."});
  assert.equal(nonTurn.lastTurnFailed, false);
  assert.equal(nonTurn.notice, "Could not open conversation.");

  // Fatal error without executionId must NOT set lastTurnFailed
  const fatal = runErrorEvent({type: "fatal", message: "Bridge crashed."});
  assert.equal(fatal.lastTurnFailed, false);
  assert.equal(fatal.connected, false);

  // Turn error (with executionId) MUST set lastTurnFailed = true
  const turnError = runErrorEvent({type: "error", message: "OpenRouter timed out.", executionId: "exec-1"});
  assert.equal(turnError.lastTurnFailed, true);
  assert.equal(turnError.notice, "OpenRouter timed out.");
});

test("Panel.qml does not render overflowing footer hints and exposes a dedicated Help view from BarWidget", () => {
  assert.doesNotMatch(
    panel,
    /Enter send\s+·\s+Shift\+Enter newline/,
    "main Panel must not render overflowing footer hints bar",
  );
  assert.match(panel, /property bool helpOpen:\s*false/, "Panel.qml defines helpOpen view state");
  assert.match(panel, /id:\s*helpScroll/, "Panel.qml defines dedicated Help view");

  const barWidget = readFileSync(new URL("../BarWidget.qml", import.meta.url), "utf8");
  assert.match(barWidget, /action:\s*"help"/, "BarWidget menu exposes Help item");
  assert.match(barWidget, /action:\s*"help"[\s\S]*?label:\s*"Help"/, "BarWidget Help item has Help label");

  const triggerBody = barWidget.match(/function triggerAction\(action\) \{([\s\S]*?)\n  \}/)?.[1];
  assert.ok(triggerBody, "BarWidget triggerAction exists");
  const payloads: Array<Record<string, unknown>> = [];
  runInNewContext(`(function(action) {${triggerBody!}})("help")`, {
    root: {
      panelOpen: false,
      close() {},
      summonWithPayload(p: Record<string, unknown>) { payloads.push({...p}); },
    },
  });
  assert.deepEqual(payloads, [{action: "help"}]);

  const openBody = panel.match(/function open\(payloadJson\) \{([\s\S]*?)\n  \}/)?.[1];
  assert.ok(openBody, "open() exists");
  const openActions: string[] = [];
  const openRoot: Record<string, unknown> = {
    opened: false,
    warmReopens: 0,
    connected: true,
    thinking: false,
    modelChangePending: false,
    settingsOpen: false,
    historyOpen: false,
    helpOpen: false,
    pendingDeleteEntry: null,
    pendingOpenAction: "",
    notice: "",
    startBackend() {},
    openHelp() { openRoot.helpOpen = true; openActions.push("openHelp"); },
    openSettings() { openActions.push("openSettings"); },
    openHistory() { openActions.push("openHistory"); },
    newChat() { openActions.push("newChat"); },
    focusActiveView() {},
  };
  runInNewContext(`(function(payloadJson) {${openBody!}})('{"action":"help"}')`, {
    root: openRoot,
    backend: {running: true},
    warmShutdownTimer: {stop() {}},
    modelPopup: {close() {}},
    errorDetailsPopup: {close() {}},
    conversationView: {restoreScrollAfterOpen() {}},
    Qt: {callLater() {}},
  });
  assert.deepEqual(openActions, ["openHelp"]);
});

test("attachImageButton matches single-line composer height without conflicting Row bottom anchors", () => {
  const composerAreaSrc = panel.slice(panel.indexOf("id: composerArea"), panel.indexOf("id: dropTargetOverlay"));
  const attachBlock = composerAreaSrc.slice(
    composerAreaSrc.indexOf("id: attachImageButton"),
    composerAreaSrc.indexOf("id: composer"),
  );
  assert.doesNotMatch(
    attachBlock,
    /size:\s*Style\.spacing\.controlHeight\b/,
    "attachImageButton must match single-line composer height rather than fixed Style.spacing.controlHeight",
  );
  assert.match(
    composerAreaSrc,
    /id:\s*composerRow[\s\S]*?(singleLineHeight|buttonSize)/,
    "composerRow tracks single-line composer height for attachImageButton sizing",
  );
});
