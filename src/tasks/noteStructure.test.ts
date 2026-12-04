import {
	findHeadingDate,
	frontmatterSelects,
	isNestedTask,
	isSubtaskLine,
	subtaskLines,
	noteIndent,
	noteLineRange,
	noteLineTexts,
} from './noteStructure';

const NOV_30_2026 = new Date(2026, 10, 30);
const JAN_10_2027 = new Date(2027, 0, 10);

describe('noteLineRange', () => {
	it('collects plain indented bullets under a task', () => {
		const lines = ['- [ ] Task', '\t- note one', '\t- note two', '- [ ] Next'];
		const range = noteLineRange(lines, 0);
		expect(noteLineTexts(lines, range)).toEqual(['note one', 'note two']);
	});

	it('stops at a nested checkbox — it is a task of its own', () => {
		const lines = [
			'- [ ] Parent',
			'\t- plain note',
			'\t- [ ] Subtask',
			'\t\t- subtask note',
			'\t- later note',
		];
		const range = noteLineRange(lines, 0);
		expect(noteLineTexts(lines, range)).toEqual(['plain note']);
	});

	it('gives a nested task its own deeper notes only', () => {
		const lines = ['- [ ] Parent', '\t- [ ] Subtask', '\t\t- subtask note', '\t- sibling bullet'];
		const range = noteLineRange(lines, 1);
		expect(noteLineTexts(lines, range)).toEqual(['subtask note']);
	});

	it('returns an empty range when there are no notes', () => {
		const lines = ['- [ ] Task', '\t- [ ] Subtask'];
		const range = noteLineRange(lines, 0);
		expect(range.end).toBe(range.start);
	});
});

describe('noteIndent', () => {
	it('reuses existing note indentation', () => {
		const lines = ['- [ ] Task', '\t- note'];
		expect(noteIndent(lines, 0, noteLineRange(lines, 0))).toBe('\t');
	});

	it('goes one tab deeper for a tab-indented task without notes', () => {
		const lines = ['- [ ] Parent', '\t- [ ] Subtask'];
		expect(noteIndent(lines, 1, noteLineRange(lines, 1))).toBe('\t\t');
	});

	it('defaults to four spaces for a top-level task', () => {
		const lines = ['- [ ] Task'];
		expect(noteIndent(lines, 0, noteLineRange(lines, 0))).toBe('    ');
	});
});

describe('findHeadingDate', () => {
	it('reads the nearest D.M. heading above the task', () => {
		const lines = ['15.10.', '- [ ] old', '', '23.10. (AKCHOOALLY 27. a 28.!!) ... 2.11.', '- [ ] Task'];
		expect(findHeadingDate(lines, 4, NOV_30_2026)).toBe('2026-10-23');
	});

	it('works for nested tasks', () => {
		const lines = ['3.11.', '- [ ] Parent', '\t- [ ] Child'];
		expect(findHeadingDate(lines, 2, NOV_30_2026)).toBe('2026-11-03');
	});

	it('ignores list items that start with a date', () => {
		const lines = ['8.11.', '- 9.11. not a heading', '- [ ] Task'];
		expect(findHeadingDate(lines, 2, NOV_30_2026)).toBe('2026-11-08');
	});

	it('accepts markdown headings and an explicit year', () => {
		const lines = ['## 5.3.2025 something', '- [ ] Task'];
		expect(findHeadingDate(lines, 1, NOV_30_2026)).toBe('2025-03-05');
	});

	it('reads a December heading as last year when seen in January', () => {
		const lines = ['23.12.', '- [ ] Task'];
		expect(findHeadingDate(lines, 1, JAN_10_2027)).toBe('2026-12-23');
	});

	it('keeps a near-future heading in the current year', () => {
		const lines = ['24.12.', '- [ ] Task'];
		expect(findHeadingDate(lines, 1, NOV_30_2026)).toBe('2026-12-24');
	});

	it('returns null without a date heading or for an impossible date', () => {
		expect(findHeadingDate(['Shopping', '- [ ] Task'], 1, NOV_30_2026)).toBeNull();
		expect(findHeadingDate(['31.2.', '- [ ] Task'], 1, NOV_30_2026)).toBeNull();
	});
});

describe('frontmatterSelects', () => {
	it('true selects every calendar', () => {
		expect(frontmatterSelects(true, 'work')).toBe(true);
		expect(frontmatterSelects('true', 'home')).toBe(true);
	});

	it('a tag name selects the matching calendar only', () => {
		expect(frontmatterSelects('#Work', 'work')).toBe(true);
		expect(frontmatterSelects('work', 'home')).toBe(false);
		expect(frontmatterSelects(['home', 'work'], '#work')).toBe(true);
	});

	it('absent or false selects nothing', () => {
		expect(frontmatterSelects(undefined, 'work')).toBe(false);
		expect(frontmatterSelects(false, 'work')).toBe(false);
	});
});

describe('subtasks', () => {
	const lines = [
		'3.11.',
		'- [ ] trochu se pověnovat financím',
		'\t- [ ] nahrát ČSOB dokumentaci 🆔 20261201-ab12',
		'\t\t- [ ] zjistit nesjednaný produkt',
		'\t- [x] daňové přiznání ✅ 2026-11-20',
		'- [ ] next top-level',
		'- topic',
		'\t- [ ] task under a plain bullet',
	];

	it('marks checkboxes under a checkbox as nested', () => {
		expect([1, 2, 3, 4, 5, 7].map(i => isNestedTask(lines, i))).toEqual([false, true, true, true, false, false]);
	});

	it('renders nested checkboxes as description lines without Obsidian-only fields', () => {
		expect(subtaskLines(lines, 1)).toEqual([
			'☐ nahrát ČSOB dokumentaci',
			'  ☐ zjistit nesjednaný produkt',
			'☑ daňové přiznání',
		]);
		expect(subtaskLines(lines, 5)).toEqual([]);
	});

	it('recognises subtask lines in a description', () => {
		expect(isSubtaskLine('  ☑ done')).toBe(true);
		expect(isSubtaskLine('a note')).toBe(false);
	});
});
