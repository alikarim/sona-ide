/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import './media/elasticMessage.css';
import { addDisposableListener, isAncestor, isHTMLElement } from '../../../../base/browser/dom.js';
import { IButton } from '../../../../base/browser/ui/button/button.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { createWorkbenchDialogOptions } from '../../../browser/parts/dialogs/dialog.js';
import { IHostService } from '../../../services/host/browser/host.js';

export interface IForm {
	close(): void;
	/** Whether the first button can be pressed now. */
	setValid(valid: boolean): void;
	/** Shows it. Answers whether the person pressed the first button. */
	show(shown?: () => void): Promise<boolean>;
}

/** A dialog with fields of its own. The editor's dialog knows only its buttons, so Tab would jump over the fields. */
export function createForm(accessor: ServicesAccessor, title: string, action: string, store: DisposableStore, render: (body: HTMLElement) => void): IForm {
	const layoutService = accessor.get(ILayoutService);
	const options = [accessor.get(IKeybindingService), layoutService, accessor.get(IHostService)] as const;
	let fields: HTMLElement | undefined;
	let button: IButton | undefined;
	let valid = true;
	let active: Dialog | undefined;
	return {
		close: () => active?.dispose(),
		setValid: value => {
			valid = value;
			if (button) {
				button.enabled = value;
			}
		},
		show: async shown => {
			const dialog: Dialog = store.add(new Dialog(layoutService.activeContainer, title, [action, localize('cancel', "Cancel")], createWorkbenchDialogOptions({
				type: 'none',
				cancelId: 1,
				extraClasses: ['sona-start-agent'],
				renderBody: body => {
					fields = body;
					render(body);
					// Keys in the fields are left to them, so this one has to be heard here.
					store.add(addDisposableListener(body, 'keyup', event => { if (event.key === 'Escape') { dialog.dispose(); } }));
				},
				isExternalFocusAllowed: target => !!fields && isHTMLElement(target) && isAncestor(target, fields),
				buttonOptions: [{ styleButton: first => { button = first; first.enabled = valid; } }],
			}, ...options)));
			active = dialog;
			const answer = dialog.show();
			shown?.();
			return (await answer).button === 0;
		},
	};
}
