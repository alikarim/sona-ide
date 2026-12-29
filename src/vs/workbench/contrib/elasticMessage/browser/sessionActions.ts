/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { fromNow } from '../../../../base/common/date.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { basename } from '../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { WorkbenchStateContext } from '../../../common/contextkeys.js';
import { IAgentSessions, IEarlierSession } from './agentSessions.js';
import { displayName, hostLabel } from './elasticMessageModel.js';

export const NEW_SESSION = 'elasticMessage.newSession';
export const CONTINUE_SESSION = 'elasticMessage.continueSession';

const category = localize2('agents', "Agents");
const inAgents = ContextKeyExpr.equals('viewContainer', 'workbench.view.elasticMessage');
const hasProject = WorkbenchStateContext.notEqualsTo('empty');

export class NewSessionAction extends Action2 {
	constructor() {
		super({
			id: NEW_SESSION,
			title: localize2('newSession', "New Session"),
			category,
			f1: true,
			precondition: hasProject,
			menu: [
				{ id: MenuId.ViewContainerTitle, group: '1_sessions', order: 1, when: ContextKeyExpr.and(inAgents, hasProject) },
				{ id: MenuId.MenubarFileMenu, group: '1_new', order: 9 },
			],
		});
	}

	run(accessor: ServicesAccessor): Promise<void> {
		return accessor.get(IAgentSessions).openNew();
	}
}

interface ISessionItem extends IQuickPickItem {
	readonly session: IEarlierSession;
}

export class ContinueSessionAction extends Action2 {
	constructor() {
		super({
			id: CONTINUE_SESSION,
			title: localize2('continueSession', "Continue Session..."),
			category,
			f1: true,
			menu: [
				{ id: MenuId.ViewContainerTitle, group: '1_sessions', order: 2, when: inAgents },
				{ id: MenuId.MenubarFileMenu, group: '1_new', order: 10 },
			],
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const sessions = accessor.get(IAgentSessions);
		const dialogService = accessor.get(IDialogService);
		const notificationService = accessor.get(INotificationService);
		const quickInputService = accessor.get(IQuickInputService);
		const items = async () => (await sessions.earlier()).map(item);
		const first = await items();
		if (!first.length) {
			notificationService.info(localize('noSessions', "There is no earlier session. One is kept when you save a plan or start an agent."));
			return;
		}
		const store = new DisposableStore();
		const pick = store.add(quickInputService.createQuickPick<ISessionItem>());
		pick.placeholder = localize('chooseSession', "Choose a session to continue");
		pick.matchOnDescription = true;
		pick.items = first;
		const failed = (error: unknown) => notificationService.error(error instanceof Error ? error : String(error));
		store.add(pick.onDidAccept(() => {
			const session = pick.selectedItems.at(0)?.session;
			pick.hide();
			if (session?.open) {
				notificationService.info(localize('isOpen', "This session is open in another window."));
			} else if (session) {
				sessions.continue(session).catch(failed);
			}
		}));
		store.add(pick.onDidTriggerItemButton(async ({ item: { session, label } }) => {
			pick.ignoreFocusOut = true;
			const { confirmed } = await dialogService.confirm({
				type: 'warning',
				message: localize('delete.ask', "Delete the session with {0}?", label),
				detail: localize('delete.detail', "Its plan, messages and open requests are deleted for good. Files of the project, and what Claude Code or Codex keep themselves, stay."),
				primaryButton: localize('delete', "Delete"),
			});
			if (confirmed) {
				await sessions.delete(session.id).catch(failed);
				pick.items = await items();
			}
			pick.ignoreFocusOut = false;
			if (!pick.items.length) {
				pick.hide();
			}
		}));
		store.add(pick.onDidHide(() => store.dispose()));
		pick.show();
	}
}

function item(session: IEarlierSession): ISessionItem {
	const names = session.agents.map(({ name }) => name).filter(name => !session.removed.includes(name));
	return {
		session,
		label: (names.length ? names : session.agents.map(({ name }) => name)).map(displayName).join(', ') || session.goal || session.plan?.tasks[0]?.title || localize('noAgents', "No Agents"),
		description: [session.folders.map(folder => basename(URI.parse(folder))).join(', '), fromNow(session.used, true), ...session.open ? [localize('open', "open in another window")] : []].join(' · '),
		tooltip: session.folders.map(folder => URI.parse(folder).fsPath).join('\n'),
		// What starts again, and with which permission
		detail: session.agents.filter(({ name }) => session.running.includes(name)).map(({ name, host, tasksFrom }) => tasksFrom.length
			? localize('starts.tasks', "{0}: {1}, takes tasks from {2}", displayName(name), hostLabel(host), tasksFrom.map(displayName).join(', '))
			: localize('starts', "{0}: {1}", displayName(name), hostLabel(host))).join(' · ') || undefined,
		buttons: session.open ? [] : [{ iconClass: ThemeIcon.asClassName(Codicon.trash), tooltip: localize('delete', "Delete") }],
	};
}
