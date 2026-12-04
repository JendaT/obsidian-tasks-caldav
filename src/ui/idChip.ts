import type { EditorState, Extension, Range } from '@codemirror/state';
import {
	Decoration,
	EditorView,
	ViewPlugin,
	WidgetType,
	type DecorationSet,
	type PluginValue,
	type ViewUpdate,
} from '@codemirror/view';

/**
 * Sync IDs (`🆔 20260703-a4f3`) are bookkeeping, not text the owner reads.
 * In Live Preview and Reading view they are drawn as a small chip; the file
 * keeps the ID as written. A chip turns back into raw text when the
 * selection touches it (Obsidian's rule for its own inline markup), and a
 * hidden ID is an atomic range: cursor and word motion step over it, never
 * into it. Source mode shows the ID as written.
 */

const SYNC_ID = /\s?🆔️?\s*(\d{8}-[0-9a-f]{3,})(?![0-9a-z])/gu;
const CHIP_TEXT = '⇅';
const CHIP_CLASS = 'caldav-id-chip';

export interface IdMarker {
	from: number;
	to: number;
	id: string;
}

export interface Span {
	from: number;
	to: number;
}

export function findIdMarkers(text: string): IdMarker[] {
	return Array.from(text.matchAll(SYNC_ID), match => ({
		from: match.index,
		to: match.index + match[0].length,
		id: match[1],
	}));
}

/** Markers on a line that should be drawn as chips (offsets shifted to `lineFrom`). */
export function chipMarkers(lineText: string, lineFrom: number, selection: readonly Span[]): IdMarker[] {
	return findIdMarkers(lineText)
		.map(marker => ({ ...marker, from: marker.from + lineFrom, to: marker.to + lineFrom }))
		.filter(marker => !selection.some(range => range.from <= marker.to && marker.from <= range.to));
}

export function chipTitle(id: string): string {
	return `Synced with CalDAV · ${id}`;
}

class IdChipWidget extends WidgetType {
	constructor(readonly id: string) {
		super();
	}

	override eq(other: IdChipWidget): boolean {
		return other.id === this.id;
	}

	override toDOM(view: EditorView): HTMLElement {
		return createChip(view.dom.ownerDocument, this.id);
	}

	override ignoreEvent(): boolean {
		return false;
	}
}

function createChip(doc: Document, id: string): HTMLElement {
	const span = doc.createElement('span');
	span.className = CHIP_CLASS;
	span.textContent = CHIP_TEXT;
	span.title = chipTitle(id);
	span.setAttribute('aria-label', chipTitle(id));
	return span;
}

export interface IdChipOptions {
	enabled: () => boolean;
	livePreview: (state: EditorState) => boolean;
}

export function idChipExtension(options: IdChipOptions): Extension {
	return ViewPlugin.fromClass(
		class implements PluginValue {
			decorations: DecorationSet = Decoration.none;

			constructor(view: EditorView) {
				this.decorations = paint(view, options);
			}

			update(update: ViewUpdate): void {
				if (
					update.docChanged ||
					update.viewportChanged ||
					update.selectionSet ||
					update.focusChanged ||
					options.livePreview(update.state) !== options.livePreview(update.startState)
				) {
					this.decorations = paint(update.view, options);
				}
			}
		},
		{
			decorations: plugin => plugin.decorations,
			provide: plugin => EditorView.atomicRanges.of(view => view.plugin(plugin)?.decorations ?? Decoration.none),
		},
	);
}

function paint(view: EditorView, options: IdChipOptions): DecorationSet {
	if (!options.enabled() || !options.livePreview(view.state)) return Decoration.none;
	const selection = view.hasFocus ? view.state.selection.ranges : [];
	const decorations: Range<Decoration>[] = [];
	let scanned = -1;
	for (const range of view.visibleRanges) {
		let pos = range.from;
		while (pos <= range.to) {
			const line = view.state.doc.lineAt(pos);
			pos = line.to + 1;
			if (line.from <= scanned) continue;
			scanned = line.from;
			for (const marker of chipMarkers(line.text, line.from, selection)) {
				const widget = new IdChipWidget(marker.id);
				decorations.push(Decoration.replace({ widget }).range(marker.from, marker.to));
			}
		}
	}
	return Decoration.set(decorations, true);
}

/** Reading view: replace sync IDs in rendered text with chips. */
export function chipIdsInElement(root: HTMLElement): void {
	const doc = root.ownerDocument;
	const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	const textNodes: Text[] = [];
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		if (node.textContent?.includes('🆔')) textNodes.push(node as Text);
	}
	for (const node of textNodes) {
		const text = node.textContent ?? '';
		const markers = findIdMarkers(text);
		if (markers.length === 0) continue;
		const fragment = doc.createDocumentFragment();
		let last = 0;
		for (const marker of markers) {
			fragment.append(text.slice(last, marker.from), createChip(doc, marker.id));
			last = marker.to;
		}
		fragment.append(text.slice(last));
		node.replaceWith(fragment);
	}
}
