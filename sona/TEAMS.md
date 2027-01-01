# Teams

Open **Project → Teams** to save a reusable setup. Choose **Review pair** for a bug fix or **Frontend feature** for a design stage followed by implementation, a kickoff and a notification. **Planning pair** works without a Git checkout.

This preview checks the configuration and saves it to your personal library. It does not launch agents, install a plan, send messages, enable rules or spend a model budget. Existing sessions keep their own settings. Use **Start Agent** and **Automation** for live work.

## Try a change

1. Open a Git repository at its root. Select **Frontend feature**. Under **Members**, the builder has a separate worktree and accepts tasks from `@lead`. The reviewer accepts no tasks.
2. Rename the lead to `designer`. Check the sender in **Orchestration** and the first owner in **Strategy**. Both now refer to `@designer`. Written prompts keep their original text.
3. In **Orchestration**, choose **Recurring** for the kickoff and set **Every (minutes)** to 45. Choose **Save component…** to give this setup a name.
4. Choose **Save Team as…** to keep the whole Team. Use **Save** to update a personal Team or **Save as…** to make a copy.
5. Select **Review pair**. Under **Orchestration**, choose **Use from…** and pick your saved setup. The missing sender and stage must be resolved before saving. Choose a sender, remove that sender from the attendee list and change the notification target to the available stage. Alternatively, copy matching **Members** and **Strategy** from the saved Team.

Copying a component replaces just that part of the draft. Changes to a saved Team leave copies alone. Save before reloading the window. Revert the editor to discard unsaved edits.

## What gets checked

| Component | Checks |
| --- | --- |
| Context | Start each block with a heading such as `## accessibility`. A populated Team block cannot replace a populated Project Context block of the same name. Blocks expand once in roles. Other Team instructions are appended to each member's brief. |
| Members | Each slot has a unique name, role, host and explicit list of allowed task senders. Local and server models must match an entry in Models. Only Claude Code, Codex, Antigravity and Pi can use a separate Git worktree. |
| Strategy | Each stage has one owner, an objective and a completion criterion. Dependencies must resolve without cycles. Candidate review requires an isolated builder and distinct reviewers with Git access. All selected reviewers must agree. Human verification and merge remain separate. |
| Orchestration | A meeting has a sender, other attendees, an agenda, one or two rounds and a manual or relative schedule. Notifications refer to a member or stage. The supervised Orchestrator starts paused. Its limits apply to its own reviews. |

A role guides a member's behavior. Task permissions affect delegation through Elastic Message. A shared checkout remains writable. A worktree separates Git changes and does not sandbox a process. The preview checks for a Git marker, not the availability of a particular branch, host executable or credential.

## Storage and evaluation

Sona saves named copies in `teams.json` beside `roles.json` in your personal Sona home. It references role and model IDs. It does not copy model credentials, folder settings, telemetry consent, live grants, timers, chat history or completed work. Keep secrets out of written instructions. A conflicting save from another window requires choosing a new name or reopening the current version.

Keep evaluation cases separate from Teams. When comparing two Teams, use the same starting revision, task, independent checks and time and cost limits. This editor does not run comparisons.
