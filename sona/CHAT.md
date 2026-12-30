# Sona Chat and meeting design

This is a design for a future Sona client. The current Meetings page uses
worker invitations. Chat requires a local server with client pairing and
history receipt. Sona owns the conversation, membership, read positions,
speaking order and meeting minutes. Elastic Message (EM) delivers individual
messages and tracks questions through their outcomes.

## Where conversations happen

Put Chat in the secondary sidebar. In a narrow sidebar, show the conversation
list or one thread. Back restores the previous selection and scroll position.
Expand opens the same thread in an editor using a `sona-room` resource.
A wide editor can put the agenda and participants beside the transcript.
Both surfaces share a draft, subscription and send action. Opening either
surface leaves the current terminal and file layout intact.

Direct messages open a short conversation with one worker. Provide a link
to its current terminal or model chat. Resolve the launch on each click.
An offline worker stays offline until the person starts it. Keep the existing
Composer for messages intentionally sent as a worker.

## Approval and session ownership

The shared process maintains a private broker connection per session home,
participant name and canonical project. Bind every operation to the right window
and session. On a new socket call `client.open` before sending. An older
broker that returns `unknown_method` can still show history. Explain the
upgrade and leave sending disabled. Do not silently borrow an agent.

The person approves the process in a separate terminal with
`em --home HOME client allow REQUEST`. The command inspects the reference
before calling `client.allow`. For an external home, display these instructions. For a
Sona-managed home, the main process resolves the home, project and bundled
executable. A native confirmation must display the requesting executable,
PID, participant, project, session and requested capabilities. Approving one
message does not approve a process. The renderer, project files, agents,
schedules and incoming messages cannot authorize pairing.

Keep the original pending socket open by repeating `client.open` every 15
seconds for at most 60 seconds. Discard confirmation on any change of
window, session, home, broker epoch, project, peer or pairing reference.
After approval, call `client.open` again on the same socket. Enable sending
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

The server closes idle sockets after 30 seconds. Rebind a fresh socket
with `client.open` before sending. An existing grant can survive a socket
close. After a broker restart the person must approve a new reference.
A lost response leaves the send uncertain. Do not blindly repeat it.

A pseudo-terminal (PTY) cannot prove that a person approved a request.
Use a visible operator terminal for approval. Any future one-shot PTY
integration for a managed home needs separate review of the native
confirmation boundary. It must use fixed arguments, the verified bundled
executable and a fresh non-agent terminal, with no shell, renderer-supplied
command or reusable consent. Do not queue a confirmation in advance.
Close the terminal on completion or timeout.

`client.close` drops the live send grant for all connections in scope.
Offline routes still accept notes. Explain this distinction before offering
operator revocation, which removes the route too. Ending a meeting is
independent of withdrawing access.

## Groups and turn-taking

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

## Meetings in a group

Keep scheduling and attendance on the Meetings page. Start Now opens the
group conversation with the agenda and speaker order. A scheduled start
announces the meeting without taking focus. Reuse the shared scheduler,
attendance checks, bounded rounds and automatic adjournment. Pause competing
reminders while participants are in the meeting.

Post decisions, blockers and proposed actions in the conversation. Require
human confirmation before changing assignments or the Plan. Send only
relevant takeaways to each participant, release holds and resume the usual
checks. Adjournment leaves the conversation available for casual discussion.

## Checks before enabling Chat

1. Switch windows, projects and sessions during confirmation. Reject stale
   requests, expired references and external-home managed approval.
2. Open the same draft in the sidebar and editor. Verify a single delivery,
   keyboard navigation, and unread counts for messages outside the viewport.
3. Use identical questions in two groups. Interrupt before and after claim,
   lose a send response, restart the broker and verify reply routing.
4. Run a one-agent direct conversation and a scheduled meeting with an
   unavailable participant. Verify minutes and the return to ordinary work.
