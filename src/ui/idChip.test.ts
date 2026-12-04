import { chipMarkers, chipTitle, findIdMarkers } from './idChip';

describe('findIdMarkers', () => {
	it('finds sync IDs with the space before them', () => {
		const text = '- [ ] koupit kruhy 🆔 20261204-a4f3 ⏳ 2026-10-23';
		const [marker] = findIdMarkers(text);
		expect(marker.id).toBe('20261204-a4f3');
		expect(text.slice(marker.from, marker.to)).toBe(' 🆔 20261204-a4f3');
	});

	it('ignores IDs that are not in the sync format', () => {
		expect(findIdMarkers('- [ ] blocked 🆔 abc123 ⛔ xyz')).toEqual([]);
	});
});

describe('chipMarkers', () => {
	const line = '- [ ] task 🆔 20261204-a4f3';

	it('shifts markers to document positions', () => {
		const [marker] = chipMarkers(line, 100, []);
		expect(marker.from).toBe(100 + line.indexOf(' 🆔'));
		expect(marker.to).toBe(100 + line.length);
	});

	it('reveals the raw ID while the selection touches it', () => {
		const end = 100 + line.length;
		expect(chipMarkers(line, 100, [{ from: end, to: end }])).toEqual([]);
		expect(chipMarkers(line, 100, [{ from: 100, to: 100 }])).toHaveLength(1);
	});
});

it('names the ID in the chip title', () => {
	expect(chipTitle('20261204-a4f3')).toContain('20261204-a4f3');
});
