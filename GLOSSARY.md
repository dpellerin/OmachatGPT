# OmachatGPT

OmachatGPT is an Omarchy quick-chat panel and status-bar widget for conversations with OpenRouter models.

## Language

### Panel and conversation

**Panel**:
The keyboard-summoned shell overlay that shows either the active **Conversation** (model picker, **Transcript**, and **Composer**), **History**, or Settings in place. An in-progress response continues while the panel is hidden.
_Avoid_: popup, modal, dialog

**Composer**:
The entry area where the user writes text, attaches **Image attachments**, and sends a **Message**.

**Draft**:
The unsent text and **Image attachments** in the **Composer**, preserved per **Conversation** while the plugin is running.

**Image attachment**:
An image included with a user **Message**, either staged in a **Draft** or saved with a **Conversation**.
_Avoid_: file attachment, upload, media

**Conversation**:
The user's ongoing exchange with OmachatGPT. It continues across model switches and reopens from saved messages.
_Avoid_: thread, session, discussion, chat

**Saved conversation**:
OmachatGPT's local record of a **Conversation** with at least one **Message**. Its messages are the primary record when the **Conversation** is reopened.

**History**:
The searchable list of **Saved conversations** shown inside the **Panel** for browsing, deleting, or reopening earlier conversations.
_Avoid_: archive, library, chat list

**Transcript**:
The **Messages** shown in the **Panel** for the current **Conversation**, including the reply as it streams.

**Message**:
A user submission or an assistant reply in a **Conversation**.

**Turn**:
One exchange initiated by sending a user **Message**. A turn can complete, fail, or be stopped.

**Active turn**:
The **Turn** whose response OmachatGPT is preparing or receiving. It can be active before the provider starts work.

**Stop**:
The action that ends an **Active turn**'s response while keeping the submitted **Message** and any accepted partial reply in the **Conversation**.

**New Chat**:
The action that starts a fresh **Conversation** with an empty **Transcript** and carries over the **Selected model**.

### Models

**Model catalog**:
The available model choices in the picker, drawn from the configured OpenRouter model list.

**Selected model**:
The model checked in the picker, shown in the **Panel** header, and requested for the next **Turn**.

### Search and follow-ups

**Web search**:
An on-demand lookup through OpenRouter for a **Turn** that needs current information.

**Citation**:
A source link in an assistant reply that points to a **Web search** result.

**Beam reasoning**:
Private response metadata used to continue a **Conversation** with Beam. It stays out of the **Transcript** and **History** search and is reserved for Beam follow-ups.
