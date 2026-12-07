import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import test from "node:test";

const panel = readFileSync(new URL("../Panel.qml", import.meta.url), "utf8");
const composer = panel.slice(panel.indexOf("id: prompt"));
const handler = composer.match(/Keys\.priority: Keys\.BeforeItem\s+Keys\.onPressed: function\(event\) \{([\s\S]*?)\n            \}/)?.[1];
assert.ok(handler, "composer key handler exists");

const Qt = {
  Key_N: 78, Key_W: 87, Key_Escape: 27, Key_Comma: 44, Key_Return: 13,
  Key_Enter: 16777221, Key_PageUp: 16777238, Key_PageDown: 16777239,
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
    runInNewContext(handler!, {Qt, event, root: {newChat() { calls++; }}});
    assert.equal(calls, expected ? 1 : 0);
    assert.equal(event.accepted, expected);
  });
}

test("Ctrl+W hides the panel without stopping an active turn", () => {
  const actions: string[] = [];
  const event = {key: Qt.Key_W, modifiers: Qt.ControlModifier, accepted: false};
  runInNewContext(handler!, {
    Qt,
    event,
    modelPopup: {opened: false, close() { actions.push("closeModelPopup"); }},
    errorDetailsPopup: {opened: false, close() { actions.push("closeErrorDetailsPopup"); }},
    root: {
      settingsOpen: false,
      thinking: true,
      closeSettings() { actions.push("closeSettings"); },
      interrupt() { actions.push("interrupt"); },
      dismiss() { actions.push("dismiss"); },
    },
  });
  assert.deepEqual(actions, ["dismiss"]);
  assert.equal(event.accepted, true);
});

test("Esc unwinds UI state in priority order: popup/menu -> Settings -> Stop Active turn -> hide Panel", () => {
  const runEsc = (state: {
    errorDetailsOpen?: boolean;
    modelPopupOpen?: boolean;
    settingsOpen?: boolean;
    thinking?: boolean;
  }) => {
    const actions: string[] = [];
    const event = {key: Qt.Key_Escape, modifiers: 0, accepted: false};
    runInNewContext(handler!, {
      Qt,
      event,
      errorDetailsPopup: {opened: Boolean(state.errorDetailsOpen), close() { actions.push("closeErrorDetailsPopup"); }},
      modelPopup: {opened: Boolean(state.modelPopupOpen), close() { actions.push("closeModelPopup"); }},
      root: {
        settingsOpen: Boolean(state.settingsOpen),
        thinking: Boolean(state.thinking),
        closeSettings() { actions.push("closeSettings"); },
        interrupt() { actions.push("interrupt"); },
        dismiss() { actions.push("dismiss"); },
      },
    });
    assert.equal(event.accepted, true);
    return actions;
  };

  assert.deepEqual(
    runEsc({errorDetailsOpen: true, modelPopupOpen: true, settingsOpen: true, thinking: true}),
    ["closeErrorDetailsPopup"],
  );
  assert.deepEqual(
    runEsc({modelPopupOpen: true, settingsOpen: true, thinking: true}),
    ["closeModelPopup"],
  );
  assert.deepEqual(
    runEsc({settingsOpen: true, thinking: true}),
    ["closeSettings"],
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
    message: "OpenRouter rate limit reached.",
    busy: false,
    errorDetails: {status: 429, provider: "DeepInfra", summary: "OpenRouter rate limit reached.\nHTTP status: 429"},
  });
  assert.equal(hiddenError.root.thinking, false);
  assert.equal(hiddenError.root.lastTurnFailed, true);
  assert.equal(hiddenError.root.errorDetailsText, "OpenRouter rate limit reached.\nHTTP status: 429");
  assert.deepEqual(hiddenError.actions, ["restartWarmTimer"]);
});
