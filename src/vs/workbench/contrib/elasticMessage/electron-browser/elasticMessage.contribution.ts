/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import { ELASTIC_MESSAGE_CHANNEL, IElasticMessageService } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { registerSharedProcessRemoteService } from '../../../../platform/ipc/electron-browser/services.js';
import '../browser/elasticMessage.contribution.js';

registerSharedProcessRemoteService(IElasticMessageService, ELASTIC_MESSAGE_CHANNEL);
