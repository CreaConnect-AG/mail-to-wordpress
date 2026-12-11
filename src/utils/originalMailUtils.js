const { escapeHtml, normalizeWhitespace } = require('./textUtils');

function invalidOriginalMail(message) {
    const error = new Error(`Ungültige Original-Mail: ${message}`);
    error.statusCode = 400;
    return error;
}

function decodeMailEntities(value) {
    const entities = {
        nbsp: ' ', amp: '&', quot: '"', apos: "'", lt: '<', gt: '>',
        ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’',
        ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', hellip: '…',
        euro: '€', copy: '©', reg: '®', deg: '°', shy: '',
        auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß'
    };
    return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, name) => {
        if (!name.startsWith('#')) return entities[name] ?? entity;
        const code = name.slice(0, 2).toLowerCase() === '#x'
            ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
        return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
            ? String.fromCodePoint(code) : entity;
    });
}

function originalHtmlToText(html) {
    // HTML source wrapping is not a visible line break. Preserve only actual
    // block boundaries and <br>, including Outlook's empty paragraphs.
    return decodeMailEntities(String(html)
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
        .replace(/\s+/g, ' ')
        .replace(/<br\b[^>]*>/gi, '\n')
        .replace(/<\/?(?:p|div|h[1-6]|li|tr|blockquote)\b[^>]*>/gi, '\n\n')
        .replace(/<[^>]+>/g, ''))
        .replace(/\r\n?/g, '\n')
        .replace(/[\t ]+/g, ' ')
        .replace(/ *\n */g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

function normalizeArticleSpacing(content) {
    // Empty Outlook paragraphs can contain nonbreaking or invisible spaces.
    // Keep single line breaks, but limit paragraph gaps to one blank line.
    return content
        .replace(/^(?:[^\S\n]|[\u200b\u200c\u200d\ufeff])*$/gm, '')
        .replace(/\n{3,}/g, '\n\n');
}

function parseOriginalMail({ subject, html_body: htmlBody = '', text_body: textBody = '' }) {
    const title = String(subject || '').trim();
    if (!title) throw invalidOriginalMail('Der Betreff als Titel fehlt.');

    // A supplied HTML body is authoritative; never mix two body versions or
    // silently fall back to a different version when its markers are invalid.
    const body = String(htmlBody).trim() || String(textBody);
    const source = (String(htmlBody).trim() || /<\/?[a-z][\s\S]*>/i.test(body)
        ? originalHtmlToText(body) : body.replace(/\r\n?/g, '\n')).trim();
    const markerPattern = /\[\s*(\/?)\s*(LEAD|TEXT|ZWISCHENTITEL|TITEL)\s*\]/gi;

    let state = 'outside';
    let lead = '';
    let heading = '';
    let leadSeen = false;
    let textSeen = false;
    let previousEnd = 0;
    const blocks = [];
    function readContent(content) {
        if (state !== 'outside' && /^\s*\[\s*\/?\s*[a-z_]+\s*\]\s*$/mi.test(content)) {
            throw invalidOriginalMail('Unbekannte Markierung innerhalb des Artikels. Verwende LEAD, TEXT und TITEL (oder ZWISCHENTITEL).');
        }
        if (state === 'lead') lead += content;
        if (state === 'heading') heading += content;
        if (state === 'text') {
            for (const paragraph of normalizeArticleSpacing(content).split(/\n\n/)) {
                const text = paragraph.split('\n').map((line) => line.trim()).join('\n').trim();
                if (text) blocks.push({ type: 'paragraph', text });
            }
        }
    }

    for (const match of source.matchAll(markerPattern)) {
        readContent(source.slice(previousEnd, match.index));
        const markerName = match[2].toUpperCase();
        const token = `[${match[1]}${markerName === 'TITEL' ? 'ZWISCHENTITEL' : markerName}]`;
        if (token === '[LEAD]' && state === 'outside' && !leadSeen && !textSeen) {
            state = 'lead'; leadSeen = true;
        } else if (token === '[/LEAD]' && state === 'lead') {
            state = 'outside';
        } else if (token === '[TEXT]' && state === 'outside' && leadSeen && !textSeen) {
            state = 'text'; textSeen = true;
        } else if (token === '[/TEXT]' && state === 'text') {
            state = 'outside';
        } else if (token === '[ZWISCHENTITEL]' && state === 'text') {
            state = 'heading'; heading = '';
        } else if (token === '[/ZWISCHENTITEL]' && state === 'heading') {
            const text = normalizeWhitespace(heading);
            if (!text) throw invalidOriginalMail('Ein Zwischentitel ist leer.');
            blocks.push({ type: 'heading', text });
            state = 'text';
        } else {
            throw invalidOriginalMail(`Markierung ${token} ist doppelt, falsch verschachtelt oder in falscher Reihenfolge.`);
        }
        previousEnd = match.index + match[0].length;
    }
    readContent(source.slice(previousEnd));
    if (state !== 'outside') throw invalidOriginalMail('Eine schliessende Markierung fehlt.');
    if (!leadSeen || !textSeen) throw invalidOriginalMail('[LEAD] und [TEXT] sind erforderlich.');
    lead = normalizeWhitespace(lead);
    if (!lead) throw invalidOriginalMail('Der Lead ist leer.');
    if (blocks.length === 0) throw invalidOriginalMail('Der Artikeltext ist leer.');

    const html = [];
    for (let index = 0; index < blocks.length; index += 1) {
        const block = blocks[index];
        if (block.type === 'heading' && blocks[index + 1]?.type === 'paragraph') {
            const paragraph = blocks[++index];
            html.push(`<p><strong>${escapeHtml(block.text)}</strong><br>${escapeHtml(paragraph.text).replace(/\n/g, '<br>')}</p>`);
        } else if (block.type === 'heading') {
            html.push(`<p><strong>${escapeHtml(block.text)}</strong></p>`);
        } else {
            html.push(`<p>${escapeHtml(block.text).replace(/\n/g, '<br>')}</p>`);
        }
    }
    return {
        title,
        lead,
        content_text: blocks.map((block) => block.text).join('\n\n'),
        content_html: html.join('\n')
    };
}

module.exports = { parseOriginalMail };
