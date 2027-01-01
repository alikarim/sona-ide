# Teams

Open **Project → Teams** to save a reusable setup. Choose **Review pair** for a bug fix or **Frontend feature** for a design stage followed by implementation, a kickoff and a notification. **Planning pair** works without a Git checkout.

You can save a Team or an individual component without opening a folder. Project and host checks apply when you start the Team. Previewing and saving leave your active session unchanged.

## Try a change

1. Open a Git repository at its root. Select **Frontend feature**. Under **Members**, the builder has a separate worktree and accepts tasks from `@lead`. The reviewer accepts no tasks.
2. Rename the lead to `designer`. Check the sender in **Orchestration** and the first owner in **Strategy**. Both now refer to `@designer`. Written prompts keep their original text.
3. In **Orchestration**, choose **Recurring** for the kickoff and set **Every (minutes)** to 45. Choose **Save component…** to give this setup a name.
4. Choose **Save Team as…** to keep the whole Team. Use **Save** to update a personal Team or **Save as…** to make a copy.
5. Select **Review pair**. Under **Orchestration**, choose **Use from…** and pick your saved setup. Resolve the missing sender and stage before saving the complete Team. Choose a sender, remove that sender from the attendee list and change the notification target to the available stage. Alternatively, copy matching **Members** and **Strategy** from the saved Team.

Copying a component replaces just that part of the draft. To update a saved component, use its existing name and confirm **Overwrite**. **Delete component…** and **Delete Team…** ask for confirmation. Existing copies and sessions keep their settings. Save before reloading the window. Revert the editor to discard unsaved edits.

## Start and restore a Team

1. In a trusted local project, open **Project → Teams**. Select a Team, then choose **Start Team…**. You can also run **Agents: Start Team** and pick a Team or your current draft. Use a new session if this one already has agents, a plan or automation.
2. Review each member’s host, role instructions, checkout and task senders. Change a provider or select a configured model for this launch. The personal library keeps its original choices. Check the proposal for the plan, merge branches, meetings, notifications and review budget.
3. Choose **Start N members**. Sona rechecks the proposal before saving the roster, plan and approved setup together. It prepares all requested worktrees and briefs before opening terminals. Check **Agents** for provider startup or sign-in prompts.
4. Assign the first objective in **Plan**. Task senders are allowed to delegate through Elastic Message. **Remind once** applies when a Plan objective is assigned. A shared checkout allows edits. Worktrees separate Git changes but processes still run with your account permissions.
5. Review and enable the desired rules in **Automation**. Meetings, notifications and the Orchestrator start paused. A scheduled meeting uses the launch time as its origin. Review the next run before enabling it. For a paired meeting choose `@sona` and connect as sona in Chat for the project. You can also select a worker sender. Pairing approvals stay out of the template. Configure a review model before using the Orchestrator.

Preflight checks the folder, trust, bindings, host executables, configured model references and required key environment variables. For isolated members it checks Git, the current commit and reserved worktree locations. Candidate review uses the current named branch as its target. Provider sign-in, quota and successful model loading can still fail during startup.

If setup stops, inspect **Agents** and the worktrees. Sona keeps the saved session and any prepared checkouts. Fix the reported problem, then select **Resume launch…** in **Teams**. This action offers only members whose terminal launch was not attempted. Inspect an attempted terminal before restarting that member individually. Sona leaves existing worktrees and running members in place.

**Continue Session** uses the saved providers, task senders, instructions and worktrees for members recorded as running. Edits to your Team library affect future launches. Changes you make to the session’s plan or automation stay with that session.

## Save a session as a Team

Use **Agents: Save Session as Team** or **Save Session as Team…** on the Teams page. Review the draft, then choose **Save Team as…**. Capture works with one project folder at a time. It copies the current roster, role and model references, task sender choices, Team context, plan stages and dependencies, review seats, meetings, supported notifications and supervised review preferences. Check missing roles, owners and references to removed members before saving.

A recurring meeting keeps its interval. A future one-time meeting keeps the remaining delay rounded up to whole minutes. An elapsed one-time meeting becomes manual. Notifications can target a member becoming idle or rate limited, or a stage becoming unblocked or completed. The draft lists skipped rules. Individual briefs, Project Context, adopted specs, deadlines, run history, votes, worktree paths and session identifiers stay out of the copy. Review free text such as task names, agendas and prompts for project-specific information before reuse.

## What gets checked

| Component | Checks |
| --- | --- |
| Context | Start each block with a heading such as `## accessibility`. A populated Team block cannot replace a populated Project Context block of the same name. Blocks expand once in roles. Other Team instructions are appended to each member's brief. |
| Members | Each slot has a unique name, role, host and explicit list of allowed task senders. Local and server models must match an entry in Models. Only Claude Code, Codex, Antigravity and Pi can use a separate Git worktree. |
| Strategy | Each stage has one owner, an objective and a completion criterion. Dependencies must resolve without cycles. Candidate review requires an isolated builder and distinct reviewers with Git access and the Merge Request Reviewer role. All selected reviewers must agree. Human verification and merge remain separate. |
| Orchestration | A meeting has a sender, other attendees, a human or Orchestrator facilitator, an agenda, one or two rounds and a manual or relative schedule. Notifications refer to a member or stage. The supervised Orchestrator starts paused. Its limits apply to its own reviews. |

## Storage and evaluation

Sona saves named copies in `teams.json` beside `roles.json` in your personal Sona home. The file is a private library. Its format may change. It references role and model IDs. It does not copy model credentials, folder settings, telemetry consent, live grants, timers, chat history or completed work. Keep secrets out of written instructions. Other open Teams editors refresh their lists while keeping unsaved drafts. A conflicting save from another window requires choosing a new name or reopening the current version.

Keep evaluation cases separate from Teams. When comparing two Teams, use the same starting revision, task, independent checks and time and cost limits. This editor does not run comparisons.
