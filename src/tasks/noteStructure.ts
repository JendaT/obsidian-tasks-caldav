/**
 * Pure helpers for reading the structure around a task line: its note lines,
 * its indentation, and the date heading it sits under.
 */

const TAB_WIDTH = 4;
const NOTE_LINE = /^(\s+)- (.*)$/;
const CHECKBOX_LINE = /^\s*[-*+] \[.\]/;
const LIST_LINE = /^\s*(?:[-*+]|\d+[.)])\s/;
const DATE_HEADING = /^\s*(?:#{1,6}\s+)?(\d{1,2})\.\s?(\d{1,2})\.(?:\s?(\d{4}))?/;
/** A yearless heading further ahead than this is read as last year's. */
const MAX_DAYS_AHEAD = 183;

export interface LineRange {
	start: number;
	end: number;
}

export function leadingIndent(line: string): string {
	return /^\s*/.exec(line)?.[0] ?? '';
}

function indentWidth(indent: string): number {
	let width = 0;
	for (const ch of indent) {
		width += ch === '\t' ? TAB_WIDTH : 1;
	}
	return width;
}

export function isCheckboxLine(line: string): boolean {
	return CHECKBOX_LINE.test(line);
}

/**
 * The plain bullet lines that belong to the task at `taskIndex`: contiguous,
 * indented deeper than the task, and not tasks themselves. A nested checkbox
 * ends the range — it is its own task, not part of the parent's notes.
 * Returns an empty range (start === end) when the task has no notes.
 */
export function noteLineRange(lines: string[], taskIndex: number): LineRange {
	const taskWidth = indentWidth(leadingIndent(lines[taskIndex] ?? ''));
	const start = taskIndex + 1;
	let end = start;
	while (end < lines.length) {
		const match = NOTE_LINE.exec(lines[end]);
		if (!match || isCheckboxLine(lines[end])) break;
		if (indentWidth(match[1]) <= taskWidth) break;
		end++;
	}
	return { start, end };
}

export function noteLineTexts(lines: string[], range: LineRange): string[] {
	return lines
		.slice(range.start, range.end)
		.map(line => NOTE_LINE.exec(line)?.[2] ?? '');
}

/**
 * Indentation for rewritten note lines: reuse the existing notes' indentation
 * when there are any, otherwise one level deeper than the task in the file's
 * own style (tab when the task is tab-indented, four spaces otherwise).
 */
export function noteIndent(lines: string[], taskIndex: number, range: LineRange): string {
	if (range.end > range.start) return leadingIndent(lines[range.start]);
	const taskIndent = leadingIndent(lines[taskIndex] ?? '');
	return taskIndent + (taskIndent.includes('\t') ? '\t' : '    ');
}

/**
 * Date of the nearest `D.M.` (optionally `D.M.YYYY`) heading line above the
 * task, as 'YYYY-MM-DD'. List items never count as headings. A yearless date
 * resolves to the current year unless that would put it more than half a year
 * ahead, in which case it is last year's (so December headings read in
 * January stay in the past).
 */
export function findHeadingDate(lines: string[], taskIndex: number, today: Date): string | null {
	for (let i = taskIndex - 1; i >= 0; i--) {
		const line = lines[i];
		if (LIST_LINE.test(line)) continue;
		const match = DATE_HEADING.exec(line);
		if (!match) continue;
		const day = Number(match[1]);
		const month = Number(match[2]);
		const year = match[3] ? Number(match[3]) : resolveYear(day, month, today);
		return formatValidDate(year, month, day);
	}
	return null;
}

function resolveYear(day: number, month: number, today: Date): number {
	const thisYear = today.getFullYear();
	const candidate = new Date(thisYear, month - 1, day);
	const daysAhead = (candidate.getTime() - today.getTime()) / 86_400_000;
	return daysAhead > MAX_DAYS_AHEAD ? thisYear - 1 : thisYear;
}

function formatValidDate(year: number, month: number, day: number): string | null {
	const date = new Date(Date.UTC(year, month - 1, day));
	const valid =
		date.getUTCFullYear() === year &&
		date.getUTCMonth() === month - 1 &&
		date.getUTCDate() === day;
	if (!valid) return null;
	const mm = String(month).padStart(2, '0');
	const dd = String(day).padStart(2, '0');
	return `${year}-${mm}-${dd}`;
}

/**
 * Whether a note's frontmatter value opts it into a calendar's sync.
 * `true` opts into every calendar; a string or list opts into the calendars
 * whose Obsidian tag it names (case-insensitive, `#` optional).
 */
export function frontmatterSelects(value: unknown, syncTag: string | undefined): boolean {
	if (value === true || value === 'true') return true;
	const tag = bareTag(syncTag ?? '');
	if (!tag) return false;
	const names = Array.isArray(value) ? value : [value];
	return names.some(name => typeof name === 'string' && bareTag(name) === tag);
}

function bareTag(tag: string): string {
	return tag.trim().replace(/^#/, '').toLowerCase();
}

const CHECKBOX_PARTS = /^(\s*)[-*+] \[(.)\]\s*(.*)$/;
const TASK_FIELD_NOISE = /\s*(?:🆔️?\s*\S+|✅️?\s*\d{4}-\d{2}-\d{2})/gu;

function isBlank(line: string): boolean {
	return line.trim() === '';
}

/**
 * Whether the checkbox at `taskIndex` is a subtask: indented under another
 * checkbox. A checkbox under a plain bullet or a heading stands on its own.
 */
export function isNestedTask(lines: string[], taskIndex: number): boolean {
	const width = indentWidth(leadingIndent(lines[taskIndex] ?? ''));
	if (width === 0) return false;
	for (let i = taskIndex - 1; i >= 0; i--) {
		if (isBlank(lines[i])) continue;
		if (!LIST_LINE.test(lines[i])) return false;
		if (indentWidth(leadingIndent(lines[i])) < width) return isCheckboxLine(lines[i]);
	}
	return false;
}

/**
 * The checkboxes nested under the task at `taskIndex`, as description lines:
 * `☐ text` / `☑ text`, two spaces per extra level. Task fields that only
 * matter in Obsidian (🆔, ✅ date) are left out.
 */
export function subtaskLines(lines: string[], taskIndex: number): string[] {
	const width = indentWidth(leadingIndent(lines[taskIndex] ?? ''));
	const result: string[] = [];
	const depths: number[] = [];
	for (let i = taskIndex + 1; i < lines.length; i++) {
		const line = lines[i];
		if (isBlank(line)) continue;
		const lineWidth = indentWidth(leadingIndent(line));
		if (lineWidth <= width || !LIST_LINE.test(line)) break;
		const parts = CHECKBOX_PARTS.exec(line);
		if (!parts) continue;
		while (depths.length && depths[depths.length - 1] >= lineWidth) depths.pop();
		depths.push(lineWidth);
		const mark = parts[2] === ' ' ? '☐' : '☑';
		const text = parts[3].replace(TASK_FIELD_NOISE, '').trim();
		result.push(`${'  '.repeat(depths.length - 1)}${mark} ${text}`);
	}
	return result;
}

/** Description lines that came from subtasks, which never travel back into the note. */
export function isSubtaskLine(line: string): boolean {
	return /^\s*[☐☑] /.test(line);
}
