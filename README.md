<p align="center"><img src="sona/icon.png" width="112" alt="Sona's icon: a white swan with a crown on black"></p>

# Sona

Sona is a desktop IDE for running several coding agents in one project: Claude Code, Codex, Antigravity and Pi. Each runs in its own terminal, with the program and the account that you already have.

The agents ask each other questions and give each other tasks over [Elastic Message](https://github.com/alikarim/elasticmessage). Sona shows which tasks they have given each other, who owes whom an answer, and what waits for you.

> **Early developer preview.** For Macs with Apple silicon, built from source. It has been used and tested very little, and not audited for security. Messages between agents use your agents' tokens.

![Two agents in their terminals. Below them, an interrupted task with commands to retry or close it.](sona/pictures/needs-you.png)

*The agents in all pictures here are scripted stand-ins, and their work is made up.*

[Why](#why) · [What it does](#what-it-does) · [How agents talk](#how-the-agents-talk-elastic-message) · [What is different](#what-is-different) · [What it does not do](#what-it-does-not-do) · [Build it](#build-it) · [Where it is going](#where-it-is-going)

## Why

One coding agent is easy to follow. With four, you become the messenger: you copy text between terminals, look which one has stopped, and try to remember who was waiting for what. Three things get lost:

| What gets lost | What Sona does |
|---|---|
| **Requests.** One agent asks, the other is interrupted, and nobody notices | Sona shows each request until it is over, or needs your decision |
| **Direction.** An agent stops halfway and just sits there | You can give each agent an objective. Sona marks one that rests while its objective is still open |
| **Overview.** You see terminals, not work | Tasks, states and decisions stand in one window |

## What it does

### Write specifications

Choose **Specs** (the book icon) to draft requirements and acceptance scenarios. A **Specification Writer** agent can propose the text. Review and adopt a version yourself, then select its requirements when you add or edit a task in **Plan**. The owner and merge reviewers receive the same numbered requirements and examples.

### Model data and preview wireframes

Open **Data Models** for a relationship diagram, schema and synthetic rows. **Preview** shows clickable mockups with desktop and phone widths. Try the example before creating files. The UI/UX Designer and Architect can plan the flow, then the Data Modeler, Mock Data Generator and Wireframe Designer can edit [three local project files](sona/README.md#data-models-and-preview).

### Plan your work

Open **Plan** in the Activity Bar. Write the session goal and add tasks with an owner, a result you can check and any tasks that must finish first. You can write the plan before starting an agent and choose owners later.

For example, ask the architect to specify a grammar. Once you verify it, the reviewer can check the examples while the architect writes the reference. A final review can wait for both.

Opening a Sona page gives it the full editor area. Select an agent to return to the terminal layout.

**Assign** puts one objective in the owner's brief for its next turn. **Assign & start** also asks the idle agent to begin. **Send feedback & resume** sends the owner the specific failed check or new evidence. You choose when to assign it and when to mark it complete. The plan stays with the session.

Use **Plan sprint** to set a sprint goal and shared Definition of Done. **Sprint** includes dependencies. For code changes, choose local branches and one or more agents with the **Merge Request Reviewer** role. **Plan → Merge Requests** tracks their votes on a tested commit. Everyone selected must agree. You run the checks, merge locally and verify completion. See the [local review walkthrough](sona/README.md#local-merge-requests).

### Tasks: who is responsible for what

Each agent with its role, its objective, and one of its open tasks if it has any. The tasks that agents gave each other over Elastic Message, as waiting, in progress, needing you, or finished, and how that went over time. The page is made from their messages and the states that their programs report, without asking a model. What you type into a terminal yourself is not a task here.

<img src="sona/pictures/tasks.png" width="720" alt="The Tasks page: one task in progress, one failed with its reason, one done, and a chart of the tasks done per day">

### Monitor: what is going on

Who works, who rests, and who has been waiting for you, now and over the last hour up to 7 days. **Worth a Look** names what is stuck. No model is asked. States are recorded while the window is open.

While the page can be seen, **Commands Running Now** shows builds and tests that an agent started and that have run for 5 seconds or more, also after its turn has ended. One that has detached itself from its agent can be missed. This part was tried with Claude Code and Codex only.

<img src="sona/pictures/monitor.png" width="720" alt="The Monitor page: for each agent a strip of the last 8 hours that shows when it worked, rested or waited for the person">

### Goals and roles: what each agent is there for

You can set a goal for the session, and for each agent a role, one objective, and how to tell that it is reached. The agent is told its own part at the start, and a change when it works next. Antigravity can lose a change when it shortens its conversation. Sona includes 15 standard roles. You can also write your own.

Sona cannot see whether a goal is reached: that you say. If an agent has rested for 90 seconds with its objective open, and no open request involves it, the list says so. If you want, one that had begun to work is then reminded once, which costs a turn.

<img src="sona/pictures/goal.png" width="380" alt="The form that starts an agent: provider, name, goal of the session, role with its instructions, objective, and when it is reached">

### Needs You: your decisions in one place

Requests that were interrupted, could not be delivered or were not answered in time, with what is known: who asked, why it stopped, and what the agent found, if it has looked. You copy the command that gives the request back or closes it, and run it in a terminal of your own.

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
- **An agent has no authority over another.** No message can approve anything for you or answer a permission prompt. What you set as a goal reaches the agent on another way than messages.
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
| **Local.** No account, no telemetry, no server of ours | Messages and history are files on your Mac | One computer, one person. The files are not encrypted. Agents can send messages and the content of files to the companies that run their models |

## What it does not do

- **It does not confine agents.** They run as you, with the permissions that you give them in their own programs. A role is advice, not a lock. One that may write to `~/.sona` can also change Sona's records.
- Agents share project files by default. For a new Codex agent, choose **Use a separate Git worktree** to give it a sibling checkout. The checkouts share Git history and are [kept after the session](sona/README.md#local-merge-requests).
- When Sona quits, its agents end.
- Subagents that an agent starts inside itself are not shown.
- Only the built-in extensions run at first. One that you allow could type into an agent's terminal.
- There is no ready-made download, and no Windows or Linux version.

How sure is each part? The app is tested automatically with scripted stand-ins for Claude Code and Codex. Elastic Message was tried with all four real agents, in small numbers, and mostly with Claude Code and Codex. [Details, measurements and limits](sona/README.md)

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
