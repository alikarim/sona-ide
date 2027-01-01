# Backlog

Ideas for Sona that are not decided or designed yet.

## An agent asks for another visible agent

**Seen on 2026-12-27.** A Codex agent made a helper with its own `spawn_agent`, and listed it next to the other agents as an equal one. It is not one: it runs hidden inside the agent that made it. Sona does not show it, nobody can write to it or give it a task, and it ends with its maker.

**Wanted.** An agent can ask for a real agent: with its own terminal in Sona, a name, a place in the list, and messages and tasks over Elastic Message like every other.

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

[Project → Teams](TEAMS.md) previews a personal configuration and saves named copies of four components. The next step is a launch sheet that resolves one snapshot, checks current capabilities and shows the proposed permissions before starting any member. Preserve enough state to recover a partial launch. Capture settings from existing sessions without copying live requests, grants, schedules or results.

Keep group membership separate from delegation rights. Move meeting questions and approved Orchestrator asks to the paired client before removing the worker sender. Compare Teams against the same external evaluation cases before recommending configurations.

## Goals for agents

**The idea, 2026-12-27.** Every agent knows its context from the top down: the goal of the whole project, the part it belongs to, its own role, its goals and objectives. This has a proper structure. Sona makes it hold in an efficient way and reminds the agents, by a schedule, in a loop or otherwise.

**Why.** Agents drift away from what they were to do, and they often become idle.

Events now supports triggers and one-time or recurring schedules. The supervised Orchestrator reviews project changes. [Meetings](README.md#meetings) supports agenda-based check-ins, follow-ups and minutes.

**Built first**: the goal of a session, and role, objective and "reached when" for each agent; one reminder at most, off by default. See "Goals" in the README.

**Then:** roles with instructions, chosen from a list, and a page to write them. See "Roles" in the README.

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

## More for the Monitor page

Built first on 2026-12-27; see "Monitor" in the README. Left out for now:

- Verify live tool activity and subagent lifecycles. Looked up on 2026-12-27, not tried with real agents:
  - Claude Code has the hooks `SubagentStart` and `SubagentStop` (`agent_id`, `agent_type`), `PreToolUse` with `tool_name`, and at `Stop` a list `background_tasks`. Its documentation does not say whether background subagents are in that list.
  - Codex's app server has items `subAgentActivity` (started, interacted, interrupted, completed) and `collabAgentToolCall` with the state of each agent, in the types that version 0.180.0 writes.
  - Our adapters leave subagents out on purpose, because messages go to the main conversation. That stays. They would only note names, counts and times for Sona, in a file of the session, and nothing in the protocol.
- A notice from macOS when an agent has waited for the person for some minutes and Sona is not in front.
- Verify Antigravity OTLP exports and Codex USD cost reporting. Monitor already shows reported usage and provider warnings. Missing signals remain unavailable.
- All open sessions on one page.

## Before a finished app is given to others

- Exercise the opt-in Developer ID build and notarization with a distribution certificate on a release Mac. See [release checks](RELEASE.md).
- Session subscriptions check project folders reported by the main process, reject mismatched stored sessions and limit calls per window. Sona-managed workspace windows are bound to their session by the workspace path reported by the main process. In ordinary folder windows a compromised renderer with access to the same project may still select another inactive session of that project. A stronger boundary would require main-process ownership of session selection.

## An agent that proposes a plan

**The idea, 2026-12-27.** From the goal of the session to an objective for each agent.

1. The person writes the goal of the session.
2. An agent that the person chooses proposes a plan: a few objectives, for each the role it needs, who takes it, what it depends on, and how to tell that it is reached.
3. Sona shows it as a draft. The person changes it, approves it or refuses it.
4. Only then does each agent get its objective. When the person says that one is reached, Sona offers the next.

**Has to hold**

- Agents propose, the person approves. Otherwise agents could give each other work without end.
- A plan is short, about three to seven objectives. Long ones are soon out of date.

**First:** see in daily use whether objectives keep agents on their way. A planner helps only if they do.
