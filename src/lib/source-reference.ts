import { parseFrontmatter } from './block-metadata';
import { savedSourceBlock, useStore } from '../store';
import { readNoteSource } from '../store/api';

export type SourceTarget = {
    id: string;
    body?: string;
    ranges?: { from: number; to: number }[];
};

const normalize = (text: string) => text.replace(/\r\n?/g, '\n');

function position(text: string, offset: number) {
    const prefix = text.slice(0, offset);
    return `L${prefix.split('\n').length}:C${offset - prefix.lastIndexOf('\n')}`;
}

async function reference(target: SourceTarget, includeText: boolean) {
    const block = await savedSourceBlock(target.id);
    const source = await readNoteSource(block);
    const text = normalize(source.text);
    const { content } = parseFrontmatter(text);
    if (useStore.getState().blocksById[target.id] !== block ||
        (block.content !== undefined && normalize(block.content) !== content) ||
        (target.body !== undefined && normalize(target.body) !== content)) {
        throw new Error('The note changed. Select the passage again after saving.');
    }
    const start = text.length - content.length;
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source.text));
    const digest = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
    const metadata = [
        'File: ' + source.path + (source.simulated ? ' (in-memory test file)' : ''),
        'Label: ' + block.label, 'Block ID: ' + target.id, 'Revision (SHA-256): ' + digest
    ];
    const ranges = target.ranges?.length ? target.ranges : [{ from: 0, to: content.length }];
    const offset = (pos: number) => target.body?.includes('\r') ? normalize(target.body.slice(0, pos)).length : pos;
    return ranges.map(range => {
        const lines = [...metadata];
        const from = offset(range.from);
        const to = offset(range.to);
        lines.push(`${target.ranges?.length ? 'Selection' : 'Block body'}: ${position(text, start + from)} – ${position(text, start + to)} (1-based UTF-16, end exclusive)`);
        const passage = includeText ? content.slice(from, to) : '';
        // Keep Markdown literal, even when documenting the clipboard format itself.
        const payload = lines.join('\n') + '\n' + passage;
        const suffix = /<\/?(?:source|markdown)>/.test(payload) ? '-' + crypto.randomUUID() : '';
        const result = [`<source${suffix}>`, ...lines];
        if (includeText) result.push(`<markdown${suffix}>`, passage, `</markdown${suffix}>`);
        return [...result, `</source${suffix}>`].join('\n');
    }).join('\n\n');
}

export async function copySource(targets: SourceTarget[], includeText = false) {
    const result = Promise.all(targets.map(target => reference(target, includeText))).then(parts => parts.join('\n\n'));
    // Start the clipboard operation in the click gesture, even on Safari.
    try {
        if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
            const item = new ClipboardItem({ 'text/plain': result.then(text => new Blob([text], { type: 'text/plain' })) });
            await navigator.clipboard.write([item]);
        } else await navigator.clipboard.writeText(await result);
    } catch {
        await result;
        throw new Error('Clipboard unavailable. Allow clipboard access and try again.');
    }
}

export function copyBlockReference(id: string) {
    window.dispatchEvent(new CustomEvent('copy-block-reference', { detail: id }));
}
