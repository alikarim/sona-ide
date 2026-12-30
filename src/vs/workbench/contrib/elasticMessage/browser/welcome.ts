/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import './media/elasticMessage.css';
import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { ActionBar, ActionsOrientation } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Action } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { WatermarkActionViewItem } from '../../../browser/parts/editor/editorGroupWatermark.js';
import { HOSTS } from './agentNames.js';
import { START_AGENT } from './agentTerminals.js';
import { CONTINUE_SESSION, NEW_SESSION } from './sessionActions.js';

const OPEN_PROJECT = 'workbench.action.files.openFileFolder';

/** Fills the empty editor area under the swan. It goes when the first editor or agent opens. */
export class Welcome extends Disposable {

	private readonly rendered = this._register(new DisposableStore());

	constructor(
		container: HTMLElement,
		@ICommandService private readonly commandService: ICommandService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
	) {
		super();
		const root = append(container, $('.sona-welcome'));
		this._register(keybindingService.onDidUpdateKeybindings(() => this.render(root)));
		this._register(workspaceContextService.onDidChangeWorkspaceFolders(() => this.render(root)));
		this.render(root);
	}

	private render(root: HTMLElement): void {
		this.rendered.clear();
		clearNode(root);
		append(root, $('h1', undefined, localize('sona', "Sona")));
		append(root, $('p', undefined, localize('tagline', "Your agents. One workspace.")));

		const cards = append(root, $('.cards'));
		if (!this.workspaceContextService.getWorkspace().folders.length) {
			this.card(cards, localize('openProject', "Open Project"), localize('openProject.why', "Agents work in its folder"), 'folder-opened', () => this.commandService.executeCommand(OPEN_PROJECT));
		} else {
			for (const host of HOSTS) {
				this.card(cards, host.label, localize('startAgent', "Start Agent"), 'add', () => this.commandService.executeCommand(START_AGENT, host.id));
			}
		}

		const shortcuts = [
			{ id: OPEN_PROJECT, label: localize('open', "Open Project"), icon: Codicon.folderOpened },
			{ id: CONTINUE_SESSION, label: localize('continueSession', "Continue Session"), icon: Codicon.history },
			...!this.workspaceContextService.getWorkspace().folders.length ? [] : [{ id: NEW_SESSION, label: localize('newSession', "New Session"), icon: Codicon.emptyWindow }],
			{ id: 'workbench.action.showCommands', label: localize('commands', "Show Commands"), icon: Codicon.listSelection },
			{ id: 'workbench.action.terminal.toggleTerminal', label: localize('terminal', "Open Terminal"), icon: Codicon.terminal },
		];
		const bar = this.rendered.add(new ActionBar(append(root, $('.watermark-box')), {
			orientation: ActionsOrientation.VERTICAL,
			ariaLabel: localize('shortcuts', "Shortcuts"),
			actionViewItemProvider: action => this.instantiationService.createInstance(WatermarkActionViewItem, action, shortcuts.find(({ id }) => id === action.id)!.icon, this.keybindingService.lookupKeybinding(action.id)),
		}));
		for (const { id, label } of shortcuts) {
			bar.push(this.rendered.add(new Action(id, label, undefined, true, () => this.commandService.executeCommand(id))));
		}
	}

	private card(container: HTMLElement, title: string, description: string, icon: string, run: () => void): void {
		const button = this.rendered.add(new Button(container, { ...defaultButtonStyles, secondary: true, supportIcons: true, ariaLabel: `${title}, ${description}` }));
		button.element.classList.add('card');
		append(button.element, $('span.title', undefined, title));
		append(button.element, $('span.what', undefined, $(`span.codicon.codicon-${icon}`, { 'aria-hidden': 'true' }), description));
		this.rendered.add(button.onDidClick(run));
	}
}
