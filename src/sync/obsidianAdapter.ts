import { CommonTask, SyncChange } from "./types";
import {
	ObsidianTask,
	TaskWithBody,
	ObsidianTasksWrapper,
} from "../tasks/obsidianTasksWrapper";
import { ObsidianMapper } from "../tasks/obsidianMapper";
import { generateTaskId } from "../utils/taskIdGenerator";
import { stripTagIdentifier } from "../utils/tagIdentifier";
import { isSubtaskLine } from "../tasks/noteStructure";

export type { TaskWithBody } from "../tasks/obsidianTasksWrapper";

export interface ApplyChangesResult {
	completionRemappings: Array<{ oldTaskId: string; newTaskId: string }>;
}

/** Subtask lines in a description mirror the note; the note keeps its own. */
function withoutSubtaskLines(task: CommonTask): CommonTask {
	if (!task.body) return task;
	const body = task.body.split('\n').filter(line => !isSubtaskLine(line)).join('\n');
	return body === task.body ? task : { ...task, body };
}

export type HeadingDateField = 'scheduled' | 'due' | 'none';

const HEADING_DATE_PROPERTY = {
	scheduled: 'scheduledDate',
	due: 'dueDate',
} as const;

export interface ObsidianSyncSettings {
	syncTag?: string;
	/** Frontmatter key that opts a whole note into sync (see frontmatterSelects). */
	frontmatterKey?: string;
	/** Which date a task inherits from the `D.M.` heading above it. */
	headingDateField?: HeadingDateField;
	/** Also push tasks that were already done before they were ever synced. */
	syncCompletedTasks?: boolean;
	newTasksDestination: string;
	newTasksSection?: string;
	includeObsidianLink?: boolean;
	// Called at normalize time so vault renames are picked up without reconstructing the adapter.
	getVaultName?: () => string;
}

export class ObsidianAdapter {
	private mapper: ObsidianMapper;
	private wrapper: ObsidianTasksWrapper;
	private settings: ObsidianSyncSettings;
	private tasksById = new Map<string, ObsidianTask>();
	// Every task ID in the vault (not just this calendar's), so generated IDs
	// can never collide with a task another calendar or filter owns (#115).
	private usedIds = new Set<string>();
	// Heading dates are virtual: pushed to CalDAV, never written into the line.
	private headingDates = new Map<string, string>();
	// Tasks selected through note frontmatter whose line has no sync tag;
	// writing them back must not add the tag.
	private untaggedIds = new Set<string>();

	constructor(
		wrapper: ObsidianTasksWrapper,
		settings: ObsidianSyncSettings,
		mapper?: ObsidianMapper,
	) {
		this.wrapper = wrapper;
		this.settings = settings;
		this.mapper = mapper ?? new ObsidianMapper();
	}

	isReady(): boolean {
		return this.wrapper.initialize();
	}

	/**
	 * Mint a fresh, collision-free task ID drawn from this run's used-ID set
	 * (populated from the whole vault during fetchTasks). Used by the sync
	 * engine to give a first-time pulled CalDAV task its stable local identity
	 * at discovery, before it is written to the vault.
	 */
	reserveTaskId(): string {
		return generateTaskId(this.usedIds);
	}

	async fetchTasks(): Promise<CommonTask[]> {
		const allInputs = await this.wrapper.getAllTasksWithBody();
		this.usedIds = new Set(
			allInputs
				.map(({ task }) => this.wrapper.extractId(task))
				.filter((id): id is string => id !== null),
		);
		const filtered = this.wrapper.filterByTag(
			allInputs,
			this.settings.syncTag,
			this.settings.frontmatterKey,
		);
		const normalized = this.normalize(
			this.withoutSubtasks(this.withoutUnsyncedCompleted(filtered)),
			(task) => this.wrapper.extractId(task),
		);
		// Strip both reserved identifiers so the diff layer only sees user-content
		// tags. obsidian-tasks normally pre-strips its globalFilter (PR #93), but
		// stripping it here keeps the adapter independent of that behavior.
		const { globalFilter } = await this.wrapper.getTasksPluginConfig();
		return normalized.map((t) => {
			let tags = stripTagIdentifier(t.tags, this.settings.syncTag ?? '');
			tags = stripTagIdentifier(tags, globalFilter);
			return { ...t, tags };
		});
	}

	/**
	 * Normalize pre-filtered TaskWithBody[] into CommonTask[].
	 * Assigns IDs internally: uses existing ID from extractId, or generates
	 * an in-memory ID via generateTaskId(). Stores the ID→ObsidianTask
	 * mapping internally for use by applyChanges/writeBackIds.
	 */
	normalize(
		inputs: TaskWithBody[],
		extractId: (task: ObsidianTask) => string | null,
	): CommonTask[] {
		const tasks: CommonTask[] = [];
		this.tasksById = new Map();
		this.headingDates = new Map();
		this.untaggedIds = new Set();

		for (const { task, body, headingDate } of inputs) {
			const taskId = extractId(task) ?? generateTaskId(this.usedIds);
			this.tasksById.set(taskId, task);
			this.trackUntagged(task, taskId);
			const common = this.inheritHeadingDate(
				this.mapper.toCommonTask(task, taskId, body),
				headingDate,
			);

			if (this.settings.includeObsidianLink && this.settings.getVaultName) {
				common.obsidianUrl = this.buildObsidianUrl(
					this.settings.getVaultName(),
					task.taskLocation.path,
				);
			}

			tasks.push(common);
		}

		return tasks;
	}

	/**
	 * A task done before it was ever synced has nothing to tell the server.
	 * Tasks that already carry an ID stay, so later completions still sync.
	 */
	private withoutUnsyncedCompleted(inputs: TaskWithBody[]): TaskWithBody[] {
		if (this.settings.syncCompletedTasks ?? true) return inputs;
		return inputs.filter(({ task }) => !task.isDone || this.wrapper.extractId(task) !== null);
	}

	/** Subtasks travel in their parent's description, not as tasks of their own. */
	private withoutSubtasks(inputs: TaskWithBody[]): TaskWithBody[] {
		return inputs.filter(({ nested }) => !nested);
	}

	private trackUntagged(task: ObsidianTask, taskId: string): void {
		if (!this.settings.frontmatterKey || !this.settings.syncTag) return;
		const tag = this.settings.syncTag.replace(/^#/, '').toLowerCase();
		const tagged = (task.tags ?? []).some(t => t.replace(/^#/, '').toLowerCase() === tag);
		if (!tagged) this.untaggedIds.add(taskId);
	}

	private inheritHeadingDate(task: CommonTask, headingDate: string | null | undefined): CommonTask {
		const field = this.settings.headingDateField ?? 'none';
		if (field === 'none' || !headingDate) return task;
		const property = HEADING_DATE_PROPERTY[field];
		if (task[property]) return task;
		this.headingDates.set(task.uid, headingDate);
		return { ...task, [property]: headingDate };
	}

	/** Drop an inherited heading date that still matches, so it stays virtual. */
	private withoutHeadingDate(task: CommonTask): CommonTask {
		const field = this.settings.headingDateField ?? 'none';
		const inherited = this.headingDates.get(task.uid);
		if (field === 'none' || !inherited) return task;
		const property = HEADING_DATE_PROPERTY[field];
		return task[property] === inherited ? { ...task, [property]: null } : task;
	}

	private toVaultMarkdown(
		task: CommonTask,
		format: 'emoji' | 'dataview',
		globalFilter: string,
	): string {
		const syncTag = this.untaggedIds.has(task.uid) ? undefined : this.settings.syncTag;
		const local = withoutSubtaskLines(this.withoutHeadingDate(task));
		return this.mapper.toMarkdown(local, syncTag, format, globalFilter);
	}

	private syncTagForDestination(): string | undefined {
		const { frontmatterKey, syncTag, newTasksDestination } = this.settings;
		if (!frontmatterKey) return syncTag;
		return this.wrapper.isFrontmatterSelected(newTasksDestination, frontmatterKey, syncTag)
			? undefined
			: syncTag;
	}

	private buildObsidianUrl(vaultName: string, filePath: string): string {
		return `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(filePath)}`;
	}

	/**
	 * Apply sync changes to the Obsidian vault (creates, updates, deletes).
	 * `onApplied` is called after each change is processed.
	 */
	async applyChanges(
		changes: SyncChange[],
		onApplied?: () => void,
	): Promise<ApplyChangesResult> {
		const completionRemappings: Array<{
			oldTaskId: string;
			newTaskId: string;
		}> = [];

		// used by the create and update cases; the complete case delegates serialisation to obsidian-tasks
		const { format, globalFilter } = await this.wrapper.getTasksPluginConfig();
		for (const change of changes) {
			try {
				switch (change.type) {
					case "create": {
						// change.task.uid is already the stable local task ID,
						// minted and mapped at discovery by the sync engine.
						const markdown = this.mapper.toMarkdown(
							change.task,
							this.syncTagForDestination(),
							format,
							globalFilter,
						);

						await this.wrapper.createTask(
							markdown,
							this.settings.newTasksDestination,
							this.settings.newTasksSection,
						);
						break;
					}

					case "update": {
						const existingTask =
							this.tasksById.get(change.task.uid) ??
							this.wrapper.findTaskById(change.task.uid);
						if (!existingTask) continue;

						// startDate (🛫) is local-only and never syncs; carry the
						// vault's value so a CalDAV rewrite doesn't erase it.
						const localStart = this.mapper.toCommonTask(existingTask, change.task.uid).startDate;
						const markdown = this.toVaultMarkdown(
							{ ...change.task, startDate: localStart },
							format,
							globalFilter,
						);
						await this.wrapper.updateTaskInVault(
							existingTask,
							markdown,
						);
						break;
					}

					case "complete": {
						const existingTask =
							this.tasksById.get(change.task.uid) ??
							this.wrapper.findTaskById(change.task.uid);
						if (!existingTask) continue;

						const toggleFn = this.wrapper.getToggleCommand();
						if (!toggleFn) {
							throw new Error('obsidian-tasks API not available for task completion');
						}

						const result = toggleFn(
							existingTask.originalMarkdown,
							existingTask.taskLocation.path,
						);

						await this.wrapper.updateTaskInVault(existingTask, result, { keepNotes: true });

						// If toggle produced two lines, second is new recurring occurrence
						const lines = result.split('\n');
						if (lines.length > 1) {
							const idMatch =
							lines[1].match(/\[id::\s*([^\]]+)\]/) ??
							lines[1].match(/🆔\s+(\S+)/);
						if (idMatch) {
								completionRemappings.push({
									oldTaskId: change.task.uid,
									newTaskId: idMatch[1].trim(),
								});
							}
						}
						break;
					}

					case "delete": {
						// Return mapping removal info — SyncEngine handles storage
						break;
					}
					case "reconcile":
						break;
				}
			} catch (error) {
				if (change.type === "complete") throw error;
				console.error(
					`Failed to apply ${change.type} for task ${change.task.uid}:`,
					error,
				);
			}
			onApplied?.();
		}

		return { completionRemappings };
	}

	/**
	 * Write IDs back to vault for tasks that had in-memory IDs generated during
	 * normalize. Runs before the CalDAV push so a failed push retries with the
	 * same identities instead of minting new IDs and duplicating tasks.
	 */
	async writeBackIds(obsidianTasks: CommonTask[]): Promise<void> {
		const { format, globalFilter } = await this.wrapper.getTasksPluginConfig();
		for (const task of obsidianTasks) {
			const original = this.tasksById.get(task.uid);
			if (!original) continue;
			// Only write back if the original task had no ID
			if (this.wrapper.extractId(original)) continue;

			try {
				const markdown = this.toVaultMarkdown(task, format, globalFilter);
				await this.wrapper.updateTaskInVault(original, markdown);
			} catch (error) {
				console.error(
					`[ObsidianAdapter] Failed to write back ID for task ${task.uid}:`,
					error,
				);
			}
		}
	}

	/**
	 * Look up the original ObsidianTask by its assigned ID.
	 * Used by SyncEngine for mapping resolution after sync.
	 */
	findOriginalTask(uid: string): ObsidianTask | undefined {
		return this.tasksById.get(uid);
	}
}
