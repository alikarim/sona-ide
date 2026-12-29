/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import { Dimension } from '../../../../base/browser/dom.js';
import { DisposableMap } from '../../../../base/common/lifecycle.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { ViewPane } from '../../../browser/parts/views/viewPane.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { IAddedViewDescriptorRef, IViewDescriptorService } from '../../../common/views.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { IWorkbenchLayoutService } from '../../../services/layout/browser/layoutService.js';
import { ElasticMessageView } from './elasticMessageViews.js';

/** About one and a half rows: enough to see that there is more. */
const LEAST = 66;

function headerOf(pane: ViewPane): number {
	return pane.minimumSize - (pane.isExpanded() ? pane.minimumBodySize : 0);
}

/** Gives each section the height of what it holds and the rest to the conversations. A section that a person made smaller stays so. */
export class AgentsContainer extends ViewPaneContainer {

	static readonly ID = 'workbench.view.elasticMessage';

	private readonly listeners = this._register(new DisposableMap<string>());
	private readonly byHand = new Set<string>();
	private fitting = false;
	private again = false;

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@IConfigurationService configurationService: IConfigurationService,
		@IWorkbenchLayoutService layoutService: IWorkbenchLayoutService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@ITelemetryService telemetryService: ITelemetryService,
		@IExtensionService extensionService: IExtensionService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IWorkspaceContextService contextService: IWorkspaceContextService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@ILogService logService: ILogService,
	) {
		super(AgentsContainer.ID, { mergeViewWithContainerWhenSingleView: true }, instantiationService, configurationService, layoutService, contextMenuService, telemetryService, extensionService, themeService, storageService, contextService, viewDescriptorService, logService);
	}

	override create(parent: HTMLElement): void {
		super.create(parent);
		this._register(this.onDidSashChange(() => {
			for (const pane of this.sections()) {
				if (pane.isExpanded() && !pane.takesRest) {
					if (this.getPaneSize(pane) < headerOf(pane) + pane.contentHeight) {
						this.byHand.add(pane.id);
					} else {
						this.byHand.delete(pane.id);
					}
				}
			}
		}));
	}

	protected override onDidAddViewDescriptors(added: IAddedViewDescriptorRef[]): ViewPane[] {
		const panes = super.onDidAddViewDescriptors(added);
		for (const pane of panes) {
			if (pane instanceof ElasticMessageView) {
				this.listeners.set(pane.id, pane.onDidChangeContentHeight(() => this.fit()));
			}
		}
		this.fit();
		return panes;
	}

	override layout(dimension: Dimension): void {
		super.layout(dimension);
		this.fit();
	}

	private sections(): ElasticMessageView[] {
		return this.panes.filter(pane => pane instanceof ElasticMessageView);
	}

	private fit(): void {
		if (this.fitting) {
			this.again = true; // a new width can change how many lines a title takes
			return;
		}
		this.fitting = true;
		try {
			for (let i = 0; i < 3 && (i === 0 || this.again); i++) {
				this.again = false;
				for (const pane of this.sections()) {
					const height = pane.contentHeight;
					pane.minimumBodySize = pane.takesRest ? LEAST : Math.min(height, LEAST);
					if (!pane.takesRest) {
						pane.maximumBodySize = height;
						if (pane.isExpanded() && !this.byHand.has(pane.id)) {
							this.resizePane(pane, headerOf(pane) + height);
						}
					}
				}
			}
		} finally {
			this.fitting = false;
		}
	}
}
