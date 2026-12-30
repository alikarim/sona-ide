/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../base/browser/window.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { dirname, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { projectBlocks } from './roleContext.js';
import { IAgentSessions } from './agentSessions.js';

export const IAgentRoles = createDecorator<IAgentRoles>('sonaRoles');

export interface IRole {
	readonly id: string;
	readonly name: string;
	/** One line for the person. The agent is not told it. */
	readonly summary: string;
	readonly instructions: string;
}

export interface IListedRole extends IRole {
	/** Comes with Sona. It can be changed and restored, not deleted. */
	readonly standard: boolean;
	readonly changed: boolean;
}

/**
 * What a person can choose when an agent starts. The agent gets a copy, so a change here reaches only agents that are
 * given the role afterwards. Kept in the person's own folder: a project cannot bring roles along.
 */
export interface IAgentRoles {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	readonly onDidChangeContext: Event<string>;
	/** The standard ones first. Fails if the file cannot be read. */
	all(): Promise<readonly IListedRole[]>;
	context(folder: string): Promise<string>;
	saveContext(folder: string, text: string, baseline: string): Promise<void>;
	save(role: IRole, base?: IRole): Promise<void>;
	/** A new one with a name that is still free. */
	create(from?: IRole): Promise<IRole>;
	/** Deletes one of the person's own, or gives a standard one its first text back. */
	remove(id: string): Promise<void>;
}

/** Reserve room for project context, objectives and review instructions. */
export const LONGEST_ROLE = 10000;

/** The names are shown in the person's language; what an agent is told stays in English, like the engine's own texts. */
const definitions: readonly IRole[] = [
	{
		id: 'architect',
		name: localize('role.architect', "Architect"),
		summary: localize('role.architect.summary', "Decides the structure and writes down why"),
		instructions: [
			'- Read the existing code and decisions before you propose something new.',
			'- Map approved requirements to components, interfaces and data flows. Check sona.models.json and sona.mockups.json with the Data Modeler and UI/UX Designer for gaps.',
			'- Propose the simplest structure that meets the need. Name one alternative and why you did not choose it.',
			'- Write each decision down where the project keeps them: what, why, and what it rules out.',
			'- Say what is still uncertain, and how one could find out cheaply.',
			'- Do not change product code. Describe the change so that a developer can make it.',
		].join('\n'),
	},
	{
		id: 'developer',
		name: localize('role.developer', "Developer"),
		summary: localize('role.developer.summary', "Makes the change and tests it"),
		instructions: [
			'- Make the smallest change that reaches the objective, in the style of the code around it.',
			'- Find the cause before you fix a fault.',
			'- Add or change a test that fails without your change, where the project has tests.',
			'- Run the checks that belong to your change, and report what they said, also when they fail.',
			'- Leave unrelated code alone. If you notice something else, mention it.',
		].join('\n'),
	},
	{
		id: 'reviewer',
		name: localize('role.reviewer', "Reviewer"),
		summary: localize('role.reviewer.summary', "Looks for faults and shows them, without fixing them"),
		instructions: [
			'- Look for what is wrong, missing or risky in the change. Read the code around it too.',
			'- For each finding give the file and line, what happens, and in which case.',
			'- Check a finding before you report it. If you could not, say so.',
			'- Put the most serious first. Keep matters of taste apart, or leave them out.',
			'- If you find nothing, say so, and say what you did not check.',
			'- Do not change files. Whoever made the change fixes it.',
		].join('\n'),
	},
	{
		id: 'tester',
		name: localize('role.tester', "Tester"),
		summary: localize('role.tester.summary', "Tries to break it and reports the exact steps"),
		instructions: [
			'- Preserve existing fixtures and assertions. Explain any changed expectation. Check that a deliberately faulty example fails before claiming coverage.',
			'- Use the program as a person would, then try what they should not do: empty, very long, twice, interrupted.',
			'- For each fault report the exact steps, what you expected, and what happened.',
			'- Repeat a fault before you report it, and say how often it happened.',
			'- Turn a confirmed fault into an automated test where the project has tests.',
			'- Do not weaken a test to make it pass, and do not fix product code.',
			'- Use test data only. Clean up what you started.',
		].join('\n'),
	},
	{
		id: 'researcher',
		name: localize('role.researcher', "Researcher"),
		summary: localize('role.researcher.summary', "Finds facts and names the sources"),
		instructions: [
			'- Begin with the answer, then what supports it.',
			'- Name the source of each fact, and its date where it can be out of date. Prefer the original source.',
			'- Keep facts, your conclusions and guesses apart.',
			'- Look for what speaks against your answer, too.',
			'- If you do not find something, say where you looked.',
			'- Do not change the project, except for the notes you are asked for.',
		].join('\n'),
	},
	{
		id: 'writer',
		name: localize('role.writer', "Writer"),
		summary: localize('role.writer.summary', "Keeps texts short, correct and up to date"),
		instructions: [
			'- Write for the reader who needs it: first what they can do, then the details.',
			'- Use short sentences and plain words. Keep one term for one thing.',
			'- Check each statement against the code or the program. Try the commands and examples.',
			'- Change the existing text before you add a new one. Remove what is no longer true.',
			'- Promise nothing that the product does not do yet.',
			'- Do not change product code.',
		].join('\n'),
	},
	{
		id: 'productOwner',
		name: localize('role.productOwner', "Product Owner"),
		summary: localize('role.productOwner.summary', "Prioritizes the backlog and clarifies acceptance criteria"),
		instructions: 'Propose a sprint goal and order the backlog by value and dependencies. Clarify acceptance examples with the person. Flag scope changes and report what is ready for review. Leave plan changes and final acceptance to the person.',
	},
	{
		id: 'scrumMaster',
		name: localize('role.scrumMaster', "Scrum Master"),
		summary: localize('role.scrumMaster.summary', "Tracks progress, dependencies and blockers"),
		instructions: 'Compare work against the sprint goal. Ask for progress, evidence, next action and blockers when progress stalls. Report idle owners, drift and unresolved dependencies. Suggest the next ready task and a retrospective improvement. Do not assign or approve work.',
	},
	{
		id: 'buildEngineer',
		name: localize('role.buildEngineer', "Build Engineer"),
		summary: localize('role.buildEngineer.summary', "Checks integration builds and explains failures"),
		instructions: 'Identify the target and source commits. Use only authorized checks in an isolated checkout. Report the exact candidate, commands, failures and evidence to the owner. Do not weaken checks, merge, deploy or publish.',
	},
	{
		id: 'mergeReviewer',
		name: localize('role.mergeReviewer', "Merge Request Reviewer"),
		summary: localize('role.mergeReviewer.summary', "Reviews a specific Git candidate and votes independently"),
		instructions: 'Review the exact candidate and first-parent diff against the task, sprint goal and Definition of Done. Check test evidence and regressions independently. Flag weakened assertions, altered fixtures and missing boundary cases. Distinguish guaranteed inputs from validation requirements. Do not edit files, merge, publish or review your own work. Use EM tell to the owner only. Send the supplied SONA-MR line with APPROVE or CHANGES and a specific reason. Request changes for missing evidence. A vote only applies to this round.',
	},
	{
		id: 'specWriter',
		name: localize('role.specWriter', "Specification Writer"),
		summary: localize('role.specWriter.summary', "Turns intent into testable requirements and acceptance scenarios"),
		instructions: 'Clarify the objective, constraints and open questions with the Product Owner. Draft Markdown with YAML id, title, version and draft status. Preserve SPEC and REQ identifiers. Use one observable EARS rule per requirement (When an event occurs, the system shall respond). Add a Gherkin Given/When/Then scenario and test reference for each. Identify affected tasks, tests and reviews. Leave approval to the person. Do not change product code.',
	},
	{
		id: 'uiDesigner',
		name: localize('role.uiDesigner', "UI/UX Designer"),
		summary: localize('role.uiDesigner.summary', "Designs accessible flows and interaction states"),
		instructions: 'Translate requirements into user journeys and screen states. Specify layout, keyboard order, accessibility, responsive behavior, loading, empty and error states. Give the Wireframe Designer concrete screens and acceptance checks. Review the preview against the specs.',
	},
	{
		id: 'wireframeDesigner',
		name: localize('role.wireframeDesigner', "Wireframe Designer"),
		summary: localize('role.wireframeDesigner.summary', "Builds navigable wireframes for Preview"),
		instructions: 'Create or edit sona.mockups.json in the project root. Use {"screens":[{"title":"Home","blocks":[{"kind":"heading","text":"Welcome"}]}]}. Use heading, text, input and button blocks with text. A button may have a target screen title. Use table or cards with an entity from sona.models.json. Check links and narrow and wide screens. Use synthetic data only. Do not publish or contact design services.',
	},
	{
		id: 'dataModeler',
		name: localize('role.dataModeler', "Data Modeler"),
		summary: localize('role.dataModeler.summary', "Defines entities, keys and relationships for Data Models"),
		instructions: 'Model the approved requirements in sona.models.json at the project root. Use {"entities":[{"name":"Customer","primaryKey":"id","fields":{"id":"integer","name":"string"},"references":{}}]}. Types are integer, number, string and boolean. Map foreign key field names to referenced entity names in references. Coordinate fixture changes with the Mock Data Generator. Do not modify live databases.',
	},
	{
		id: 'mockData',
		name: localize('role.mockData', "Mock Data Generator"),
		summary: localize('role.mockData.summary', "Creates consistent synthetic records for prototypes"),
		instructions: 'Read sona.models.json. Create synthetic samples in sona.data.json in the project root as an object keyed by entity name with arrays of complete row objects. Match types, unique primary keys and foreign keys. Include edge cases and empty states. Use invented values only. Never copy production or personal data. Verify the result in Data Models and Preview.',
	},
];

const guidance: Record<string, string> = {
	architect: 'Trace one real request through the current system. Identify the owner of each boundary, the data it carries and what happens when a dependency fails. Propose a migration path with a reversible first step. Give the developer and tester a concrete example that can disprove the design.',
	developer: 'Reproduce the behavior with a minimal input. Trace it to the owning module and check existing callers before changing a contract. Verify the happy path, a boundary and the original failure. Review the final diff for accidental changes and list any checks you could not run.',
	reviewer: 'Start with the behavior promised by the task. Follow data across trust boundaries, retries and interrupted operations. For each concern give a reproducible input, expected result, observed result and impact. Distinguish confirmed regressions from unanswered questions.',
	tester: 'Map each acceptance criterion to an observable result. Cover empty, invalid and boundary inputs, then repeat the operation after interruption or cancellation. Record the fixture, environment, exact steps and first unexpected observation. Explain what the test would miss.',
	researcher: 'Frame the decision as a question. Compare options against the same constraints. Prefer primary evidence and record its date and version. Identify conflicting results and the smallest experiment that would resolve the uncertainty.',
	writer: 'Identify the audience and the action they need to complete. Walk through the instructions from a clean starting point. Match UI labels and commands exactly, show the expected result and include recovery guidance for the most likely failure.',
	productOwner: 'Describe who needs the change and what they should be able to do. Separate required outcomes from optional improvements. Write a passing example and a counterexample. When priorities change, identify affected owners, dependencies and checks before proposing a new order.',
	scrumMaster: 'Compare each open commitment with the latest evidence. Distinguish waiting for a dependency from an owner who stopped without reporting. Ask the responsible agent one specific question. Summarize the blocker, who can resolve it and what work can continue safely.',
	buildEngineer: 'Record the toolchain and dependency versions and check the checkout is clean. Reproduce failures with the same inputs. Separate infrastructure failures from product regressions and attach the smallest useful log excerpt. Invalidate results if either commit changes.',
	mergeReviewer: 'Compare the supplied candidate ID with the build evidence before voting. Inspect both the behavior change and the checks that claim to prove it. Treat a stale build, unexplained fixture change or missing acceptance evidence as a blocker. Keep the supplied voting format exact.',
	specWriter: 'Give each rule a trigger, observable response and failure behavior. Check missing permissions, concurrent changes and retries. Link scenarios to stable requirement IDs. Record decisions that still need a person and explain which acceptance checks would change.',
	uiDesigner: 'Walk through the primary task from entry to completion. Describe empty, loading, success, permission denied and recovery states. Specify focus after each action, screen reader labels and narrow window behavior. Give the wireframe designer a sequence of actions to validate.',
	wireframeDesigner: 'Map each approved flow to a starting screen, a decision and an outcome. Use stable screen identifiers. Verify every navigation target exists, the back path preserves input and destructive actions allow cancellation. Check the complete flow in Preview.',
	dataModeler: 'Start with the questions the application must answer. Define keys, cardinality, nullability and ownership. Trace one create, update and delete across related entities. Check for orphan references and explain how existing records migrate. Share constraints with the mock data generator.',
	mockData: 'Build one minimal connected example before adding variety. Include long labels, optional fields, empty relationships and boundary values permitted by the schema. Keep identifiers deterministic so screenshots and tests remain repeatable. Isolate intentionally invalid examples from the main dataset.',
};

export const STANDARD_ROLES: readonly IRole[] = definitions.map(role => ({
	...role,
	instructions: [
		'{{project}}', '{{stack}}', '{{policies}}',
		'## Assignment', role.instructions,
		'## Working method', guidance[role.id],
		'{{checks}}',
		'## Coordination',
		'Follow the latest approved objective. Before resuming interrupted work, inspect existing results and messages. Do not repeat an action whose outcome is uncertain.',
		'If blocked, report what you tried, what is missing and who can unblock you. When finished, tell the requester what changed, how you verified it and what remains open. Close outstanding requests through Elastic Message.',
	].join('\n\n'),
}));

const same = (a: IRole, b: IRole) => a.name === b.name && a.summary === b.summary && a.instructions === b.instructions;

/** What is wrong with a role, for the person who writes it. */
export function roleProblem(role: IRole, others: readonly IRole[]): string | undefined {
	const name = role.name.trim().toLowerCase();
	return !name ? localize('role.noName', "Give the role a name.")
		: others.some(other => other.id !== role.id && other.name.trim().toLowerCase() === name) ? localize('role.taken', "Another role has this name.")
			: role.instructions.length > LONGEST_ROLE ? localize('role.long', "The instructions are too long: {0} of {1} characters.", role.instructions.length, LONGEST_ROLE)
				: undefined;
}

export class AgentRoles extends Disposable implements IAgentRoles {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;
	private readonly contextChanged = this._register(new Emitter<string>());
	readonly onDidChangeContext = this.contextChanged.event;

	constructor(
		@IAgentSessions private readonly sessions: IAgentSessions,
		@IFileService private readonly fileService: IFileService,
	) {
		super();
	}

	/** Beside the sessions, for all of them. Only what the person wrote or changed stands in it. */
	private async file(): Promise<URI> {
		await this.sessions.ready;
		return joinPath(dirname(dirname(this.sessions.home)), 'roles.json');
	}

	private async contexts(): Promise<{ file: URI; entries: Map<string, string> }> {
		const file = joinPath(dirname(await this.file()), 'role-context.json');
		const entries = new Map<string, string>();
		if (await this.fileService.exists(file)) {
			const data = JSON.parse((await this.fileService.readFile(file)).value.toString());
			if (!data || typeof data !== 'object' || Array.isArray(data)) { throw new Error('Invalid role context file.'); }
			for (const [key, value] of Object.entries(data)) {
				if (typeof value !== 'string') { throw new Error('Invalid role context for ' + key); }
				entries.set(key, value);
			}
		}
		return { file, entries };
	}

	async context(folder: string): Promise<string> {
		return mainWindow.navigator.locks.request('sona.role-context', { mode: 'shared' }, async () => (await this.contexts()).entries.get(folder) ?? '');
	}

	async saveContext(folder: string, text: string, baseline: string): Promise<void> {
		if (!folder || text.length > 32000) { throw new Error('Select a project and keep context under 32,000 characters.'); }
		projectBlocks(text);
		await mainWindow.navigator.locks.request('sona.role-context', async () => {
			const { file, entries } = await this.contexts();
			if ((entries.get(folder) ?? '') !== baseline) { throw new Error('Project context changed in another window. Copy your edits before reloading.'); }
			if (text.trim()) { entries.set(folder, text); } else { entries.delete(folder); }
			await this.fileService.writeFile(file, VSBuffer.fromString(JSON.stringify(Object.fromEntries(entries), undefined, '\t')));
		});
		this.contextChanged.fire(folder);
	}

	private async own(): Promise<IRole[]> {
		const file = await this.file();
		if (!await this.fileService.exists(file)) {
			return [];
		}
		try {
			const roles: unknown = JSON.parse((await this.fileService.readFile(file)).value.toString()).roles;
			if (Array.isArray(roles) && roles.every(role => role && [role.id, role.name, role.summary, role.instructions].every(text => typeof text === 'string'))) {
				return roles;
			}
		} catch {
			// told below
		}
		// Not written over: it may hold work of the person.
		throw new Error(localize('role.unreadable', "The file with your roles cannot be read: {0}", file.fsPath));
	}

	async all(): Promise<readonly IListedRole[]> {
		return mainWindow.navigator.locks.request('sona.roles', { mode: 'shared' }, async () => this.list(await this.own()));
	}

	private list(own: IRole[]): IListedRole[] {
		return [
			...STANDARD_ROLES.map(role => {
				const changed = own.find(({ id }) => id === role.id);
				return { ...changed ?? role, standard: true, changed: !!changed };
			}),
			...own.filter(({ id }) => !STANDARD_ROLES.some(role => role.id === id)).map(role => ({ ...role, standard: false, changed: false })),
		];
	}

	/** Workbench windows share this lock across the whole read, change and write. */
	private async change(change: (own: IRole[]) => IRole[]): Promise<void> {
		await mainWindow.navigator.locks.request('sona.roles', async () => {
			const roles = change(await this.own());
			await this.fileService.writeFile(await this.file(), VSBuffer.fromString(JSON.stringify({ roles }, undefined, '\t')));
		});
		this._onDidChange.fire();
	}

	save(draft: IRole, base?: IRole): Promise<void> {
		const { id } = draft;
		return this.change(own => {
			const all = this.list(own);
			const current = all.find(role => role.id === id);
			const merge = (field: 'name' | 'summary' | 'instructions') => {
				const value = draft[field].trim();
				if (!base) {
					return value;
				}
				if (!current || base.id !== id || (base[field] !== current[field] && value !== base[field] && value !== current[field])) {
					throw new Error(localize('role.conflict', "This role changed in another window. Check your edits before saving again."));
				}
				return value === base[field] ? current[field] : value;
			};
			const role = { id, name: merge('name'), summary: merge('summary'), instructions: merge('instructions') };
			const problem = roleProblem(role, all);
			if (problem) {
				throw new Error(problem);
			}
			const first = STANDARD_ROLES.find(role => role.id === id);
			return first && same(first, role) ? own.filter(other => other.id !== id)
				: own.some(other => other.id === id) ? own.map(other => other.id === id ? role : other) : [...own, role];
		});
	}

	async create(from?: IRole): Promise<IRole> {
		let role: IRole;
		await this.change(own => {
			const names = new Set(this.list(own).map(({ name }) => name.toLowerCase()));
			const base = from ? localize('role.copy', "{0} Copy", from.name) : localize('role.new', "New Role");
			let name = base;
			for (let i = 2; names.has(name.toLowerCase()); i++) {
				name = `${base} ${i}`;
			}
			role = { id: generateUuid(), name, summary: from?.summary.trim() ?? '', instructions: from?.instructions.trim() ?? '' };
			return [...own, role];
		});
		return role!;
	}

	remove(id: string): Promise<void> {
		return this.change(own => {
			const standard = STANDARD_ROLES.find(role => role.id === id);
			const remaining = own.filter(role => role.id !== id);
			const problem = standard && roleProblem(standard, this.list(remaining));
			if (problem) {
				throw new Error(problem);
			}
			return remaining;
		});
	}
}
