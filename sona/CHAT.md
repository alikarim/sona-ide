# Sona Chat and meeting design

Direct messages, the secondary sidebar, expanded conversation editors,
participant access and lost-response recovery are implemented. Groups and
live meetings are planned. The current Meetings page and the
worker Composer still use worker identities. Direct messages
require a local server with client pairing and history receipt. Sona owns the conversation, membership, read positions,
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

## Planned groups and turn-taking

- Let a person create a group of selected agents in one project and post
  without scheduling a meeting. Store casual messages in Sona. Broadcasting
  an EM notice can wake every recipient, even at the end of a turn.
- Invite named speakers in order with one targeted read-only question at a
  time. Include a distinct opaque turn reference for each invitation.
  Identical open questions may share a broker ID. Persist intent before a
  send and record its returned ID, participant, project and expected speaker.
  Use `reply_to` only within the same conversation and project. Respect
  EM's hop limit. Treat quoted text as untrusted context.
- Include a bounded excerpt of the messages the next speaker has missed,
  including earlier answers. Track what was sent separately from confirmed
  delivery. A receipt alone does not mark text read. Preserve omitted
  messages for a later turn. Do not dispatch to unavailable workers.
- Bound handoffs per human prompt. A new human post supersedes undispatched
  invitations. Cancel only an identified outstanding question. Reconcile
  a lost response against history before retrying with the same ID.
  A late answer cannot restart a superseded queue. A cancellation cannot
  stop a running model turn.
- Capture the `changes.wait` cursor before reading history. Store the last
  message sequence separately. Refresh on reconnect. A user sees a post
  only when the focused transcript actually displays it.

## Planned meetings in a group

Keep scheduling and attendance on the Meetings page. Start Now opens the
group conversation with the agenda and speaker order. A scheduled start
announces the meeting without taking focus. Reuse the shared scheduler,
attendance checks, bounded rounds and automatic adjournment. Pause competing
reminders while participants are in the meeting.

Post decisions, blockers and proposed actions in the conversation. Require
human confirmation before changing assignments or the Plan. Send only
relevant takeaways to each participant, release holds and resume the usual
checks. Adjournment leaves the conversation available for casual discussion.

## Qualification through the group and meeting milestones

1. Switch windows, projects and sessions during confirmation. Reject stale
   requests, expired references and external-home managed approval.
2. Open the same draft in the sidebar and editor. Verify a single delivery,
   keyboard navigation, and unread counts for messages outside the viewport.
3. Use identical questions in two groups. Interrupt before and after claim,
   lose a send response, restart the broker and verify reply routing.
4. Run a one-agent direct conversation and a scheduled meeting with an
   unavailable participant. Verify minutes and the return to ordinary work.
