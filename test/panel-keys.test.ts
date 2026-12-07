import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import test from "node:test";

const panel = readFileSync(new URL("../Panel.qml", import.meta.url), "utf8");
const barWidget = readFileSync(new URL("../BarWidget.qml", import.meta.url), "utf8");

const composer = panel.slice(panel.indexOf("id: prompt"));
const composerHandler = composer.match(/Keys\.priority: Keys\.BeforeItem\s+Keys\.onPressed: function\(event\) \{([\s\S]*?)\n            \}/)?.[1];
assert.ok(composerHandler, "composer key handler exists");

const Qt = {
  Key_N: 78, Key_K: 75, Key_Escape: 27, Key_Comma: 44, Key_Return: 13,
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
