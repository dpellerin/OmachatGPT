const MAX_PREVIEW_LENGTH = 160;
const LEADING_CONTEXT_LENGTH = 52;
const MS_PER_DAY = 86_400_000;
export const VALID_HISTORY_RETENTIONS = [
    "7d",
    "30d",
    "90d",
    "1y",
    "forever",
];
export function retentionDays(retention) {
    switch (retention) {
        case "7d":
            return 7;
        case "30d":
            return 30;
        case "90d":
            return 90;
        case "1y":
            return 365;
        case "forever":
            return null;
    }
}
export function isRetentionShorter(next, current) {
    const nextDays = retentionDays(next);
    const currentDays = retentionDays(current);
    if (nextDays === null)
        return false;
    if (currentDays === null)
        return true;
    return nextDays < currentDays;
}
export function isConversationExpired(updatedAt, retention, now = new Date()) {
    const days = retentionDays(retention);
    if (days === null)
        return false;
    const updatedMs = Date.parse(updatedAt);
    if (Number.isNaN(updatedMs))
        return false;
    const cutoff = now.getTime() - days * MS_PER_DAY;
    return updatedMs < cutoff;
}
function normalizeWhitespace(text) {
    return text.replace(/\s+/g, " ").trim();
}
export function imageFallbackLabel(count) {
    return count === 1 ? "Image" : `${count} images`;
}
export function latestMessagePreview(messages) {
    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i];
        if (!message || (message.role !== "user" && message.role !== "assistant"))
            continue;
        const collapsed = normalizeWhitespace(message.text);
        if (collapsed) {
            if (collapsed.length <= MAX_PREVIEW_LENGTH)
                return collapsed;
            const sliced = collapsed.slice(0, MAX_PREVIEW_LENGTH - 1);
            const trimmed = sliced.replace(/\s+\S*$/, "");
            return `${trimmed || sliced}…`;
        }
        const attachmentCount = message.attachments?.length ?? 0;
        if (attachmentCount > 0) {
            return imageFallbackLabel(attachmentCount);
        }
    }
    return "";
}
export function historyEntryFromConversation(conversation) {
    return {
        id: conversation.id,
        title: conversation.title,
        updatedAt: conversation.updatedAt,
        preview: latestMessagePreview(conversation.messages),
        model: conversation.model,
        messageCount: conversation.messages.length,
        titleMatchRanges: [],
        previewMatchRanges: [],
        firstMatchingMessageId: null,
    };
}
function tokenize(query) {
    const seen = new Set();
    const terms = [];
    for (const piece of query.split(/\s+/)) {
        if (!piece)
            continue;
        const lower = piece.toLowerCase();
        if (!seen.has(lower)) {
            seen.add(lower);
            terms.push(lower);
        }
    }
    return terms;
}
export function compareUpdatedAtDesc(lhs, rhs) {
    const lTime = Date.parse(lhs.updatedAt);
    const rTime = Date.parse(rhs.updatedAt);
    if (!Number.isNaN(lTime) && !Number.isNaN(rTime) && lTime !== rTime) {
        return rTime - lTime;
    }
    if (lhs.updatedAt !== rhs.updatedAt) {
        return lhs.updatedAt < rhs.updatedAt ? 1 : -1;
    }
    return lhs.id.localeCompare(rhs.id);
}
function matchRanges(text, lowerTerms) {
    if (!text || lowerTerms.length === 0)
        return [];
    const lowerText = text.toLowerCase();
    const found = [];
    for (const term of lowerTerms) {
        let searchFrom = 0;
        while (searchFrom < lowerText.length) {
            const idx = lowerText.indexOf(term, searchFrom);
            if (idx === -1)
                break;
            const end = idx + term.length;
            if (end > idx) {
                found.push({ start: idx, end });
            }
            searchFrom = end;
        }
    }
    if (found.length === 0)
        return [];
    found.sort((a, b) => (a.start !== b.start ? a.start - b.start : a.end - b.end));
    const merged = [];
    for (const range of found) {
        const last = merged[merged.length - 1];
        if (last && range.start <= last.end) {
            last.end = Math.max(last.end, range.end);
        }
        else {
            merged.push({ start: range.start, end: range.end });
        }
    }
    return merged;
}
function selectMatchingMessage(visibleMessages, titleLower, lowerTerms) {
    // 1. Prefer the first message in chronological order containing all query terms.
    const allMatch = visibleMessages.find((message) => {
        const textLower = message.text.toLowerCase();
        return lowerTerms.every((term) => textLower.includes(term));
    });
    if (allMatch)
        return allMatch;
    // 2. Next prefer the first message containing a query term not already matched in the title.
    const bodyOnlyTerms = lowerTerms.filter((term) => !titleLower.includes(term));
    if (bodyOnlyTerms.length > 0) {
        const bodyMatch = visibleMessages.find((message) => {
            const textLower = message.text.toLowerCase();
            return bodyOnlyTerms.some((term) => textLower.includes(term));
        });
        if (bodyMatch)
            return bodyMatch;
    }
    // 3. Fall back to the first message matching any query term.
    return (visibleMessages.find((message) => {
        const textLower = message.text.toLowerCase();
        return lowerTerms.some((term) => textLower.includes(term));
    }) ?? null);
}
function buildSnippet(rawText, lowerTerms) {
    const collapsed = normalizeWhitespace(rawText);
    if (!collapsed)
        return { text: "", ranges: [] };
    const fullRanges = matchRanges(collapsed, lowerTerms);
    const firstMatch = fullRanges[0];
    if (collapsed.length <= MAX_PREVIEW_LENGTH || !firstMatch) {
        return { text: collapsed, ranges: fullRanges };
    }
    const totalCount = collapsed.length;
    const desiredStart = Math.max(0, firstMatch.start - LEADING_CONTEXT_LENGTH);
    const windowBudget = MAX_PREVIEW_LENGTH - (desiredStart > 0 ? 1 : 0);
    let startOffset = desiredStart;
    let endOffset = Math.min(totalCount, startOffset + windowBudget);
    if (endOffset === totalCount) {
        startOffset = Math.max(0, totalCount - windowBudget);
    }
    // Snap start forward to a word boundary if it doesn't push past the match.
    if (startOffset > 0 && startOffset < firstMatch.start) {
        const spaceIdx = collapsed.indexOf(" ", startOffset);
        if (spaceIdx !== -1 && spaceIdx + 1 <= firstMatch.start) {
            startOffset = spaceIdx + 1;
        }
    }
    const hasLeadingEllipsis = startOffset > 0;
    const remainingBudget = MAX_PREVIEW_LENGTH - (hasLeadingEllipsis ? 1 : 0);
    endOffset = Math.min(totalCount, startOffset + remainingBudget);
    const hasTrailingEllipsis = endOffset < totalCount;
    if (hasTrailingEllipsis) {
        endOffset = Math.min(totalCount, startOffset + Math.max(1, remainingBudget - 1));
        const minEnd = Math.min(totalCount, firstMatch.end);
        if (minEnd < endOffset) {
            const lastSpace = collapsed.lastIndexOf(" ", endOffset - 1);
            if (lastSpace >= minEnd) {
                endOffset = lastSpace;
            }
        }
    }
    let snippet = collapsed.slice(startOffset, endOffset).trim();
    if (hasLeadingEllipsis)
        snippet = `…${snippet}`;
    if (hasTrailingEllipsis)
        snippet = `${snippet}…`;
    return { text: snippet, ranges: matchRanges(snippet, lowerTerms) };
}
/**
 * Searches saved conversations using case-insensitive all-words matching across
 * titles and visible user/assistant message text (strictly excluding private Beam reasoning).
 * Title matches rank ahead of body-only matches, with ties broken by updatedAt descending.
 */
export function searchConversations(conversations, query) {
    const terms = tokenize(query);
    if (terms.length === 0) {
        return [...conversations].sort(compareUpdatedAtDesc).map(historyEntryFromConversation);
    }
    const scored = [];
    for (const conversation of conversations) {
        const titleLower = conversation.title.toLowerCase();
        const visibleMessages = conversation.messages.filter((m) => m.role === "user" || m.role === "assistant");
        const allTermsMatch = terms.every((term) => titleLower.includes(term) ||
            visibleMessages.some((m) => m.text.toLowerCase().includes(term)));
        if (!allTermsMatch)
            continue;
        const titleMatchesAll = terms.every((term) => titleLower.includes(term));
        const titleRanges = matchRanges(conversation.title, terms);
        const matchedMessage = selectMatchingMessage(visibleMessages, titleLower, terms);
        let snippet;
        let snippetRanges;
        if (matchedMessage) {
            const built = buildSnippet(matchedMessage.text, terms);
            snippet = built.text;
            snippetRanges = built.ranges;
        }
        else {
            snippet = latestMessagePreview(visibleMessages);
            snippetRanges = matchRanges(snippet, terms);
        }
        scored.push({
            entry: {
                id: conversation.id,
                title: conversation.title,
                updatedAt: conversation.updatedAt,
                preview: snippet,
                model: conversation.model,
                messageCount: conversation.messages.length,
                titleMatchRanges: titleRanges,
                previewMatchRanges: snippetRanges,
                firstMatchingMessageId: matchedMessage?.id ?? null,
            },
            titleMatchesAll,
            conversation,
        });
    }
    scored.sort((lhs, rhs) => {
        if (lhs.titleMatchesAll !== rhs.titleMatchesAll) {
            return lhs.titleMatchesAll ? -1 : 1;
        }
        return compareUpdatedAtDesc(lhs.conversation, rhs.conversation);
    });
    return scored.map((item) => item.entry);
}
