# Sona Chat and meeting design

Use Chat for direct messages, local groups and meeting conversations.
The paired `sona` client can invite a speaker or ask an approved Orchestrator
question. Worker Composer and explicitly selected worker senders still use
their own identities. Paired messages require a local server with client
pairing and history receipts. Sona owns the conversation, membership, read positions,
speaking order and meeting minutes. Elastic Message (EM) delivers individual
messages and tracks questions through their outcomes.

## Where conversations happen

**Agents: Chat** opens the secondary sidebar. The sidebar starts hidden.
The standard toggle and **Message...** on a worker also open it. Back returns
to the list and restores its position. Expand opens a matching `sona-room`
editor. Both use the same state, subscription and send guard. A terminal
button looks up the current terminal or model chat on each click. Viewing a
conversation does not restart an offline worker.

Messages are stored and sent as plain text. Conversation, Needs You and
Chat format a subset of Markdown for reading. The parser supplies tokens.
Sona builds text nodes and structural elements, keeping links, HTML and
image references literal. Structured parts and broker notices remain plain.
**Raw text** is local to the view and leaves the original message intact.

Each direct conversation requires the exact
session, canonical project, participant and permanently bound worker. Only
single-recipient messages in that pair and broker notices linked to an
outbound message appear. A shared thread ID on its own proves nothing.
Use **Load earlier messages** to page back through history. Unread counts
cover loaded incoming messages. Only visible rows in the focused conversation
advance read positions. Scrolling past a gap leaves unseen rows unread.

The sidebar and editor share multiline drafts, a question or note choice,
an optional reply target and a stable message ID. Sona saves these and
read positions in machine-local workspace storage. Sending locks the draft
in both views. A definite refusal leaves it editable. Sona flushes the
draft and pending ID before issuing the send.

## Recovering a lost send response

Check for the exact sent message in the scoped conversation. The local server's read-only `client.receipt` lookup resolves the saved ID even when a repeat has another ID, the question has closed or the message is outside the loaded history. The shared process orders the lookup behind sends. It uses the current socket when available and can read after disconnect without opening a pairing. It does not resubmit the message.

- For a stored message, verify the participant, worker, kind, text, parent and saved ID. Only a broker receipt can link a repeated question or cancellation to the original message. A cancellation must name the same question. Clear only the matching send and preserve unrelated drafts.
- An absent ID lets the person review and retry the same draft with the same ID. For an absent cancellation, read `requests.list` on the same connection to distinguish an open question, a question awaiting the operator and a question that has already closed. Both `uncertain` and `escalated` require a decision. A question changing state alone cannot settle the cancellation.
- Another bound socket can still have a send in flight. Retry an unsettled
  lookup up to three times. While disconnected, on a mismatched receipt,
  or with an older server, keep the record until positive evidence arrives
  or the person clears it. **Check again** repeats only the lookup.

Loading a saved conversation or reconnecting triggers a fresh check.
History gaps, matching text and the disappearance of an open question
alone cannot establish that a particular ID was accepted.

## Approval and session ownership

For a cold session, Connect waits up to 1.5 seconds for the existing broker
watch to bind a socket before requesting approval. Sends are not retried.
The shared process maintains a private broker connection per session home,
participant name and canonical project. Bind every operation to the right window
and session. On a new socket call `client.open` before sending. An older
broker that returns `unknown_method` can still show history. Explain the
upgrade and leave sending disabled. Do not silently borrow an agent.

In a trusted local project, select a folder and participant name. The shared
process checks the window subscription and workspace roots, resolves the real
directory and walks to the nearest ancestor with a `.git` entry. In a plain
directory the real directory itself is the project. The IPC channel accepts a
bounded set of actions. It does not forward arbitrary broker methods, a caller
identity, a session path or an executable.

Sona launches the bundled `em --home HOME client allow REQUEST` directly in
a visible transient operator terminal. Compare the reference and shared process
PID above the prompt with EM’s inspection. Check the executable, participant,
project and session before typing `yes`. EM flushes pending input before asking.
Sona does not enter an answer. Closing the prompt or changing Sona
windows, sessions, workspace folders or trust cancels pending approval.
Switching to another app does not extend or cancel the deadline. An external home must be administered from
the operator’s own terminal.

Keep the original pending socket open by repeating `client.open` every 15
seconds for at most 60 seconds. Discard confirmation on any change of
window, session, home, broker epoch, project, peer or pairing reference.
On successful terminal exit, immediately check `client.open` again on the original socket. Enable sending
only after it returns `open` for the expected participant and project. A
change notification cannot establish approval. A decline or timeout leaves
Chat read-only.

Use `message.send` for a targeted `ask`, an `inform`, or a `cancel` of an
outstanding question from this participant. Supply a stable message ID.
A paired sender cannot assign work or authorize an action. Replies and
notes land in history. Read them through `messages.list` and reconcile
questions with `requests.list`. No delivery loop runs for the Chat client.
Sending is scoped by project. Operator history can span the entire home,
so match the home, project, participant, worker and question ID before
putting an answer in a conversation.

Only open questions offer **Cancel question** in Chat. A question that escalates or becomes uncertain when a worker changes conversations links to its **Needs You** decision. If the operator retries it, the same question ID becomes pending again in the sidebar and editor.

The server closes idle sockets after 30 seconds. Rebind a fresh socket
with `client.open` before sending. An existing grant can survive a socket
close. After a broker restart the person must approve a new reference.
A lost response leaves the send uncertain. Do not blindly repeat it.

The terminal is a trust boundary with limits. Software running as the same
OS user can also create a terminal and type. Sona does not run a hidden
approval terminal or store consent. The send API returns the original message ID
with an uncertain outcome on a lost or malformed acknowledgement. A repeated
question can return the ID of an earlier open question. Keep that returned ID
for answer correlation.

`client.close` drops the live send grant for all connections in scope.
Offline routes still accept notes. Explain this distinction before offering
operator revocation, which runs `em client revoke --exact NAME PROJECT` after a separate visible confirmation and removes the route too. Ending a meeting is
independent of withdrawing access.

## Groups and turn-taking

1. In **Agents: Chat**, choose **As sona** for the project. Select **New group…**, pick up to 16 workers, confirm the selection and name the group. Membership gives no task or delegation rights.
2. Write a post. **Post locally** saves it without waking anyone. **Expand** shares the transcript, multiline draft and selected order with the sidebar. Use Cmd+Enter or Ctrl+Enter to submit. Group transcripts, drafts and read positions live in machine-local profile storage for this session and project.
3. To invite speakers, **Connect as sona…** and select their names in order. **Post and invite** shares the prompt and bounded excerpts, including earlier local posts and answers. Keep private material out of the conversation. Workers see only invitations addressed to them. Read-only instructions do not change a worker’s tools or permissions.
4. Each available speaker gets one new top-level EM question. Sona skips busy or unavailable workers and waits for the expected reply before moving on. A new local post stops remaining invitations. **Cancel question** addresses the outstanding ID and cannot interrupt an already running model turn.

Each invitation carries a unique reference, including when two groups ask the same question. Sona saves the intended message before sending and records the returned ID. It matches answers by session, project, speaker, recipient and question ID. Broker history remains available in Conversations. The direct message view excludes group turns.

A receipt establishes a send. Only an answer advances that speaker’s excerpt history. Omitted pieces can be shared in a later turn. The shared EM observer takes its change cursor before reading history. Message sequence numbers are independent of that cursor. Only visible posts in the focused transcript count as seen.

After a disconnect, reload or expired turn, inspect Chat before inviting again. A late answer can still appear. Remaining speakers require a new prompt. **Check again** looks up an uncertain send. If the broker confirms absence, **Retry invitation** reuses the same ID for a casual turn. Meeting and review questions require a new supervised action.

An unsettled receipt gets up to three more lookups after 250 ms, 1 second and 3 seconds. These checks only read the receipt. A first round with no confirmed invitations ends as soon as all turns have been skipped.

Use **Delete group…** to remove the local conversation and draft after a meeting or turn ends. Confirm the group name in the dialog. Broker history and saved meeting records remain. Sona keeps the sent question and cancellation IDs to exclude group traffic from direct messages.

## Meetings and approved questions

Choose **sona · paired Chat client** in Meetings. **Start Now** opens the group with the agenda and speaker order. A scheduled meeting announces itself without taking focus. The scheduler checks attendance, pauses competing reminders and allows one optional follow-up. Check Meetings for absent workers, deadlines, draft minutes and automatic adjournment.

**Save minutes and adjourn** posts decisions, blockers and proposed actions in the group. Only filled individual decisions go to their recipients. Make assignment or Plan changes separately. The group remains available after adjournment. Ending a meeting leaves messaging access in place.

For an Orchestrator question, choose the paired client under **Send question as** and review the confirmation. This creates a separate one-worker conversation. A changed pairing blocks dispatch. The same per-agent question budget and verification deadline apply. Selecting a worker explicitly keeps the worker-sender path.

## Qualification through the group and meeting milestones

1. Switch windows, projects and sessions during confirmation. Reject stale
   requests, expired references and external-home managed approval.
2. Open the same draft in the sidebar and editor. Verify a single delivery,
   keyboard navigation, and unread counts for messages outside the viewport.
3. Use identical questions in two groups. Interrupt before and after claim,
   lose a send response, restart the broker and verify reply routing.
4. Run a one-agent direct conversation and a scheduled meeting with an
   unavailable participant. Verify minutes and the return to ordinary work.
