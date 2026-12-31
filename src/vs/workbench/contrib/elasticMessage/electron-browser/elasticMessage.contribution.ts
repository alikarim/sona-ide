/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import { hasWindow } from '../../../../base/browser/dom.js';
import { Event } from '../../../../base/common/event.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { IOperatorWindows } from '../browser/clientAccess.js';
import { ELASTIC_MESSAGE_CHANNEL, IElasticMessageService } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { registerSharedProcessRemoteService } from '../../../../platform/ipc/electron-browser/services.js';
import '../browser/elasticMessage.contribution.js';

registerSharedProcessRemoteService(IElasticMessageService, ELASTIC_MESSAGE_CHANNEL);

// A different project window cancels approval. Looking at notes in another app does not.
class OperatorWindows implements IOperatorWindows {
	declare readonly _serviceBrand: undefined;
	readonly onDidSwitch: Event<void>;
	constructor(@INativeHostService native: INativeHostService) {
		this.onDidSwitch = Event.map(Event.filter(native.onDidFocusMainOrAuxiliaryWindow, id => !hasWindow(id)), () => undefined);
	}
}
registerSingleton(IOperatorWindows, OperatorWindows, InstantiationType.Delayed);
