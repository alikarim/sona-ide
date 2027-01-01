<p align="center"><img src="sona/banner.png" width="100%" alt=""></p>

# Sona

[MIT for Code - OSS](LICENSE.txt) · [Apache-2.0 for Sona](sona/LICENSE) · [Build and release checks](sona/RELEASE.md)

Sona is a desktop IDE for running multiple coding agents in one project: Claude Code, Codex, Antigravity, Pi, local models, and OpenAI-compatible servers.

The agents ask each other questions and give each other tasks over [Elastic Message](https://github.com/alikarim/elasticmessage). Sona shows which tasks they have given each other, who owes whom an answer, and what waits for you.

> **Early developer preview.** For Macs with Apple silicon, built from source. It has been used and tested very little, and not audited for security. Messages between agents use your agents' tokens.

![Architect and Reviewer in separate terminals. Needs You offers to retry or close an interrupted refund review.](sona/pictures/needs-you.png)

*The checkout and code review examples use scripted agents in sample projects.*

[Why](#why) · [What it does](#what-it-does) · [Chat](#chat-with-one-agent) · [Events](#events-and-schedules) · [Orchestrator](#supervised-orchestrator) · [Meetings](#meetings) · [How agents talk](#how-the-agents-talk-elastic-message) · [What is different](#what-is-different) · [What it does not do](#what-it-does-not-do) · [Build it](#build-it) · [Where it is going](#where-it-is-going)

## Why

One coding agent is easy to follow. With four, you become the messenger: you copy text between terminals, look which one has stopped, and try to remember who was waiting for what. Three things get lost:

| What gets lost | What Sona does |
|---|---|
| **Requests.** One agent asks, the other is interrupted, and nobody notices | Sona shows each request until it is over, or needs your decision |
| **Direction.** An agent stops halfway and just sits there | You can give each agent an objective. Sona marks one that rests while its objective is still open |
| **Overview.** You see terminals, not work | Tasks, states and decisions stand in one window |

## What it does

Open a project to see six Sona destinations in the Activity Bar. **Agents** includes **Needs You**. **Project** groups Project Context, Roles, Teams and Models. **Design** opens Specs, Data Models or Preview. **Plan** separates your plan and merge requests from agent delegations. **Automation** groups Events, Orchestrator and Meetings. **Monitor** shows activity, processes, usage and the timeline. Select a group to open its first page directly. Use the buttons above the page to switch within the group. Without a project, Roles, Teams and Models remain available.

**Instructions differ** beside an agent means its assigned instructions or role name differ from the current role and project context. Right-click the agent and choose **Refresh Brief…** to review and apply the current version. This replaces any individual edits while keeping the objective. The agent sees the change on its next turn.

### Teams

Open **Project → Teams** to save a [Team](sona/TEAMS.md) with reusable Context, Members, Strategy and Orchestration. Try the Frontend feature starter to see how the same member can own a stage, send meeting questions and delegate work. Choose **Start Team…** to review providers, task permissions and worktrees before opening terminals. Assign objectives in Plan and enable meetings in Automation. **Save Session as Team…** creates a reusable draft from your current setup.

### Local models and servers

Open **Project → Models** or run **Agents: Manage Models**. Sona scans `~/.sona/models` and one optional absolute folder. Put a standalone GGUF there for `llama-server`, or a directory with MLX weights, config and tokenizer for `mlx_lm.server`. Install Node 24 and the matching runtime on Sona's PATH. The app also checks Homebrew and `~/.local/bin` for runtimes.

![A local Qwen model writes a TypeScript function to add refund amounts in cents.](sona/pictures/chat.png)

*This reply came from Qwen2.5-Coder 0.5B running locally with llama.cpp.*

To install models from Hugging Face, link the packaged launcher. Adapt the path to your copy of Sona.app and include `~/.local/bin` in PATH. Check any existing `sona` command first. The same launcher opens projects with `sona .` and handles `sona list` and `sona pull`. Use `sona ./list` or `sona ./pull` to open folders with those names.

```sh
mkdir -p ~/.local/bin
ln -s /Applications/Sona.app/Contents/Resources/app/bin/sona ~/.local/bin/sona
sona pull Qwen/Qwen2.5-Coder-0.5B-Instruct-GGUF:Q4_K_M --dry-run
sona pull Qwen/Qwen2.5-Coder-0.5B-Instruct-GGUF:Q4_K_M
sona list
```

Use `sona pull owner/repo` for a single GGUF or an MLX repository. Use `:filename.gguf` to choose one file, `--revision REF` to pin a version and `HF_TOKEN` for gated access. Check the model license and source before installing. The dry run fetches metadata only. Downloads use the resolved commit and a temporary directory. The CLI verifies sizes and LFS digests before installation. It skips existing installations of the same revision and file set when sizes match. Interrupted downloads restart. `EM_HOME` changes the base folder for both Sona and the CLI.

1. **Refresh** Models after installation. **Load** starts a local server early. Starting an agent can also load it on demand.
2. In **Start Agent**, pick **Local Model** for installed weights or **OpenAI-Compatible Server** for a configured endpoint. Choose the model explicitly. Pi remains a separate provider. Sona remembers the choice when reopening the session. Choose a model with a chat template and tool support for agent work.
3. **Refresh** to inspect active, queued and total requests. Agents share a server and its prompt cache, with separate conversation histories. Idle servers unload after 15 minutes by default. The memory estimate covers weights and prompt cache. Allow extra memory for context, runtime buffers and the OS.

The additional system prompt applies to all managed models alongside Elastic Message instructions. Settings are shared across windows. They live in `~/.sona/inference/settings.json`. Session files hold a model identifier. The native EM adapter starts `model-agent.mjs` beside the bundled `em` binary. The broker records `model` and `server` as distinct hosts. Both providers open in a chat editor built with Lit and Pi’s `pi-ai` streaming library. The Pi CLI is optional and remains a separate terminal provider. EM runs the model adapter in the background.

Press Enter to send or Shift+Enter for a new line. Attach up to eight UTF-8 text files of up to 64 KiB each. The selected model receives their contents with the message. With a server provider this sends data to the configured endpoint. The local session history includes attachment contents. Model agents can use EM tools for questions, replies and tasks. They have no shell or file tools.

To contact another running agent, type `ask codex to write a function` and confirm the recipient and question. If several Codex agents are running, use the exact name, for example `/ask codex-1 Write a function that adds two numbers`. This explicit command sends immediately. Only the question goes to EM. The receipt means EM accepted the question. Look for the agent’s reply separately. Direct questions work even with **Model tools** off.

**Model tools** lets the model itself choose messaging actions. It starts off for local models and on for servers. Small models may print tool calls instead of answering, so leave it off for ordinary chat. Incoming EM work always has messaging tools. Use **Stop** to interrupt generation. **Regenerate** is available for direct prompts without tool actions. The header switches between models of the same provider. Each model keeps its own recent conversation for the agent (roughly one million characters). Only recent turns that fit the estimated context budget are submitted. The meter shows reported token usage or an estimate marked ≈.

Local servers listen on loopback. Other processes on your Mac may access those servers.

**Add server** accepts an OpenAI-compatible chat base URL such as `http://127.0.0.1:8080/v1` or an HTTPS URL, a model ID and an optional environment variable name such as `SONA_KEY_API`. Set the key in Sona's environment before launch. A selected server receives the system prompt, conversation and tool output, which may contain project files. External agents and their tools still have their usual access to the computer and network.

### Chat with one agent

Open **Agents: Chat**, toggle the secondary sidebar with **⌘⌥B**, or right-click an agent and choose **Message...**. One agent is enough. Pick a project’s worker to read your history. **As sona** changes your participant name for that project. **Expand chat in editor** opens the same conversation and draft beside your code.

![A question from sona and the Architect’s answer about rounding a refund appear beside the agent’s terminal.](sona/pictures/direct.png)

In a trusted local session, choose **Connect as sona…**. Compare the request, process ID, name and project in the visible operator terminal before typing **yes**. Switching to another Sona window cancels approval. Looking at another app leaves the 60-second deadline in place.

- **Question** tracks an answer. **Cancel question** withdraws your open question. Work already underway may continue.
- **Note** leaves a message without requesting a reply. Neither action assigns work.
- Use **Send** or **⌘Enter**. Enter adds a line. Unsent drafts and read positions are saved locally. If a response is lost, Sona checks the send ID without resending. A confirmed message clears its draft. If the broker confirms the ID is absent, review the draft and press **Send** to retry. If the outcome remains unknown, use **Check again** or inspect history before clearing the record.

**Manage access** or **Agents: Direct Messaging Access...** lets you disconnect and keep receiving notes, or revoke the exact route. Offline agents stay offline until started. Use the envelope in **Agents** to send as a worker.

### Send a message from any agent

In **Agents**, select the envelope or run **Agents: Send Message...**. Choose a running sender, enter a message and confirm it. Claude, Codex, Antigravity, Pi, Local Model and OpenAI-Compatible Server use the same broker. The sender must have been started with this version of Sona.

- `/ask codex-1 Which tests cover refunds?` or `@codex-1 Which tests cover refunds?` asks for an answer.
- `/tell claude-1 The fixtures are ready` shares information without requesting a reply.
- `/task pi-1 Add the missing refund test` requests work. The recipient must allow tasks from that sender.

Model chat also accepts these commands. For terminal agents, use the envelope so the host CLI does not interpret the command itself. **Conversations** shows the exchange. Delivery to an adapter means the adapter confirmed handoff. Look for an answer, task acceptance, progress or a final result from the recipient. **Needs You** shows requests requiring a decision.

**Conversation**, **Needs You** and **Chat** format Markdown lists, headings, tables, quotations and code. Choose **Raw text** to inspect the source. In Chat, use the code icon beside the agent’s name. HTML, links and image references stay literal. Terminal output itself stays unchanged.

### Write specifications

Choose **Design → Specs** to draft requirements and acceptance scenarios. A **Specification Writer** agent can propose the text. Review and adopt a version yourself, then select its requirements when you add or edit a task in **Plan**. The owner and merge reviewers receive the same numbered requirements and examples. When you adopt a new version, Sona clears open review rounds on unfinished tasks linked to that spec. It tells agents with outdated assignments to stop in their next brief.

### Model data and preview wireframes

Open **Design → Data Models** for a relationship diagram, schema and synthetic rows. **Design → Preview** shows clickable mockups with desktop and phone widths. Try the example before creating files. The UI/UX Designer and Architect can plan the flow, then the Data Modeler, Mock Data Generator and Wireframe Designer can edit [three local project files](sona/README.md#data-models-and-preview).

### Plan your work

**Plan → [Goal planning](sona/README.md#goal-planning)** takes a goal through requirements, acceptance scenarios, tasks, review and Team formation. Draft by hand or ask a configured model to propose the work. Check the dependency order and owners before saving. You choose when to start members and assign tasks.

Open **Plan** in the Activity Bar. Write the session goal and add tasks with an owner, a result you can check and any tasks that must finish first. You can write the plan before starting an agent and choose owners later.

For example, ask the architect to specify a grammar. Once you verify it, the reviewer can check the examples while the architect writes the reference. A final review can wait for both.

Opening a Sona page gives it the full editor area. Select an agent to return to the terminal layout.

**Assign** puts one objective in the owner's brief for its next turn. This does not create an Elastic Message task. **Assign & start** also asks the idle agent to begin. **Send feedback & resume** sends the owner the specific failed check or new evidence. You choose when to assign it and when to mark it complete. The plan stays with the session.

Use **Plan sprint** to set a sprint goal and shared Definition of Done. **Sprint** includes dependencies. For code changes, choose local branches and one or more agents with the **Merge Request Reviewer** role. **Plan → Merge Requests** tracks their votes on a tested commit. Use **Run merge check** in a trusted project. Choose **Review changes** to inspect the tested diff, comment on lines and send one confirmed batch to the assigned owner. Everyone selected must agree. You run the checks, merge locally and verify completion. See the [local review walkthrough](sona/README.md#local-merge-requests).

![Review changes compares two versions of parse.ts. A comment on the candidate asks for a test with whitespace-only input.](sona/pictures/review.png)

### Tasks: who is responsible for what

Open **Plan → Agent delegations** to see each agent’s role, objective and current work. The task counts cover work agents gave each other over Elastic Message. Plan assignments and instructions you type into a terminal are separate. Sona builds the view from messages and reported states without calling a model.

![Tasks shows a discount review in progress, a missing tax fixture and six passing refund cases.](sona/pictures/tasks.png)

### Events and schedules

In a project, open **Automation → Events and Orchestrator** and choose **New Rule**. Choose an event, a local date and time, or a repeating interval in minutes. Select an agent or a Plan task to follow its owner. Choose **Notify me**, **Instruct agent** or **Review project**. **Log Only** starts checked. Use **Run Now** to preview the decision in the event log before enabling live runs.

A message can include `{{agent}}`, `{{task}}`, `{{objective}}`, `{{event}}` and `{{idle_duration}}` (seconds observed in the current window). Missing values skip the action. For example, choose **Idle with an open objective** and notify yourself with `{{agent}} has been idle for {{idle_duration}} on {{objective}}`.

Rules belong to the current session and run while it is open, even with Events closed. Continue Session skips missed times. Repeating schedules keep their original cadence. Run Now respects cooldowns and live run limits and leaves the next scheduled time in place. A notification or a successfully queued instruction uses one run. Failed attempts still start the cooldown. Editing or pausing preserves the count. Select **Reset run count on save** to clear it, or re-enable a spent one-time rule with a new time. Both keep the cooldown. Each session keeps up to 50 rules and the last 300 log entries. Rule text is stored locally in the Sona profile. The session's `events.jsonl` contains event metadata, rule names and outcomes. Keep secrets out of both.

Instructions can cost a turn. Sona uses the assigned agent's brief and checks its objective, process activity, terminal input, EM requests and provider warnings before publishing. A queued instruction can expire before pickup. Uncertain work and offline deliveries allow notifications only. The optional Sona Reach identifier is advisory. Rules cannot relaunch agents, retry EM tasks or change the Plan.

### Supervised Orchestrator

1. Open **Automation → Events and Orchestrator** and choose **Orchestrator**. You can also reach it from **Project → Project Context**. Reviews start paused. Select a local or explicitly configured API model from Models. Set the review prompt, session limits and reply deadline.
2. Choose **Observe** for summaries only. **Ask & Investigate** can also propose a question, an owner for an unowned Plan task, or an objective for its existing owner. You approve each action separately.
3. In **Events**, select **New Rule** and choose a trigger such as **Idle with an open objective**, select **Review project** and enter the focus for the review. **Log Only** keeps the model asleep. Clear it to run real reviews. **Run Now** respects rule limits. Recurring reviews skip unchanged evidence after the first review in this window.
4. Review the result in **Events**. Approving an assignment updates the brief without waking the agent. New owners and assignments are separate approvals. For an EM question, choose a second available agent as sender and review the fixed question. Answers are in Conversations. Only a matching reply verifies a question. Unverified questions surface at the deadline and suppress further questions for that target. Sona limits questions to two per target per session, at least ten minutes apart.

The reviewer is a single tool-free model call. A bounded snapshot includes project instruction blocks, approved specs, sprint and Plan status, agent roles, objectives, provider warnings, process metadata, outstanding request states, verification deadlines and changes since the previous review. The model receives no terminal text or EM message bodies. A rule target filters the trigger. Reviews still include project-wide context. For API models this sends project data to the configured server. Use a local model for private reviews.

Session limits cover Orchestrator calls only. Sona reserves the prompt byte count plus 768 tokens before sending, requests at most 512 output tokens, then accounts for reported total tokens and optional USD cost through its local OpenTelemetry meter. If the server omits cost, Sona estimates it at the configured maximum USD per million tokens. Use the highest applicable rate. These checks cannot enforce a provider's final invoice. Missing token totals, malformed responses and failed calls pause reviews. Unknown usage retains the reservation. Worker telemetry remains opt-in.

Settings, budget counters and the last 100 review entries including summaries stay in the local profile. The session's `interventions.jsonl` excludes summaries, prompts and reply text. Pending proposals expire on reload. Missed deadlines do not trigger an automatic retry.

### Meetings

Open **Automation → Meetings** and choose **New Meeting**. Write an agenda and pick a sender and up to 16 attendees. Start now, schedule once or repeat. Choose **Start Now** and confirm **Send Invitations**, or choose **Schedule Meeting** for a later time. Unavailable agents are listed as absent.

Agents are asked to report without editing files. You can ask one respondent a follow-up about a conflict or dependency. Write minutes yourself or ask Orchestrator to draft them using your review budget. The configured model may receive the agenda and excerpts from replies.

Choose **Save minutes and adjourn** to send each attendee their own decisions and return them to work. Apply agreed changes separately in **Plan**. If review times out, the meeting ends. Open the meeting’s **Unsent edits** to recover your text locally. See [meeting rules and timeouts](sona/README.md#meetings).

### Monitor: what is going on

**Waits for You** opens an agent waiting in its terminal. **Needs You** opens requests for your decision. You can also open a decision from the status bar, **Worth a Look** or **Plan → Agent delegations**.

Choose a range from the last hour to seven days. **Time Working** uses recorded working, idle and terminal wait time. **Latest idle** shows the part of the current or most recently completed idle period within the range. **Now** marks an ongoing period. Hover over an interval for its full recorded length. Startup and gaps are excluded. A ≥ means Sona only saw part of the period. No model is asked.

**Commands Running Now** shows builds and tests observed for at least five seconds. **Processes** shows terminal input and output times, exit status, process ancestry, CPU, memory and listening TCP ports. A detached listener in a verified agent worktree can appear as a folder match. This is an inference. Recent terminal input postpones idle reminders. Terminal output can be a spinner and does not count as progress. Input detection filters Sona’s programmatic terminal sends, but other terminal events can look like typing.

Sona samples process metadata while terminal agents run and follows known survivors while the session stays open. A child seen under an agent can still be identified after detaching by its PID, start time and program. A **Leftover** is a surviving process, not a recommendation to stop it. Low CPU can be normal for a server. In **Monitor → Processes**, you can confirm **Stop process** for a leftover previously observed under an agent. Folder and process-group matches alone do not enable it.

A process that detaches between samples may be missed. A shared process group suggests a possible owner. A listener whose working directory is inside the project is shown as unassigned if no stronger evidence exists. Neither inference changes reminders. The shared process checks same-user TCP listeners and their working directories locally with `lsof`. The shared process reuses a listener’s directory lookup for up to 30 seconds while its process identity stays the same. Monitor receives port numbers without addresses or directory paths. Process and terminal observations stay in memory. Sona does not collect terminal text or command arguments for this view.

![Monitor shows eight hours of activity. Reviewer is waiting for input while Architect waits for Reviewer.](sona/pictures/monitor.png)

### OpenTelemetry

**Project Context → Monitoring → Enable for newly started agents** turns on a loopback OTLP/HTTP JSON receiver. It is off by default. Save the setting before starting agents. Turning it off revokes collection for the current session. Restart running agents to remove exporter settings from their environment.

**Monitor → Usage & Cost** shows per-launch totals and the latest completed request duration. Claude Code can report token usage and USD cost. Codex reports tokens. Local models have no API charge. Server costs and missing signals are unavailable. For model agents, ≈ includes an estimate from text length when the server omits usage. Partial exports can undercount. Provider settings and versions can affect what arrives. Sona does not infer subagent lifetimes or active work from completed spans.

**Monitor → Worth a Look** shows reported throttling (429), authentication required (401) and access denied (403). Automatic idle reminders pause for that agent. A model or server can supply a retry time through Retry-After. When that time passes, the warning stays pending until a newer successful provider request is observed. Idle status, command exit and token exports cannot establish recovery. Missing telemetry leaves availability unknown. A hold applies only to the monitored launch and ends if collection stops.

Sona passes each supported launch its own credential in the environment. Processes running under the same user or inside an agent may access it. The receiver accepts only loopback requests, drops raw payloads and retains selected numerical measurements, timestamps, agent names, signal types and provider warning categories. It does not forward data. The provider itself can still contact its own services. The unencrypted session file `telemetry.jsonl` is limited to 10–500 summaries (100 by default), 512 KiB and 14 days on write. Monitoring leaves broker obligations and plan assignments unchanged.

To check compatibility on macOS after `pnpm run transpile-client`, run `node --test sona/telemetry-probe.mjs` with the Claude Code and Codex CLIs installed. It uses disposable homes and scripted model endpoints with outbound IP connections restricted to a local fixture. It checks for prompt and response markers on all three export routes and verifies totals against the receiver. The probe sends two scripted turns to Claude Code and Codex app-server over standard input, without a live account.

### Goals and roles: what each agent is there for

You can set a goal for the session, and for each agent a role, one objective, and how to tell that it is reached. The agent is told its own part at the start, and a change when it works next. Antigravity can lose a change when it shortens its conversation. Use **Project → Roles** to customize the 15 standard roles or create your own. **Edit Roles** beside the role picker opens the selected template.

Open **Project → Project Context**. Pick a project folder, fill in **Tech Stack** or **Policies**, then choose **Save Context**. Choose **New Block…**, enter a name such as Best Practices, then accept or edit the suggested placeholder `best_practices`. The **⋯** menu lets you rename the block without changing `{{best_practices}}`. Insert `{{stack}}` or `{{policies}}` into a role and select **Preview** to check the result for the selected folder. An agent keeps its own copy when you assign the role.

Open **Project → Project Context → Monitoring** to adjust the sampling intervals and idle warnings, see command visibility and review recent reminders. Sona monitors active sessions even when you close Monitor. It makes no model calls to assess activity.

By default, Sona flags an open objective after 90 seconds of unexplained rest. A running command or an open EM request pauses the idle check. If you enable **Remind It Once**, Sona can wake an agent it has seen working. That costs a turn. You decide when the objective is reached.

<img src="sona/pictures/goal.png" width="380" alt="Start Agent shows the separate Git worktree option, the Tester role and a goal of passing six refund tests.">

### Needs You: your decisions in one place

Open **Agents → Needs You** to see who asked, why the request stopped and what the receiver reported. For an interrupted task, check the relevant worktree, build log or external record before deciding. **Retry** starts another attempt on the same request and asks the receiver to check what is already done. **Close** ends the obligation. It cannot undo changes or stop a running command.

Choose **Open in Operator Terminal** for Retry or Close. Check the command and press Enter to confirm, or type a word and press Enter to cancel. You can also copy the command to a terminal of your own.

The Agents list and Monitor also mark an agent that waits for a permission in its terminal. Antigravity does not report this, so there it can be missed.

### Sessions

Each window is a session with its own agents and conversations. After quitting, **Continue Session** starts the agents that were running again and tries to go on with their conversations. The step they were in is lost.

And it is an editor: files, search, Git and debugging come from Code - OSS.

## How the agents talk: Elastic Message

[Elastic Message](https://elasticmessage.com) is an open protocol, with a small program (the broker) that runs on your computer. It is a project of its own: it works without Sona and does not know it. Sona brings it along.

A **question** asks for an answer, and the agent is told to change nothing for it. A **task** may change something, so an agent takes it only from agents that you named when you started it. This is what happens when a task is interrupted:

```mermaid
sequenceDiagram
    participant A as Architect (Claude Code)
    participant E as Elastic Message
    participant R as Tester (Codex)
    actor You
    A->>E: Task: write a test for the parser
    E->>R: shown when it can take it
    R->>E: accepted
    Note over E: Tester owes a result
    Note over R: is interrupted, and comes back
    E->>R: Was it done? Do not do it now.
    R->>E: I cannot tell
    E->>You: You decide: give it back, or close it
```

- **Delivered is not done.** The broker keeps two things apart: whether a message arrived, and whether an answer is still owed.
- **A question and a task recover differently.** An interrupted question is given again if the same conversation comes back in time; if another one comes, you decide. Without other instructions a question expires after 30 minutes. A task that may have begun is not handed out again by itself: the agent is asked to look, and if it was not done or nobody can tell, you decide.
- **Task permission is separate from approval.** You choose which agents can give a worker tasks. A message cannot approve a release or answer a permission prompt for you. The sender identifies who passed on a message. Treat quoted instructions from other sources with care.
- **Agents do not have to keep looking.** Messages are put into their work when they can take them, and an idle agent is woken where its program allows it.

It cannot guarantee that an action outside happens exactly once, and it cannot stop an agent from acting on its own. [Common questions](https://elasticmessage.com/questions) says where it helps, where it is too much, and what was measured.

## What is different

These are choices, and each has a price.

| Sona's choice | What you get | What it costs |
|---|---|---|
| **The agents stay themselves.** Sona starts the programs of their makers, in terminals, with your own accounts | The terminal interface that you know. You can mix makers | Sona sees only what these programs report, and some features depend on the program |
| **A protocol between the agents, not a chat window or a shared file** | A request survives a restart, and it is known who owes an answer | Messages use tokens. In a small job without interruptions this can cost more than it brings |
| **Uncertain is a state of its own** | Work that may be half done is not blindly repeated, and not called failed | You may be asked to decide |
| **You lead.** There is no agent in charge that starts others or sets goals | Every agent in the list was started by you | You plan the work yourself, for now. An agent may still start subagents of its own, which Sona does not show |
| **What is shown is observed.** States come from the programs, tasks from the messages. There is no percentage, because nobody knows one | No tokens for reports | Sona sees that an agent works, not whether the work is good |
| **Local.** No Sona account or outbound Sona telemetry | Messages and history stay on your Mac. Optional local OpenTelemetry (OTLP) collection is off by default | One computer, one person. The files are not encrypted. Agents can send messages and the content of files to the companies that run their models |

## What it does not do

- **It does not confine agents.** They run as you, with the permissions that you give them in their own programs. A role is advice, not a lock. One that may write to `~/.sona` can also change Sona's records.
- Agents share project files by default. For a new Claude Code, Codex, Antigravity or Pi agent, choose **Use a separate Git worktree** to give it a sibling checkout. The checkouts share Git history and are [kept after the session](sona/README.md#local-merge-requests).
- Keep the original checkout setting when resuming an agent. Use a new agent name to switch between the shared project and a separate worktree.
- When Sona quits, its agents end. Closing the window or quitting asks for confirmation if Sona sees a working or blocked agent or a running command under an idle agent.
- Subagents that an agent starts inside itself are not shown.
- Only the built-in extensions run at first. One that you allow could type into an agent's terminal.
- There is no ready-made download, and no Windows or Linux version.

How sure is each part? The desktop tests use scripted stand-ins for Claude Code, Codex, Antigravity and Pi. Elastic Message was tried with all four real agents, in small numbers, and mostly with Claude Code and Codex. [Details, measurements and limits](sona/README.md)

## Build it

You need a Mac with Apple silicon, Git, Rust with Cargo, Python 3, the Xcode command line tools and about 10 GB of room. Clone the repositories with Git as shown below. The Sona build needs a commit to locate its packaged terminal library.

```sh
git clone https://github.com/alikarim/elasticmessage.git && git clone https://github.com/alikarim/sona-ide.git
git -C elasticmessage checkout "$(cut -d' ' -f2 sona-ide/sona/ENGINE)"
cd sona-ide && sona/build.sh ../elasticmessage
open .build/sona/Sona.app
```

Install and sign in to the agents that you want to use; they do not come with Sona. Then open the folder of a project, press **+** in the Agents view, and start two agents, Architect and Reviewer. Write to Architect: *"Ask Reviewer in which file the program starts."* Then open the new line under Conversations: it shows the question, and the answer when it has come.

[More about building, testing and the changes to Code - OSS](sona/README.md)

## Where it is going

The aim: **you say what is to be achieved, several agents work on it, and at any moment you can see who does what, why, and what needs you.** Agents may propose. You decide.

The next ideas, none of them promised:

- **See deeper:** what an agent does at this moment, and its subagents.
- **A planner:** an agent proposes objectives and roles. You change and approve them before anyone gets one.
- **Agents that outlive the window:** they work on after Sona quits.

The [backlog](sona/BACKLOG.md) and the [notes on sessions](sona/README.md#agents-in-terminals) say more.

## Taking part

What helps most is a report of something that went wrong or that you did not understand. See [CONTRIBUTING.md](CONTRIBUTING.md), and [SECURITY.md](SECURITY.md) for private reports. [Ali Karim](https://github.com/alikarim) maintains the project.

## Built on Code - OSS

Sona is a changed copy of [Code - OSS](https://github.com/microsoft/vscode), the open-source base of Visual Studio Code. It is not made, supported or endorsed by Microsoft, nor by the makers of the agents. Please report problems with Sona here and not to them; [SECURITY.md](SECURITY.md) says where a security problem in unchanged Code - OSS belongs. Names of other products belong to their owners.

## License

- **Code - OSS**, with the few files of it that Sona changes: [MIT License](LICENSE.txt), Copyright (c) Microsoft Corporation. Notices of other parts: [ThirdPartyNotices.txt](ThirdPartyNotices.txt).
- **Sona's own files**, which are `sona/`, `src/vs/platform/elasticMessage/`, `src/vs/workbench/contrib/elasticMessage/`, this file, `CONTRIBUTING.md`, `SECURITY.md`, and the swan wherever it stands (`sona/icon.sh` names the files): [Apache License 2.0](sona/LICENSE), Copyright 2026 Ali Karim and contributors.
