/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

export interface IReviewResponse {
	readonly truncated?: boolean;
	readonly text: string;
	readonly tokens?: number;
	readonly cost?: number;
}

export interface IModelSettings {
	folder: string;
	context: number;
	cacheMiB: number;
	budgetGiB: number;
	slots: number;
	idleMinutes: number;
	temperature: number;
	prompt: string;
	/** Explicitly configured OpenAI-compatible chat servers. No credentials on disk. */
	endpoints: { url: string; model: string; keyEnv: string }[];
}

export interface IInferenceModel {
	id: string;
	name: string;
	path: string;
	runtime: 'llama.cpp' | 'MLX' | 'API';
	bytes: number;
	loaded: boolean;
	active: number;
	queued: number;
	requests: number;
}

export interface IModelCatalog {
	settings: IModelSettings;
	directory: string;
	models: IInferenceModel[];
	warnings: string[];
}
