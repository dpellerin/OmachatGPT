import assert from "node:assert/strict";
import test from "node:test";
import {searchConversations} from "../src/history.js";
import type {SavedConversation} from "../src/types.js";

function makeConversation(overrides: Partial<SavedConversation> & {id: string; title: string; updatedAt: string}): SavedConversation {
  return {
    createdAt: overrides.updatedAt,
    model: "deepseek/deepseek-v4.1-flash",
    messages: [],
    ...overrides,
  };
}

test("searchConversations matches all query words case-insensitively and excludes Beam reasoning", () => {
  const conversations: SavedConversation[] = [
    makeConversation({
      id: "visible-match",
      title: "Linux audio setup",
      updatedAt: "2026-12-06T10:00:00.000Z",
      messages: [
        {id: "u1", role: "user", text: "How do I configure PipeWire on Arch?"},
        {id: "a1", role: "assistant", text: "Install wireplumber and restart the PipeWire service."},
      ],
    }),
    makeConversation({
      id: "reasoning-only",
      title: "General chat",
      updatedAt: "2026-12-06T12:00:00.000Z",
      messages: [
        {id: "u2", role: "user", text: "Hello there"},
        {
          id: "a2",
          role: "assistant",
          text: "Hi! How can I help?",
          reasoning: "Secret Beam reasoning mentioning PipeWire and wireplumber.",
        },
      ],
    }),
    makeConversation({
      id: "partial-match",
      title: "PipeWire notes",
      updatedAt: "2026-12-06T11:00:00.000Z",
      messages: [
        {id: "u3", role: "user", text: "PipeWire latency tips"},
      ],
    }),
  ];

  const results = searchConversations(conversations, "PIPEWIRE   wireplumber");
  assert.deepEqual(results.map((r) => r.id), ["visible-match"]);
  assert.equal(results[0]?.firstMatchingMessageId, "a1");
});

test("searchConversations ranks title matches above body-only matches with ties broken by updatedAt descending", () => {
  const conversations: SavedConversation[] = [
    makeConversation({
      id: "body-newest",
      title: "Weekend plans",
      updatedAt: "2026-12-07T10:00:00.000Z",
      messages: [
        {id: "u1", role: "user", text: "Let's plan a Kyoto ramen itinerary"},
      ],
    }),
    makeConversation({
      id: "title-older",
      title: "Kyoto ramen guide",
      updatedAt: "2026-12-05T10:00:00.000Z",
      messages: [
        {id: "u2", role: "user", text: "Best shops near Nishiki Market"},
      ],
    }),
    makeConversation({
      id: "title-newer",
      title: "Best ramen in Kyoto",
      updatedAt: "2026-12-06T10:00:00.000Z",
      messages: [
        {id: "u3", role: "user", text: "Any recommendations?"},
      ],
    }),
    makeConversation({
      id: "body-older",
      title: "Food notes",
      updatedAt: "2026-12-04T10:00:00.000Z",
      messages: [
        {id: "u4", role: "user", text: "I loved the ramen in Kyoto"},
      ],
    }),
  ];

  const results = searchConversations(conversations, "kyoto ramen");
  assert.deepEqual(
    results.map((r) => r.id),
    ["title-newer", "title-older", "body-newest", "body-older"],
  );
  // Title match ranges cover both "ramen" and "Kyoto"
  const titleNewer = results[0]!;
  assert.deepEqual(
    titleNewer.titleMatchRanges?.map((r) => titleNewer.title.slice(r.start, r.end)),
    ["ramen", "Kyoto"],
  );
});

test("searchConversations builds ~160-char contextual snippets with highlighted match ranges", () => {
  const longPrefix = "Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega. ";
  const longSuffix = " Trailing context words continue for quite a long time so the snippet must truncate cleanly with an ellipsis at the end of the window.";
  const conversations: SavedConversation[] = [
    makeConversation({
      id: "long-body",
      title: "Networking notes",
      updatedAt: "2026-12-06T10:00:00.000Z",
      messages: [
        {
          id: "m1",
          role: "assistant",
          text: `${longPrefix}Configure WireGuard keepalive to 25 seconds.${longSuffix}`,
        },
      ],
    }),
  ];

  const results = searchConversations(conversations, "wireguard keepalive");
  assert.equal(results.length, 1);
  const entry = results[0]!;
  assert.equal(entry.firstMatchingMessageId, "m1");
  assert.ok(entry.preview.length <= 162, `expected snippet <= 162 chars, got ${entry.preview.length}`);
  assert.ok(entry.preview.startsWith("…"), "expected leading ellipsis");
  assert.ok(entry.preview.endsWith("…"), "expected trailing ellipsis");
  const matchedSubstrings = (entry.previewMatchRanges ?? []).map((r) => entry.preview.slice(r.start, r.end));
  assert.deepEqual(matchedSubstrings, ["WireGuard", "keepalive"]);
});

test("searchConversations selects firstMatchingMessageId prioritizing all-terms, then body-only term, then any term", () => {
  const conversations: SavedConversation[] = [
    makeConversation({
      id: "split-terms",
      title: "Hyprland tips",
      updatedAt: "2026-12-06T10:00:00.000Z",
      messages: [
        {id: "m1", role: "user", text: "Hyprland is great"},
        {id: "m2", role: "assistant", text: "You can bind keybindings in bindings.lua"},
        {id: "m3", role: "user", text: "Thanks!"},
      ],
    }),
    makeConversation({
      id: "title-only",
      title: "Hyprland bindings",
      updatedAt: "2026-12-06T09:00:00.000Z",
      messages: [
        {id: "m4", role: "user", text: "Nothing matching in body"},
      ],
    }),
  ];

  const results = searchConversations(conversations, "hyprland bindings");
  assert.equal(results[0]?.id, "title-only");
  assert.equal(results[0]?.firstMatchingMessageId, null);
  assert.equal(results[1]?.id, "split-terms");
  assert.equal(results[1]?.firstMatchingMessageId, "m2");
});

test("searchConversations with empty query returns all conversations newest-first with empty match ranges", () => {
  const conversations: SavedConversation[] = [
    makeConversation({
      id: "older",
      title: "Older",
      updatedAt: "2026-12-01T10:00:00.000Z",
      messages: [{id: "m1", role: "user", text: "Hello"}],
    }),
    makeConversation({
      id: "newer",
      title: "Newer",
      updatedAt: "2026-12-05T10:00:00.000Z",
      messages: [{id: "m2", role: "user", text: "World"}],
    }),
  ];

  const results = searchConversations(conversations, "   ");
  assert.deepEqual(results.map((r) => r.id), ["newer", "older"]);
  assert.deepEqual(results[0]?.titleMatchRanges, []);
  assert.deepEqual(results[0]?.previewMatchRanges, []);
  assert.equal(results[0]?.firstMatchingMessageId, null);
});
