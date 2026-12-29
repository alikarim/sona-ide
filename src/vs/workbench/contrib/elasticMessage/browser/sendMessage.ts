// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { Codicon } from '../../../../base/common/codicons.js';
import { localize2 } from '../../../../nls.js';
import { Action2, MenuId } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IElasticMessageService, IEmAgent, IEmDraft } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IAgentSessions } from './agentSessions.js';
import { displayName, hostLabel, IElasticMessageModel } from './elasticMessageModel.js';

export function parseDraft(line: string, agents: readonly IEmAgent[]): IEmDraft | string {
	const match = /^(?:\/(ask|tell|task)\s+@?|@)([a-z][a-z0-9-]*)(?:\s+([\s\S]+))?$/i.exec(line.trim());
	if (!match?.[3]) { return 'Use /ask name question, /tell name update, /task name work or @name question.'; }
	const target = match[2].toLowerCase();
	const exact = agents.find(a => a.name === target);
	const choices = exact ? [exact] : agents.filter(a => a.host === target && a.state !== 'gone');
	if (!choices.length || choices[0].state === 'gone') { return 'No active recipient named ' + target + '.'; }
	if (choices.length !== 1) { return 'Choose a recipient by name — ' + choices.map(a => a.name).join(', '); }
	if (match[3].length > 4000) { return 'Keep the message within 4,000 characters.'; }
	return { kind: (match[1]?.toLowerCase() ?? 'ask') as IEmDraft['kind'], to: choices[0].name, text: match[3] };
}

export class SendMessageAction extends Action2 {
	constructor() {
		super({
			id: 'elasticMessage.sendMessage', title: localize2('em.send', "Send Message..."),
			category: localize2('agents', "Agents"), icon: Codicon.mail, f1: true,
			menu: { id: MenuId.ViewContainerTitle, group: 'navigation', when: ContextKeyExpr.equals('viewContainer', 'workbench.view.elasticMessage') },
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const model = accessor.get(IElasticMessageModel);
		const sessions = accessor.get(IAgentSessions);
		const engine = accessor.get(IElasticMessageService);
		const quick = accessor.get(IQuickInputService);
		const dialogs = accessor.get(IDialogService);
		const notifications = accessor.get(INotificationService);
		const session = sessions.id;
		const agents = model.state.agents.filter(a => a.state !== 'gone' && a.pid);
		if (agents.length < 2) { notifications.info('Start at least two agents in this session.'); return; }
		const choice = await quick.pick(agents.map(a => ({ label: displayName(a.name), description: hostLabel(a.host), agent: a })), { placeHolder: 'Send through which agent?' });
		if (!choice) { return; }
		const from = choice.agent;
		const others = agents.filter(a => a.name !== from.name);
		const input = await quick.input({
			placeHolder: '/ask name question · /tell name update · /task name work · @name question',
			prompt: 'From ' + from.name + ' to ' + others.map(a => a.name).join(', '),
			validateInput: async line => { const parsed = parseDraft(line, others); return typeof parsed === 'string' ? parsed : undefined; }
		});
		if (!input) { return; }
		const draft = parseDraft(input, others);
		if (typeof draft === 'string') { throw new Error(draft); }
		const verb = { ask: 'Ask', tell: 'Tell', task: 'Assign work to' }[draft.kind];
		if (!(await dialogs.confirm({ message: verb + ' ' + draft.to + ' as ' + from.name + '?', detail: draft.text, primaryButton: 'Send' })).confirmed) { return; }
		const recipient = others.find(a => a.name === draft.to)!;
		if (session !== sessions.id || !model.state.agents.some(a => a.name === recipient.name && a.pid === recipient.pid && a.state !== 'gone')) {
			throw new Error('Session or recipient changed. Check Agents and try again.');
		}
		const id = await engine.sendDraft(session, from.name, from.pid!, draft);
		notifications.info('EM accepted ' + id + ' for ' + draft.to + '. Follow it in Conversations.');
	}
}
