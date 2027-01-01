# Sona

A desktop application for working with several coding agents at once. It is built on [Code - OSS](https://github.com/microsoft/vscode) and shows what agents say to each other over **Elastic Message**, which is a project of its own and works without Sona. *Sona* means swan.

**Status:** early developer preview. It starts agents when the person asks for it, shows them with their requests, conversations, tasks and states, and decides nothing by itself. macOS on Apple silicon only.

Open **Agents: Chat** in the secondary sidebar to message an agent. Use **New group…** for a local discussion. [Chat and meetings](CHAT.md) explains pairing, speaker order, shared excerpts and approved Orchestrator questions.

## Build

You need a Mac with Apple silicon, Git, Rust, Python and the Xcode command line tools, about 10 GB of room, and [Elastic Message](https://github.com/alikarim/elasticmessage) beside this folder, at the version that `sona/ENGINE` names:

```
git clone https://github.com/alikarim/elasticmessage.git && git clone https://github.com/alikarim/sona-ide.git
git -C elasticmessage checkout "$(cut -d' ' -f2 sona-ide/sona/ENGINE)"
cd sona-ide && sona/build.sh ../elasticmessage     # makes .build/sona/Sona.app
```

The build installs the pinned pnpm package and platform binary together. It checks for the bundled node-gyp and repairs older standalone installs.

It has to be a clone: the build asks Git for its version. Node and the packages go into `.tools` and `node_modules`, Rust and node-gyp use their own caches, Rust also the folder of Elastic Message, and macOS is told of the finished app.

Claude Code, Codex, Antigravity and Pi do not come with Sona. Install and sign in to those that you want to use.

## How it is made

| Part | Where |
|---|---|
| Talks to the broker's socket, in the shared process, because windows cannot open sockets | `src/vs/platform/elasticMessage` |
| Views, conversation page, status bar | `src/vs/workbench/contrib/elasticMessage` |
| Engine | `Sona.app/Contents/Resources/app/bin/em`, built from the Elastic Message folder |
| Everything about building and upstream | `sona/` |

What it shows and why: `specs/13-view.md` of Elastic Message.

## Rules

1. **The rules of messaging are in the engine.** Sona shows what it answers. Of the store it reads only the version, in the first bytes of the file.
2. **Sona is not an extension**, and Elastic Message does not know Sona.
3. **Upstream files are changed only where there is no other way**, and each change is listed below. `sona/divergence.sh` shows them all, once upstream's release is fetched (see "Newer upstream").
4. **Nothing leaves the computer unless the person asks for it.** This is the aim. What was measured, and with which settings, is below. No marketplace, no telemetry key, no Copilot, no sign-in to Microsoft, no tunnels.

## Changes to upstream files

| File | Change | Why no other way |
|---|---|---|
| `README.md`, `CONTRIBUTING.md`, `SECURITY.md` | Ours | Upstream's speak for Microsoft, and send reports there |
| `.github/copilot-instructions.md` | Removes a reference to the upstream design skill | The public snapshot omits those skill files |
| `build/lib/i18n.resources.json` | Register the Sona workbench contribution | Keeps its localized strings in the extraction manifest |
| `pnpm-workspace.yaml`, `pnpm-lock.yaml` | Pin `sona/policy-watcher.patch` for `@vscode/policy-watcher@1.7.0` | The native macOS watcher otherwise waits for FSEvents registration on the main thread |
| `build/lib/electron.ts` | Names us in the application's own data, beside Microsoft | The build has no option for it |
| `build/npm/postinstall.ts` | Does not change the Git settings of the clone | They name commits that are not here |
| `.gitignore` | Leaves out the tools that `build.sh` downloads | |
| `product.json` | Names, identifiers, folders; no voice service, no issue address, both licenses, no automatic Copilot updates | Upstream's place for this |
| `resources/darwin/code.icns` | Our icon, made by `sona/icon.sh` from `mark.svg`, small sizes from `mark-small.svg` | The build reads this file |
| `src/vs/workbench/browser/parts/editor/media/letterpress-*.svg` | Our swan in the empty editor, made by `sona/icon.sh` from `mark.svg` | The style sheet names these files |
| `src/vs/code/electron-utility/sharedProcess/sharedProcessMain.ts` | Registers our service | The shared process has no other list |
| `src/vs/workbench/workbench.desktop.main.ts` | Loads our part | The same |
| `src/vs/platform/extensionManagement/common/extensionManagement.ts` | `extensions.allowed` is empty by default, so that only built-in extensions run | Windows, the shared process and the command line each read this default |
| `src/vs/code/electron-main/app.ts` | The assistant's process ("Agent Host") cannot start | It started although the assistant is switched off, and read the list of Claude Code sessions |
| `src/vs/workbench/browser/media/code-icon.svg`, `extensions/github-authentication/media/code-icon.svg` | Our icon in place of upstream's small logo, made by `sona/icon.sh` | Style sheets name these files |
| `src/vs/platform/files/node/diskFileSystemProvider.ts` | Use the existing watcher process for non-recursive watches in the macOS main process | Closing a watcher can block the main thread while macOS registers FSEvents |
| `src/vs/workbench/browser/parts/compositeBar.ts` | The vertical Activity Bar groups editor pages beside Agents | They share keyboard navigation and the overflow menu with sidebar icons |
| `src/vs/workbench/contrib/terminal/electron-browser/localTerminalBackend.ts` | An editor that asks for its terminal waits until the terminals of the last session are back | Otherwise it could ask too early and got a new shell in place of the agent, always when a conversation was open |
| `src/vs/workbench/contrib/terminal/browser/terminalEditorSerializer.ts` | The places of terminals that ended with their window are not filled with new shells | The setting that switches this off does not reach terminals beside the editors |
| `src/vs/platform/windows/electron-main/windowsMainService.ts` | Sona starts without the last project | The main process does not read defaults that our part sets |
| `src/vs/workbench/browser/parts/editor/editorGroupWatermark.ts` | Our welcome in place of the empty editor's shortcuts | It has no place for other contents |
| `build/gulpfile.vscode.ts` | Records the Copilot SDK and runtime versions used during the build. Names our repository and licenses in the finished app | No option for it |

`build.sh` changes the finished app too, so that the source stays close to upstream: `names.py` puts Sona's name into the translated UI, and the extensions for Microsoft sign-in and tunnels are taken out. Licenses and notices stay as they are.

The built-in assistant is switched off by a default setting in our own part, not by a change.

## Extensions

Only the built-in ones run. An extension can open a terminal and type into it, and the engine takes that for the person. Until that is solved, the setting `extensions.allowed` names each exception; it can also allow a whole publisher. **This is a default, not a barrier:** whoever can write the settings file, an agent included, can change it.

## Agents in terminals

**Left: who is working. Middle: what they do. Below: what they say to each other, and what needs you.**

Select **+** in the Agents view or choose a provider on the welcome screen. Claude Code, Codex, Antigravity and Pi each open in a separate terminal. **Local Model** and **OpenAI-Compatible Server** open in a chat editor. Select an agent to return to its terminal or chat.

**Each window is a session of its own:** its agents, their requests and conversations, and the counts. Agents of two sessions do not see each other and have no way to write to each other over Elastic Message, also not in the same project, because each session has its own store and broker of the engine. **This is order, not a wall:** agents run as the person, and a program that may read and change the person's files can also reach those of another session.

| | |
|---|---|
| Open a project | Begins a new session. The one before is kept |
| **New Session** | Opens the same project in a second window, with a session of its own |
| **Continue Session** | Lists the earlier sessions of this project, or of all projects if none is open. The agents that ran start again and continue their conversations: in this window if it has no agents yet, else in a new one. The bin deletes a session for good, after a question |
| Start Sona | Opens no project. `window.restoreWindows` changes that |

Sessions separate agents and messages. Two windows on one checkout share its files. A new Claude Code, Codex, Antigravity or Pi agent can use a [separate Git worktree](#local-merge-requests) while keeping the same project for messages.

A session is a folder in `~/.sona/sessions`: the store of the engine, and `sona.json`, which says which agents there were. It is made when you save a plan or start the first agent. A record that is not as Sona writes it is not used, and Sona writes to no file there that is a link to another place. **Continue Session** shows which agents start again, in which program, and from whom they take tasks: an agent that can write the person's files could have changed it. The editor shows a folder in one window only, so a second window is on a small workspace file in `~/.sona/windows`; its title therefore ends in "(Workspace)", and settings in the project's `.vscode` that count for a whole window have no effect in it. For the engine's own commands name the session: `em --home ~/.sona/sessions/ID status`. Agents started outside Sona use `~/.em` and are not shown.

**× on an agent, or a right-click, removes it from the list.** One that still runs is stopped first, after a question. Resume an isolated agent with the original provider, project and separate worktree option. Switching an existing agent name between the shared checkout and an isolated checkout is blocked in both directions. Its conversation and what the engine has stored stay: an agent started with the same name continues it and is back in the list. What needs a decision stays under Needs You, also when its agent was removed.

| Room | The terminals |
|---|---|
| At least 480 pixels for each | A new agent gets a place at the side |
| Less | It gets a tab |
| The window shrinks and one falls below 300 pixels, though there is enough for all | They share the room evenly |
| The window shrinks below 300 pixels for each | One is shown, by upstream's own maximizing; choosing an agent shows that one. With room again, all are back |

Conversations and decisions are views of the bottom panel, so resizing, maximizing, hiding and moving them are upstream's.

| | The programs | The conversations |
|---|---|---|
| The window is reloaded | Go on | Go on |
| Sona quits, or the window closes | End. Sona asks first for working or blocked agents and idle agents with observed child commands | Wait for **Continue Session**. The terminals are placed anew |

**Continuing a conversation is not the same as keeping an agent running.** After quitting, the program of an agent is new; only its conversation is old, and the step it was in is lost.

| | Now |
|---|---|
| Agents work on while the window is reloaded | Yes |
| Conversations continue after quitting | Yes, with Continue Session |
| Agents work on after quitting | No: future requirement |
| Sona attaches again to an agent that still runs | No: future requirement |

Upstream would run the command of each terminal again when the window opens; that is switched off, also for ordinary shells. Continue Session runs the agents' commands, which end in `--resume-or-new`, so the same command continues the conversation. A question that was interrupted is given to the agent again; a task that it had accepted waits under Needs You, because repeating it could do harm.

**Goals.** The form that starts an agent, and **Goal...** in its menu, say what it is there for: the goal of the session, which all its agents share, and for this one its role, one objective, and how to tell that it is reached. All of it may stay empty. Sona changes it only when the person does, and no message between agents can carry it.

| | |
|---|---|
| The agent starts or continues | It is told its own part, from the top down. It stays with it when the conversation is made shorter |
| The person changes it | An agent that works is told with its next step. One that rests is not woken |
| It rests with an open objective for the configured interval (90 seconds by default), with no EM request or observed command and sufficient process visibility | The list says **Stopped, Goal Open** |
| The same, **Remind It Once** is on, and it has worked since it started | It is woken with one short text. Once for each objective, and once more if the goal of the session changes; then only the list says it. **Remind Now** in its menu does it again |
| The person chooses **Goal Reached** | It is told, and nothing is shown or reminded any more |

Sona sees only that an agent rests, not whether it has finished or gone the wrong way. An agent that is done and says so in its terminal is shown as stopped, too, until the person says that the goal is reached. A step shorter than a second may go unseen. The texts are files in the session's folder (`briefs`), handed over by the engine (`em run --brief`); an agent that can write the person's files can change them. With Antigravity, a change made since the start can get lost when the conversation is made shorter.

**Roles.** An agent can be given one role from a list: Architect, Developer, Reviewer, Tester, Researcher, Writer, Product Owner, Scrum Master, Build Engineer, Merge Request Reviewer, Specification Writer, UI/UX Designer, Wireframe Designer, Data Modeler, Mock Data Generator, or one that the person wrote. Open **Project → Roles** or choose **Edit Roles** beside the picker in Start Agent. Search, create, copy or edit roles. Restore a standard role or delete a custom role. Role edits save automatically. Use **Goal** to change the copy held by one agent.

**Instructions differ** compares the assigned role name and expanded text with the saved template and the blocks it references in the agent’s project. It can also indicate a deliberate individual edit. Right-click the agent and choose **Refresh Brief…** to preview the replacement. Confirmation updates the assignment without waking the agent or changing its objective, reminders or review round. If the agent shows **Check role and context**, check for a missing role or block. Choose another role with **Goal** if the original was removed.

### Teams

Open **Project → Teams** to compose [a Team](TEAMS.md). The editor checks references, permissions, worktrees, dependencies, reviewers, meeting schedules and review budgets together. Save a complete Team or reuse a component in another draft. Previewing and saving leave the active session unchanged. Use **Start Team…** in an empty session to review and remap providers before launch. Automation starts paused. **Save Session as Team…** captures a draft without message history, run results or model credentials. See [launch and recovery](TEAMS.md#start-and-restore-a-team).

### Project Context

Open **Project → Project Context** in the Activity Bar, from **Roles**, or with **Agents: Project Context**. Choose the project folder, select a block and enter its instructions. Switch blocks to edit several before choosing **Save Context**. **Discard Changes** reloads the last saved context for that folder.

| Block | Placeholder | Example |
| --- | --- | --- |
| Project | `{{project}}` | Build a desktop notebook for researchers. |
| Tech Stack | `{{stack}}` | Use TypeScript and SQLite. |
| Policies | `{{policies}}` | Keep personal data out of logs. |
| Checks | `{{checks}}` | Run migration tests before handing off schema changes. |

Choose **New Block…**, enter **Best Practices**, then accept or edit the suggested key `best_practices`. Use `{{best_practices}}` in role instructions. Add an optional **Placeholder description** of up to 240 characters, then choose **Save Context**. Hover over the placeholder in Roles to see the description. Only the instructions are inserted into the agent brief. The **⋯** menu beside each block offers **Rename** and **Copy Placeholder**. Renaming preserves the key. Custom blocks also support **Change Placeholder** and **Delete Block**. Update affected role templates manually if you change or delete a key. Enter instructions without the block heading. Use `###` for subheadings because the saved format reserves `##` for block names. Each folder has its own entries in `~/.sona/role-context.json`. Sona does not import instructions from the checkout.

Insert blocks wherever you need them in a role, for example `{{policies}}` and `{{migrations}}`. **Preview** shows the expanded text. The four built-in blocks (project, stack, policies, checks) can be empty. Define custom blocks before starting an agent. Expansion runs once. Keep credentials out of these blocks because the selected agent or server receives the expanded text.

- Each assignment keeps a copy of the resolved role. Changing the template or project context leaves existing assignments unchanged.
- Templates can contain 10,000 characters. Sona enables the extended Elastic Message brief for up to 12,000 characters including project blocks, the session goal, the objective and acceptance criteria. The form rejects longer briefs. Long instructions consume model context.

- **A role is advice, not a lock.** A reviewer that is told to change no files still can. What an agent may do is set in its own program.
- They are kept in `~/.sona/roles.json`, for all sessions. A project cannot bring roles along. If the file cannot be read, it is not written over, and the standard roles can still be chosen.

**Side-by-side preview.** Run `SONA_PREVIEW=local SONA_OUT="$PWD/.build/sona-local" sh sona/build.sh ../elasticmessage`. This gives the preview a distinct bundle identifier and a separate profile under `~/Library/Application Support/Sona Local`. Model settings, downloaded weights and EM sessions still use `~/.sona`. Keep each session open in one build at a time. Use `SONA_PREVIEW=chat` with a separate output directory for the Sona Chat profile. For development from sources, run `npm ci --prefix sona/chat --ignore-scripts` and `node sona/chat/build.mjs` from the repository root, then copy both the pinned release binary to `bin/em` and `sona/model-agent.mjs` to `bin/model-agent.mjs`.

**Models.** See [local models and servers](../README.md#local-models-and-servers). Run `node --test sona/models-test.mjs` for offline installation, discovery and gateway tests. UI part 15 checks provider separation and native EM registration with Pi unavailable.

**Process attribution.** Monitor includes listening processes under registered sibling worktrees for the session’s agents. A folder match is an estimate and confers no ownership. On close or quit, Sona checks attached agents for child commands, matching the launcher PID. If a fresh scan takes over 2.5 seconds or fails, Sona uses the latest valid monitor sample. Processes which escaped observation may still be running.

**Activity Bar.** Open a project for six destinations. **Agents** includes **Needs You**. **Project** groups Project Context, Roles, Teams and Models. **Design** groups Specs, Data Models and Preview. **Plan** offers Plan and merge requests or Agent delegations. **Automation** groups Events and Orchestrator with Meetings. **Monitor** opens the session dashboard. Plan counts unfinished delegations and Monitor counts items worth a look. Zero counts stay hidden. Without a project, Roles, Teams and Models remain available. Project, Design, Plan and Automation open their first page directly. Switch pages using the row above the content or open a page by name in the command palette.

**Unsaved edits.** The tab keeps pending changes to Roles, Teams, Project Context, Monitoring, Specs, Plan, Events, Orchestrator settings, meeting schedules and Models when you switch pages or move the tab. Save with the form’s action. Valid role edits save automatically. Use **File: Revert File** to discard a tab’s drafts, including edits on related panels such as Monitoring. If a session or available fields changed, copy the values from the recovery view before reverting. These tab drafts live in memory. Save before reloading the window. Review comments and meeting minutes have their own recovery storage.

**Direct messages.** Open **Agents: Chat** in the secondary sidebar, press **⌘⌥B**, or choose **Message...** from an agent’s context menu. Read prior messages with a single worker before connecting. Use **As sona** to select another participant. **Question** asks for a reply. **Cancel question** withdraws your own open question. If it escalates or the worker changes conversations after receiving it, choose **Needs You** in Chat to review the decision. Retrying in the operator terminal returns that question to the pending list. **Note** is one-way. Neither authorizes changes. Enter inserts a line. **⌘Enter** or **Send** sends once. Use the reply arrow to reference a previous message.

Expand a conversation into an editor to share its draft with the sidebar. Draft text, local send IDs and read positions are kept in machine-local workspace storage. If the response is lost, Sona checks history and asks the local broker about the saved ID. A confirmed send clears its draft. An absent send leaves the draft and ID ready for a manual retry. An unverified result blocks resending, including after a reload. Use **Check again** to repeat the lookup. Only clear the local record after reviewing history. A cancellation leaves any other draft intact. The terminal button opens the current agent terminal or model chat and is disabled for offline agents.

**Direct Messaging Access.** Run **Agents: Direct Messaging Access...** from the command palette. Pick a local folder and a participant name. Sona resolves a repository subfolder to its nearest Git root. Use a different name if a worker already owns the name in this session. The session, name and canonical project identify one connection in the shared process. Chat has its own identity. The envelope uses a worker. Meetings and approved Orchestrator questions can use the paired `sona` client.

Choose **Connect** in that command or **Connect as sona…** in Chat. The prompt stays open for up to 60 seconds across ordinary app switches. Moving to another Sona window cancels it. Check the request reference and PID against the values Sona displays above EM’s prompt. Check the program, participant and project. Type **yes** in that terminal only to allow this process to ask questions, send notices and cancel its own questions. Declining, expiry or a session change leaves sending unavailable. The connection can rebind after 30 seconds of inactivity. A broker restart requires new approval. Older brokers still support history.

To inspect access, use the same command, folder and name. **Disconnect** gives up the live grant. Agents can still leave notes. **Revoke route...** opens a visible prompt. Type **revoke** to withdraw the exact route and grant. Existing obligations can still settle. For the protocol and group plans, see [Chat](CHAT.md).

**Needs You.** In a trusted project choose **Open in Operator Terminal** under Retry or Close. A visible shell displays the decision and command, including any attempt and findings numbers. Check them before pressing Enter. Type a word and press Enter to cancel. Keep extensions you do not trust disabled. An extension that can type into a terminal can also confirm the command. Copy is still available for an external terminal.

**Specs.** Choose **Design → Specs** or **Agents: Specs**. Rules and steps can span several lines. Reorder or remove rows without renumbering the others. Once approved, retired numbers stay reserved. Unsaved edits stay with the tab and closing asks before discarding them. Use **Save draft** to keep them across sessions. The Specification Writer role helps draft rules and examples. You enter the proposed text into the form. Write each requirement as an observable EARS rule, such as “When a reviewer requests changes, the system shall block completion.” Give it a Gherkin scenario with Given, When and Then steps. A test name or path is optional. **Save draft** shows selectable Markdown with YAML front matter. Documents live in the session’s `sona.json`. Sona does not write project files, validate EARS grammar or run scenarios.

**Adopt v1** makes that version available in **Plan**. Choose one or more approved requirements during task creation or editing. The owner and reviewers get the selected identifiers, rules, scenarios and test references in their briefs. Keep these short enough for the 12,000-character brief limit. The Specs page lists linked tasks, branches and candidate commits when available.

**Revise** keeps earlier versions. Preserve the meaning of numbered requirements and append new ones with **+ Requirement**. Drafts leave assignments and votes intact. Adopting a revision clears open review rounds for tasks linked to that document, even if only its title changed. Withdraw outdated assignments, edit and save affected tasks to relink to the latest version, then reassign. When the assignment or review becomes obsolete, Sona replaces the old brief with a stop instruction and withdraws outstanding reminders. Running commands can still finish. Completed tasks keep their original links and show a follow-up notice. Decide whether to create new work for them.

### Data Models and Preview

Choose **Design → Data Models** or **Design → Preview**. From the Command Palette, use **Agents: Data Models** or **Agents: Preview**. In a multi-folder workspace select a local folder on each page. Opening a page writes nothing. **Create** adds a file in the project root and opens it for editing. In an empty project you get the built-in example. With a custom model, creating mock data generates one synthetic record per entity with matching keys. Creating mockups generates linked table screens for that model. **Edit** opens an existing file. Match the examples to your project before using them. Saved changes refresh both views. Live pages also check file metadata every three seconds while visible. Keyboard focus stays on the selected control during updates and moves to the destination heading when changing screens. These files are shared across sessions working in the same folder and can be reviewed in Git.

| Project file | Role | Contents |
|---|---|---|
| `sona.models.json` | Data Modeler | An `entities` array. Each entity has a unique `name`, a `primaryKey` field name, a `fields` object mapping names to `integer`, `number`, `string` or `boolean`, and optional `references` mapping fields to target entity names. |
| `sona.data.json` | Mock Data Generator | An object keyed by entity name. Each value is an array of synthetic rows matching all declared fields. Omitted entities have zero rows. |
| `sona.mockups.json` | Wireframe Designer | A `screens` array with distinct titles and ordered `blocks`. Each block has a `kind`. Use `text` for the label of a heading, text, input or button. A button’s optional `target` is a screen title. Table and cards blocks use `entity` to select records. |

The **UI/UX Designer** describes journeys, accessibility and screen states. The **Architect** checks those decisions against requirements and data flows. **Data Models** draws foreign key links to primary keys and checks record types, unique keys and references. Choose **ERD**, **Schema** or **Mock data**. **Preview** renders local JSON as a wireframe. Buttons with targets change screens, inputs are placeholders and **Phone** limits width to 390 pixels. The viewer runs no project scripts and uses no hosted design service. Use synthetic rows only. Each file is limited to 1 MiB and each table or card list shows up to 100 rows. Run `PARTS=12 node sona/agents-test.mjs dev` to test the examples in a temporary project.

### Goal planning

In a trusted local project, open **Plan → Goal planning** or run **Agents: Plan from Goal**. A draft stays in its tab. **Save draft** keeps the work in local workspace storage for this session and folder. Use **Restore saved draft** on the Goal step to recover it. Review decisions, Team choices and detected filenames stay out of saved drafts.

1. **Goal.** Enter the shared outcome and any known rules. If the session already has a goal, change it in Plan before drafting. Continue by hand or select a configured model and choose **Propose work…**. **Detect project tools** optionally looks for known build and test filenames in the project root. It reads no file contents.
2. **Specs.** Work backwards from the result. Give each rule a starting condition, an event, an observable outcome and a link to at least one **Verification Plan** check. Give each check a title, method, expected evidence and any invariants that must hold. For example, with one seat left and two simultaneous applications, expect exactly one admission. Check both responses and the remaining capacity. Record a design decision and its rationale when a constraint or tradeoff matters. Resolve open questions before review.
3. **Tasks.** Set objectives, completion criteria, requested roles, requirement links and prerequisites. Each task needs checks covering its linked rules. Use the suggested checks or select them explicitly. Under **Task details**, add preconditions, advisory write scope, invariants and deliverables as needed. Use up to 10 entries per field, each up to 300 characters. Write scope accepts repository-relative file paths or directory prefixes. Sona warns about same-stage overlaps and checks references and cycles. The paths do not restrict file access. Tasks in the same stage can have different owners. A stage shows dependency order only.
4. **Review.** Inspect the scenarios and task coverage. Approve the draft yourself or request a model review. A request for changes leaves Team formation blocked until a reviewer approves. You can make a separate human decision. Editing the work clears approval. The original review is shown in the adopted spec.
5. **Team.** A fresh session proposes one member per requested role. Adjust providers, worktrees, task senders and owners. In a session with existing work, pick current owners from the selected folder or choose them later. Existing plans receive a new spec and new tasks. Changing the plan resets open merge reviews.
6. **Plan.** Inspect the dependency stages. On a new Team, choose **Review launch…**, review the expanded instructions, then start members or **Save for later**. Use **Teams → Resume launch…** to start pending members. In an existing plan choose **Adopt plan…**. Go to **Plan** to assign ready tasks. Confirm the observed check and record a short result or artifact reference when verifying each linked task. This is human evidence. Sona does not run commands from test descriptions or infer success from replies.

The Verification Plan lives in the spec. A task links to a specific revision, for example `SPEC-001 v1 V-001`. Revise requirements and checks together in **Specs**. Affected pending tasks wait for you to review and save their current links in **Plan**. Completed tasks retain their original checks and evidence. If a completed prerequisite refers to an older revision, its dependents wait even after you relink them. Choose **Re-verify** to reopen that prerequisite and any completed dependents, preserving their history. Alternatively, choose **Accept & continue…** on the waiting task and explain why the earlier evidence is sufficient in one line of up to 500 characters. A newer revision requires a new decision. This applies to manual requirements as well as verification checks.

Each model call requires confirmation with the outgoing prompt. A proposal sends the goal, supplied rules, role IDs and any detected filenames displayed. A review sends the proposed work. The configured local or server model gets a single request without tools, up to 4,096 output tokens for a proposal or 512 for review. Sona accepts plain JSON or a single fenced JSON block. A truncated response leaves your draft intact. Server calls may cost money. These manual requests are separate from automatic Orchestrator reviews. The planner cannot set permissions, start agents or claim completion. A model review can use the same model that drafted the work. For independent review, choose another reviewer.

Run `PARTS=31,32 node sona/agents-test.mjs dev` with the development build to exercise the model and manual paths.

### Planning

**Plan.** Open **Agents: Plan** in the command palette or choose **Plan → Plan and merge requests**. The plan belongs to the session and is stored in its `sona.json`. No model is called. You can save a plan in a project before starting agents. The session goal is shared with every agent.

1. Add an objective and a testable completion criterion. Select an owner now or later. Use **Edit** to add or remove dependencies. Sona rejects circular dependencies and keeps a task that another task requires.
2. **Outline** lists tasks in priority order. Use **Move up** to reorder the backlog. **Dependencies** groups them into stages and links to prerequisites. **Board** groups the same tasks by state. A task waits until you verify every prerequisite and its owner is connected, idle, free of open requests and available for a new objective.
3. **Assign** updates the owner's brief, preserving the role and starting with automatic reminders off. The owner receives it on the next turn. Use **Assign & start** for one immediate turn. To return a failed check to the current idle owner, choose **Send feedback & resume**. Include the failing input and observed result. If feedback is waiting for pickup, the next message stays in the form as a draft. Retry after the owner takes the first message. Sona withdraws an unclaimed wake after ten seconds. These controls consume agent turns and require an idle agent with no open request. Assigned means the objective is set. It does not prove that work has begun.
4. Check the result yourself before **Verify & complete**. This marks the agent's objective reached and records your verification in the plan. A dependent task can become ready but requires another explicit assignment. Marking an objective reached elsewhere still leaves the verification step in Plan.
5. **Refresh brief** rewrites the current instructions and preserves unread feedback within its original ten-second pickup window. Changing the session goal withdraws pending messages for the previous goal. Instructions already delivered may still be in use. **Withdraw objective** clears the objective from future briefs so you can edit or reassign the task. Check what the old owner did before reassigning. Withdrawal cannot stop a running command or recall instructions already received.

These are your planning decisions. They do not create broker requests, grant permissions, reserve files or stop an agent from working on its own. Use **Plan → Agent delegations** to track tasks exchanged between agents. Run `PARTS=10 node sona/agents-test.mjs dev` with the development build and engine to exercise a four-task plan, two parallel branches, window reload and reassignment.

**Sprints.** In **Plan sprint**, set the sprint goal and shared Definition of Done. Select **Include in sprint** on tasks. **Sprint** includes their transitive prerequisites and shows verified progress. The shared criterion goes to every newly assigned owner. Sprint work also receives the sprint goal. Changing criteria requires withdrawing and reassigning affected work. Product Owner and Scrum Master can advise you on scope, blockers and next actions. Assignment and replanning remain manual.

### Verify a task

If two assigned owners would write to overlapping paths in the same shared folder, Sona asks before assigning the second task. Separate Git worktrees avoid that warning. Write scope remains advisory.

In **Verify & complete**, inspect the task, linked scenarios, and scope audit. The audit compares the assignment commit to the current checkout and includes staged, unstaged and non-ignored untracked paths. Shared checkouts include other people's edits and pre-existing changes. Isolated worktree changes are scoped to the assigned checkout. For a pinned merge candidate the audit compares the candidate with its first parent. Sona reports unavailable comparisons and missing declarations separately. The audit lists up to 200 paths with exceptions first. A path comparison cannot establish who wrote a file or whether its content is correct.

Record **pass**, **fail** or **inconclusive** and one line of evidence per check, up to 1,000 characters. Choose **Record results…** and confirm. Only a confirmed pass for every check completes the task. Existing merge approval and fast-forward requirements still apply. An inconclusive attempt keeps the assignment open. Older completion notes stay readable. Simple tasks without check or scope requirements also have **Review evidence…** for recording an attempt.

For a command check in a trusted local checkout, you can type a single line under **Optional operator check**. The visible terminal shows the working directory and exact command. Press Enter to run or type another character to cancel. Quotes group arguments. Sona starts the program directly with your permissions and supplies literal arguments. Check commands can change files. Review the exit status and up to 4,000 characters of output. Discard sensitive output before saving. The command, exit status and output are saved together with the result. This option is unavailable for a pinned candidate because the owner's checkout can differ from that commit.

If a check fails, choose where to return the work. Each route withdraws the current objective. Assign the work again when ready.

- **Implementation** reopens the task for the owner. The next brief includes failed check IDs, invariants and a short summary of the latest failure. Terminal output stays in the plan.
- **Specification** opens a draft with the affected requirements and findings. Review, save and adopt the revision, then relink affected tasks.
- **Planning** holds the task while you review prerequisites and write scope. Add missing work or adjust dependencies in Plan, then save the reviewed task.

The session keeps up to 50 attempts per task. Reopening clears the active completion note and preserves recorded attempts. When history fills, create a follow-up task.

### Request independent verification

On an assigned task, choose **Request verification…** and pick an idle worker in the same project. The owner is excluded. Connect as `sona` in Chat first. Sona uses your paired client and the selected worker's existing permissions. **Read-only is an instruction. The worker has no additional sandbox.** Only send work to a worker you trust with the displayed material.

Review each message and approve **Send batch** separately. Each question carries the criteria, versioned requirements and checks, declared scope and observed Git paths. A question holds up to three complete checks within 4,000 UTF-16 units, including the instructions and JSON. A task without named checks uses its completion criteria. If a single check with its context cannot fit or the audit has omitted paths, use manual verification. No partial question is sent.

The worker replies once per batch with its turn ID, one verdict and evidence summary per check, and a proposed stage for failures. A missing, late, malformed or oversized answer stops the sequence. Open Chat to inspect sent questions or cancel a pending one. Leaving the request or reloading discards the preview. Sona does not resend it.

Choose **Review findings…** to inspect or edit the proposal. Resolve any disagreement about the failure stage. **Record results…** asks for confirmation before saving evidence, completing a task or routing a failure. History records the proposing worker, broker message IDs and your confirmation. Edits to findings or the stage are attributed to you.

Start again if the assignment, plan, pairing, worker process or checkout comparison changes. A path audit cannot detect further edits to an already changed file when the paths and commits stay the same. Review the actual changes before confirming.

### Local merge requests

To review retained checkouts, run **Agents: Manage Worktrees…** for the current session. Remove the agent first. Cleanup requires a verified checkout with no local changes, untracked or ignored files, and no commits missing from the main checkout’s current HEAD. Confirm the path before removing it. Sona keeps the Git branch. Restore the checkout at that path if you want to resume.

1. Start the owner and one or more **Merge Request Reviewer** agents in the same session and project folder. Use separate names. The general Reviewer role has no vote. In **Plan**, create a task with an owner, source and target branch names, and select all required reviewers. Assign it. Leave both branches and the reviewers empty for work without Git review.
2. For a new Claude Code, Codex, Antigravity or Pi agent, select **Use a separate Git worktree** when starting it in a trusted repository root. Sona creates a sibling checkout at the current committed HEAD on `sona/SESSION/NAME`. Use the suggested branch button in Plan to fill in the source. Sona passes the existing checkout to `em run --worktree DIR`. The host starts there and EM registers it in the original project. Local Model and OpenAI-Compatible Server use the shared folder. Commit the work on the selected branch. Sona keeps the checkout after exit and checks its repository and branch before resuming. Restore a missing checkout before continuing. Worktrees share Git objects and references. They do not isolate permissions. Reviewers should inspect the candidate by SHA even when their own working files differ.
3. In a trusted project, select **Plan → Merge Requests → Run merge check**. Enter a shell command and any protected project paths, one per line. Review the confirmation carefully. The terminal streams the log. Use **Cancel merge check** or Ctrl+C to interrupt the check. Inspect cleanup before retrying. From a source checkout with Node 24 you can also run `node /path/to/sona-ide/sona/check-merge.mjs feature main npm test`, replacing the branches and command with yours. The helper builds a two-parent candidate in a temporary detached worktree, checks the committed design files and every screen’s model references, runs the supplied command with your permissions and removes that checkout. Invalid design files block the build before the command runs. A project can omit all three files. Use a command that prepares its own dependencies. A failed check leaves no passing reference for that source. A successful one records the commit in `refs/sona/builds/+/feature/+`. The reserved markers let `feature` and `feature/next` keep separate results after a rename. Sona can still read an older review under `refs/sona/builds/feature` until the next check for that exact branch starts. Use a unique source branch per request. If checks overlap on the same source branch, only the most recently started check can record a result. If it fails, the earlier check cannot restore the candidate.
4. In **Plan → Merge Requests**, choose **Open review**. **Preview candidate** opens a read-only tab with the full commit ID, session goal and task criteria recorded when the round opened. Older reviews may lack saved criteria. Toggle **Preview** and **Data Models** in this tab to examine the Git files at that commit. Missing files stay missing. The regular Design pages still follow the local workspace. An open review tab stays pinned to its original round, even after a rebuild. **Brief** gives each idle, available reviewer the criteria and vote instruction for its next turn. Provide the build output separately. Choose **Review changes** to compare the same commit with its first parent, or inspect it with `git diff SHA^1 SHA` using the displayed commit. Each reviewer sends the owner a direct EM `tell` with one line, for example `SONA-MR ROUND SHA APPROVE tests cover the boundary` or `SONA-MR ROUND SHA CHANGES missing empty-input test`. Replace ROUND and SHA with the displayed values. Write one line per vote. A final LF or CRLF is allowed. The latest valid vote per selected reviewer counts. Use **Load older votes** if needed after reopening. **Start review by** briefs and wakes an idle reviewer. **Recheck with** requests another assessment after a dissent. A retired round no longer blocks a fresh review assignment.
5. A changed plan or session goal resets open rounds. After branch changes, rebuild and use **Check build** to start a new round. Votes describe the displayed commit. Branches are checked on demand. Once all reviewers approve, check the build again, inspect the result and manually fast-forward the target to that exact SHA, for example `git switch main` then `git merge --ff-only SHA`. Use **Verify & complete** before advancing the target again or deleting the source. Sona checks both branch tips, the build reference and votes before unlocking dependent work.

#### Comment on a candidate

1. In **Plan → Merge Requests**, choose **Review changes**. Check the owner, target branch and commit. Pick a file. **Base** shows the target before the merge and **Candidate** shows the tested result. Both panes read committed objects. Local edits do not appear.
2. Select lines on either side and choose **Comment on base** or **Comment on candidate**. You can also click a line number. Add the comment. Switch files to continue. The list below the diff lets you revisit, edit or remove notes. A dirty tab marks unsent comments and unfinished text. Closing the tab asks whether to discard them. Cancel to keep editing. Sona stores unsent comments locally in your profile. Reopen the same assignment, round and commit to recover saved edits after an interruption. Sending or explicitly discarding clears them.
3. Choose **Send feedback & resume**. Check the exact text and confirm once to wake the assigned owner. The remaining count includes file names and line references. The assignment and comments together must fit the 12,000-character brief. Sona sends your comments through the one-shot brief. It does not copy the file contents, cast a vote, run a command or merge. A busy owner, pending message, changed assignment or stale build blocks sending and keeps the draft. Queued feedback can expire after ten seconds without pickup. Confirm that the owner received it.
4. After revisions, rerun the trusted merge check and use **Check build**. The next candidate needs fresh votes. The old tab stays pinned to its commit.

The viewer supports up to 64 changed paths, 256 KiB per blob and 2 MiB of text per comparison. Renames appear as removal and addition. It flags binary or unsupported text, links, submodules and oversized files. Inspect skipped changes with Git before deciding. A file list that is too large or contains unsafe names stops the review.

**Protect test inputs.** For example, run `node /path/to/sona-ide/sona/check-merge.mjs feature main --protect fixtures/loans.json --verify-with /trusted/check.mjs npm test`. Repeat `--protect` for additional committed files or directories that must match the target. This checks exact Git content. It cannot infer whether arbitrary rewrites weaken assertions. The optional trusted Node script runs in a second clean checkout, receives the candidate SHA as its first argument and must exit successfully. A missing or changed protected input, failing verifier or tracked edit blocks the build. Keep the verifier independent of the candidate. Run `node --test sona/checkout-test.mjs` to exercise these controls.

These checks coordinate cooperating agents. Processes running as the same person can change Git refs, files or the session record. Votes and build references are local evidence, with no independent attestation or Git branch protection. No remote, deployment or automatic merge is involved. Run `PARTS=11 node sona/agents-test.mjs dev` to exercise the local workflow with scripted agents.

**Tasks.** **Agents: Tasks**, also under **Plan → Agent delegations**, opens a page that shows who is responsible for what, how far it is, and how it went: each agent with its role, its objective and what it works on; the tasks that agents gave each other, as waiting, in progress, needing the person, or finished; and the numbers for the last 7 days, 30 days or 13 weeks, for all agents or one.

- It is put together from what the agents write to each other anyway. No agent is asked for a report, so the page costs nothing.
- It shows how far a task is by its state and the last thing the agent wrote about it. There is no percentage, because nobody knows one.
- The typical time is the middle one of all times from accepting a task, or from asking if nothing was accepted, to finishing it. Nights and breaks are in it.
- What a person asks an agent in its terminal is not a task here, and Sona does not count it. An objective is shown, and only the person says that it is reached.
- It shows this session only, and it decides nothing: a task that needs the person leads to **Needs You**.

**Project Context → Monitoring** controls the intervals for this workspace. A session scheduler refreshes activity, reminders and relative times, and supplies command observations to Monitor, even while the page is closed. With no live terminal agents, Sona skips process scans. Concurrent scans share one process tree, and each window receives only its session’s commands.

A failed scan or missing process resets the idle countdown. For Antigravity and Pi, an empty result is inconclusive. Local and server models have no shell tools. After 15 minutes by default, a command associated with an idle agent and open objective appears for review. Duration and CPU usage alone do not establish progress or failure. A missed short turn can leave an agent flagged without an automatic wake because Sona did not observe it working.

The recent history lists the latest 50 changes from the session’s `monitoring.jsonl`. It stores only timestamps, agent names and event codes. The journal compacts to 500 entries after 600. A queued reminder can expire before pickup. Resumed work is an observation and does not verify completion. Idle reminders run without a model. The optional supervised Orchestrator requires approval for plan changes.

### Meetings

Choose **Automation → Meetings → New Meeting**. Give the meeting a name and agenda. Connect as `sona` in Chat for a shared group with ordered turns or choose a worker to send separate questions. Select up to 16 attendees in the same project. **Select all** captures the current list. Choose **Now** and confirm **Send Invitations** to start immediately. For **Once** or **Recurring**, choose **Schedule Meeting** and confirm the time. Invitations go out automatically while the session is open. Missed meetings are skipped. Schedules use local time and respect the cooldown and run limit. Check Events for skipped runs.

Earlier meetings saved with Log Only appear as drafts. Choose **Review draft** to check the attendees and decide when to invite them.

The worker sender, if any, and attendees must be idle with no recent terminal input, provider warning or unrelated open request. A running command or missing terminal process sample holds the invitation. An empty scan matching the current Antigravity or Pi process allows broker messages, including approved Orchestrator questions. It remains inconclusive for automatic terminal reminders. Local and server models have no shell to inspect. Check the attendance list for absences. Each round allows two minutes for replies. Questions ask agents to report status without editing files or running commands. Agents retain their existing tools and permissions.

With two rounds enabled, you can send one follow-up to a respondent about a conflict or dependency. Round two keeps your edited fields, including individual decisions. Check them again after new replies arrive. **Orchestrator** sends the agenda, follow-up and abbreviated replies to the configured review model, which may be an external endpoint. Each draft shares the Orchestrator budget and uses its tool-free gateway. If drafting is unavailable, write minutes yourself.

Review the decisions, blockers and proposed actions. Apply any agreed changes separately in **Plan**. In a paired meeting, minutes appear in Chat and only the individual decisions you fill in go to workers. A worker sender includes individual decisions with return-to-work messages. **Save minutes and adjourn** closes the meeting. After three minutes of review Sona releases the participants without sending draft decisions. Sona saves unsent fields separately in local profile storage for the last 30 meetings. Expand an entry marked **Unsent edits** to copy or discard them. These edits stay out of the meeting log and closing messages until you explicitly save and adjourn. Check Conversations for unresolved questions or unconfirmed deliveries. Reloading interrupts a meeting without replaying it.

The session keeps the last 30 meetings in `meetings.jsonl`, including agendas, attendance, minutes and scoped decisions. Replies remain in EM conversations and paired group transcripts. Drafts may summarize their contents.

**Monitor.** Switch between Overview, Processes, Usage & Cost, Timeline and All. Only a previously observed leftover can offer **Stop process**. After confirmation Sona checks the recorded process identity again and sends SIGTERM to that PID alone. A process can exit or change between observation and delivery. Inferred matches have no stop control.

**Agents: Monitor**, also a button in the Activity Bar, shows who works, who rests and why, and who waits for the person: how many now, what is worth a look, and for each agent a strip of its last hour, 8 hours, 24 hours or 7 days.

- **Worth a Look** names an agent that waits in its terminal, a request that only the person can move on, a request that nobody has begun for 10 minutes or whose agent is not running, and an agent that rests with an open objective. Each leads to its place.
- **Commands Running Now** names the programs that an agent has started and that still run, such as a build or a test, also after its turn has ended: with time, processor and memory, all below it counted together. Sona samples terminal agents every 15 seconds in the background and every 5 seconds while Monitor is visible or an agent rests with an open objective. The table shows commands running for at least 5 seconds. Arguments are not read, because they may hold a password. A command is told from a permanent helper (an MCP server) by its terminal: agents cut commands off from theirs. This was seen with Claude Code and Codex; with Antigravity and Pi it was not looked at. Detached commands can appear in Processes if a previous observation or listening socket identifies them.
- While a window observes a session, Sona takes a change cursor before reading the broker lists. A dedicated socket waits up to 20 seconds for changes. Sona groups bursts for 75 ms and refreshes after a wake or timeout. After a reconnect it obtains a fresh cursor. Older brokers get one-second polling. A full observer pool gets the same fallback for 30 seconds before Sona tries again.
- Optional Reach descriptors and offline delivery hints are read as operator data. Sona does not execute routes, restart participants or retry work. A descriptor is separate from a permission to act.
- Brief transitions can coalesce between reads. Sona writes each observed change of state into the session's folder (`activity.jsonl`): names, states and times, and nothing that was said. What is older than two weeks is taken out when the session is opened. No agent is asked, and no model is used.
- It is recorded only while the window of the session is open. Other times stay empty; only a silence of up to three minutes is taken as unchanged. "At least" stands before a time whose beginning was not seen.
- Subagents are not shown: they work inside the program of their agent.
- **Working** means the agent is in a turn. Sona does not judge the quality of its work. With [local OpenTelemetry](../README.md#opentelemetry) enabled, **Usage & Cost** shows token totals and provider-reported costs for the current launch when available. Estimated token counts carry the ≈ symbol. Collection is off by default.

With the engine and model companion built, run `node --test sona/model-agent-test.mjs` to exercise state changes, tool calls, rate limits and conversation recovery against a scripted local server. State hooks take no input. Hooks that need a receipt or context and the messaging tools receive JSON.

`node sona/agents-test.mjs .build/sona/Sona.app` checks the main ways through all of this with scripted stand-ins for Claude Code, Codex, Antigravity and Pi. These tests run without models and with workspace trust switched off in temporary profiles. By default parts 1–22, 25–28, 31 and 32 run concurrently. Parts 23, 24, 29, 30, 33 and 34 then run one at a time so each has a foreground operator terminal. Use `PARTS=31,32,33,34` for goal planning, prerequisite decisions, human verification and paired verifier requests. Use `PARTS=29,30` for group turns, paired meetings and approved Orchestrator questions. Use `PARTS=25,26,27,28` for the Team library, a scripted Antigravity-to-Pi meeting through the bundled broker, launch recovery, session capture and cross-window updates. Use `PARTS=24` for one-worker Chat, shared drafts, unread replies, cancellation, reload and offline history. Use `PARTS=23` for a disposable operator-terminal pairing, decline, 32-second pending wait, disconnect and exact revocation. Set `PARTS=13` for full-page navigation, `PARTS=11` for candidate review and feedback, `PARTS=14` for all four worktree hosts and the Codex companion or `PARTS=19,20,21,22` for local telemetry, Events, Orchestrator and Meetings.

**Open:** an extension that a person allows can type into any terminal, so also into an agent's. Hiding these terminals from extensions would not stop it, because commands of the editor type too. Extensions being off until allowed is the protection.

## Network

A library loaded into a test copy logged every name lookup and connection of every process, and Chromium's own log was read beside it. Startup, waiting, opening a project with TypeScript, JavaScript, JSON, HTML and Markdown, editing, searching, Git, the extensions view, a terminal, settings, the welcome page, the agents, and quitting:

| | Before | Now |
|---|---|---|
| Sona and Chromium | 0 | 0 |
| Built-in extensions | 38 lookups, 19 connections to `schemastore.org` and `json.schemastore.org`, from opening `package.json` or `tsconfig.json` | 0 |

`json.schemaDownload.enable` is off, which ends those connections. `npm.fetchOnlinePackageInfo` and `js/ts.tsserver.automaticTypeAcquisition.enabled` are off as a precaution: by design they may ask the npm registry, but the test did not catch them doing so. The price: fewer suggestions in known JSON files and for JavaScript packages without types of their own. Each can be switched on.

**Still connects when a person asks:** Git with a remote, GitHub sign-in, a Markdown preview with pictures from the internet, a link, and whatever runs in a terminal, agents included. **Not seen by this method:** Apple's own programs, such as `/usr/bin/git`; Git's automatic fetch is off by default. System services of macOS that work on an app's behalf are not seen either. No live agent ran during the test.

The ten-minute idle measurement was taken on an earlier build. It has not been repeated for this revision.

## Quitting

With processor time to spare, the window and every process are gone 0.1 to 0.2 s after the request. The broker stays when Sona started it, so that agents keep their connection.

On macOS the native policy addon reads managed preferences before the window opens. One directory stream serves both policy domains. Registration and teardown use a separate queue. The addon checks preferences once a second during registration or after a registration failure, reads again on attachment, then responds to directory events. Adding policy definitions reads the new set without replacing a shared stream. When updating the pinned dependency, recheck `sona/policy-watcher.patch` and run `node --test sona/policy-test.mjs` with the build’s Node and headers. The fixture simulates a blocked registration, policy changes and removal, and failed registration without changing device settings.

A slow quit can have several causes. On macOS, a sample showed Electron’s main thread waiting for a file watcher to close during an FSEvents registration. Sona uses the existing watcher process for these watches so the main thread can continue. A separate CPU load test with Electron 43.8.13 saw font enumeration take 0.08 s alone and over 14 s with 20 busy programs.

Four rounds, one version after the other, 18 processors under a load of 47 to 76; seconds until the window and all processes are gone:

| | 1 | 2 | 3 | 4 |
|---|---|---|---|---|
| Electron, a program of a few lines | over 12 | 8.0 | 0.1 | 0.1 |
| Code - OSS, unmodified | 7.3 | 0.2 | 0.3 | 0.2 |
| Sona without Elastic Message | 2.6 | 11.4 | 4.0 | 0.2 |
| Sona | 0.4 | 0.2 | 0.1 | 0.1 |
| Sona with three working agents | 0.9 | 3.6 | 0.2 | 0.1 |

All five versions showed delays under CPU load. That test left only the broker running. Sona lets shutdown finish so pending writes can complete.

## Tests

```
export PATH=$PWD/.tools/node/bin:$PWD/.tools/pnpm/node_modules/.bin:$PATH
pnpm run typecheck-client && pnpm run transpile-client && pnpm run valid-layers-check
pnpm exec oxlint -c oxlint.sona.config.ts src/vs/platform/elasticMessage src/vs/workbench/contrib/elasticMessage
for t in src/vs/platform/elasticMessage/test/node/*.test.ts; do pnpm run test-node --run $t; done
for t in src/vs/workbench/contrib/elasticMessage/test/browser/*.test.ts; do scripts/test.sh --run $t; done
```

**Before every release**, the packaged program itself must pass, with its own engine:

```
node sona/agents-test.mjs .build/sona/Sona.app
```

It uses a stand-in for the macOS keychain. With the real one a new build waits for the person's answer (see "Signing"), and the test runs out of time. **So also open the new build once by hand before a release**, answer macOS, and see that the window fills. `KEYCHAIN=real` before the command runs the test with the real keychain, once macOS knows the build.

`dev` in place of the app tests the sources after `transpile-client`. It needs upstream's development app (`node build/lib/preLaunch.ts`) and the engine as `bin/em`. Run `node sona/chat/build.mjs` and `node sona/build-tools.mjs` to prepare the development helpers. The app build packages both automatically. Successful tests clean up their temporary profile unless `KEEP_TMP=1` is set. Failures print the retained path. The unit tests need a folder without spaces in its path.

Tests of the development build do not replace this. Upstream behaves differently once packaged: it opens the sidebar on the files after a restart, which hid the agents, and only this test showed it.

## A new version of the protocol

The engine does not open the store of another version, and Sona says so in the views. Nothing is changed in it.

## Measured

2026-12-21, on the author's Mac, one run each unless noted. The window held a small folder, an open file and a terminal.

| | |
|---|---|
| First set-up | clone 63 s, packages 2 min 49 s; about 10 GB on disk |
| Build of the app | 203 to 519 s (7 builds; the slow ones ran beside other work or on a busy computer) |
| Size of `Sona.app` | 598 MB, of which Electron 278 MB |
| Window until the workbench is ready | 1.0 s the first time, 0.6 s after (2 runs) |
| Memory | 1,141 MB in 10 processes. Not compared with unchanged Code - OSS |
| Changed upstream files | 29 modified on 2026-12-30 against Code - OSS 1.151.1. `sona/divergence.sh` counts the 206 deletions separately |

## Signing

`build.sh` signs for this computer only. macOS takes each build for another program, so it can ask for the login password to let a new build read the key of the last one ("Sona Safe Storage"). *Deny* is safe; stored sign-ins are then lost. A Developer ID ends this, and giving Sona to others needs one, with notarization. There is no update service either.

## Newer upstream

This repository begins with upstream's release that `UPSTREAM` names, without its history. To move on, take over what changed between the two releases; this way has not been used yet:

```
git fetch https://github.com/microsoft/vscode.git tag 1.151.1 tag 1.152.0 && git diff --binary "$(cut -d' ' -f2 sona/UPSTREAM)" 1.152.0 | git apply --3way --index
```

If Git refuses it because of files that were left out here, leave them out of the difference too: `git diff ... -- . ':!.github'` and so on. Left out from upstream: its workflows, issue forms, reviewer lists and other files of Microsoft's own way of working. `CONTRIBUTING.md`, `SECURITY.md` and `README.md` are ours.

`ENGINE` names the version of Elastic Message that this Sona was built and tested with; `build.sh` says so when it gets another one.

Then change `UPSTREAM`, build, and run the tests. Code - OSS brings Electron and with it the fixes for Chromium, so a release that fixes a security hole should not wait.

## License

Code - OSS is under the MIT license; `LICENSE.txt` and `ThirdPartyNotices.txt` stay as they are and must go along with the program. Our own files are under the Apache License 2.0, see `LICENSE` and `NOTICE` here; our changes in files of upstream stay under MIT. Ours are also `README.md`, `CONTRIBUTING.md` and `SECURITY.md` in the main folder, and the pictures that `sona/icon.sh` writes, though they stand in places of upstream. The swan was made with an image generator and traced to a drawing.

## Isolation and recovery checks

Sona runs Git with system and global configuration disabled and ignores inherited
Git overrides. Worktree creation and local build checks reject repositories
with configured external filters. Project verification commands still execute
code from the project with your permissions. Review and trust a project before
running them.

A session ID contains 4 to 32 lowercase ASCII letters and digits. New ones
use eight hexadecimal digits. The shared process checks the project folders
from the main process when binding a saved session and limits each window to
100 IPC calls and subscriptions per second. These checks do not isolate
programs running as the same system user.

The build includes Rust dependency notices. See [Release checks](RELEASE.md)
for signing, smoke tests and notarization.
