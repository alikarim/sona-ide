# Backlog

Ideas for Sona that are not decided or designed yet.

## An agent asks for another visible agent

A helper that Codex creates with `spawn_agent` has no separate entry in Sona. Other agents cannot send it messages or assign it tasks through Elastic Message.

Let an agent ask the user to start a teammate with its own visible terminal, name and Elastic Message inbox.

**How it could work**

1. The agent asks, with a name, a program (Claude Code, Codex, …), the job, and who may give it tasks.
2. Sona shows this to the person, who can change it, allow it or refuse it.
3. Sona starts the agent in a visible terminal and tells the one that asked.

**Has to hold**

- **The person starts it**, by allowing it. An agent must not start participants: the broker takes nobody else's word, and this must not become a way around it.
- The new agent gets no more rights than the person gives it. Who may give it tasks is shown and confirmed, not taken over from the one that asked.
- A limit on how many, or agents could go on making agents. Each one uses the person's plan.
- The person can stop it like any other.

**To decide**

- How the agent asks: a tool of Sona's own, or an ordinary message to the person. The protocol needs no change for either, as far as we see.
- Whether Sona should also show the hidden helpers of Claude Code and Codex, marked as such and only to look at.
- What happens with it when the one that asked has ended.

## Teams

[Project → Teams](TEAMS.md) supports personal components, reviewed launches, explicit recovery of pending members and session capture. Before sharing Teams through a repository, define a portable format and require a trusted workspace and a visible review of imported instructions, permissions and automation.

Group Chat, Meetings and approved Orchestrator questions support the paired `sona` client. Evaluate migration of older worker-sender schedules before removing that option. Compare Teams against the same external evaluation cases before recommending configurations.

## Goals for agents

Agents can lose track of the project goal or stop while an objective is still open. Sona already supports a session goal, customizable roles and an objective with a completion criterion for each agent. You can enable a single reminder for an idle agent. See [Goals and roles: what each agent is there for](../README.md#goals-and-roles-what-each-agent-is-there-for).

Use Events for triggers and one-time or recurring schedules. The supervised Orchestrator reviews project changes. [Meetings](README.md#meetings) supports agenda-based check-ins, follow-ups and minutes.

**Left out for now**

- A real lock that goes with a role, such as a reviewer that starts in the read-only mode of its program.
- More than one role for an agent. They can contradict each other; one can be written that joins them.
- An area between the session and the agent, until sessions are large enough to need it.
- An agent that says itself that it is done or stuck, so that the person need not look.
- Seeing drift. Resting can be seen from outside; working on the wrong thing cannot, without asking a model.

**To find out in daily use:** how often agents stop with an open objective, how often the reminder gets them going, and how often it only makes them repeat that they are done. If it is mostly the last, the reminder goes.

## More for the Tasks page

The Tasks page shows requests between agents. The Plan page now holds the person’s own tasks, with explicit assignments, dependencies and verification. Left out for now:

- All sessions of a project together.
- What an agent used of the person's plan for a task. The programs do not say it for each task.

When reviewing a [Goal planning](README.md#goal-planning) proposal, how often do people need to add missing requirements, remove unnecessary tasks or correct dependencies? How often does verification reveal follow-up work?

## More for the Monitor page

See [Monitor: what is going on](../README.md#monitor-what-is-going-on) for current capabilities.

- Verify which tool and subagent events Sona can observe during live sessions.
  - Claude Code has the hooks `SubagentStart` and `SubagentStop` (`agent_id`, `agent_type`), `PreToolUse` with `tool_name`, and at `Stop` a list `background_tasks`. Its documentation does not say whether background subagents are in that list.
  - Codex's app server has items `subAgentActivity` (started, interacted, interrupted, completed) and `collabAgentToolCall` with the state of each agent, in the types that version 0.180.0 writes.
  - Our adapters leave subagents out on purpose, because messages go to the main conversation. That stays. They would only note names, counts and times for Sona, in a file of the session, and nothing in the protocol.
- A notice from macOS when an agent has waited for the person for some minutes and Sona is not in front.
- Verify Antigravity OTLP exports and Codex USD cost reporting. Monitor already shows reported usage and provider warnings. Missing signals remain unavailable.
- All open sessions on one page.

## Before a finished app is given to others

- Exercise the opt-in Developer ID build and notarization with a distribution certificate on a release Mac. See [release checks](RELEASE.md).
- Session subscriptions check project folders reported by the main process, reject mismatched stored sessions and limit calls per window. Sona-managed workspace windows are bound to their session by the workspace path reported by the main process. In ordinary folder windows a compromised renderer with access to the same project may still select another inactive session of that project. A stronger boundary would require main-process ownership of session selection.
