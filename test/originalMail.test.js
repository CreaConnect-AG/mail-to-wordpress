const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { parseOriginalMail } = require('../src/utils/originalMailUtils');

const markedBody = `Hinweis vor dem Artikel
[LEAD]
Der Büroflächenmarkt verändert sich.
[/LEAD]

[TEXT]
Erster Absatz mit 45’000 Quadratmetern.

Zweiter Absatz.

[ZWISCHENTITEL]
Vermietungen erreichen Dreijahrestief
[/ZWISCHENTITEL]
Der folgende Absatz bleibt erhalten.

Quelle: Diese Zeile gehört ausdrücklich zum Artikel.

https://example.com/quelle

[ZWISCHENTITEL]
Weitere Entwicklung
[/ZWISCHENTITEL]
Letzter Absatz.
[/TEXT]
Signatur und Hinweise, die nicht zum Artikel gehören.`;
const expectedHtml = '<p>Erster Absatz mit 45’000 Quadratmetern.</p>\n' +
    '<p>Zweiter Absatz.</p>\n' +
    '<p><strong>Vermietungen erreichen Dreijahrestief</strong><br>Der folgende Absatz bleibt erhalten.</p>\n' +
    '<p>Quelle: Diese Zeile gehört ausdrücklich zum Artikel.</p>\n' +
    '<p>https://example.com/quelle</p>\n' +
    '<p><strong>Weitere Entwicklung</strong><br>Letzter Absatz.</p>';

test('extracts exact source text and renders the agreed paragraph/heading format', () => {
    const article = parseOriginalMail({ subject: 'AW: Originaltitel – unverändert', text_body: markedBody });
    assert.equal(article.title, 'AW: Originaltitel – unverändert');
    assert.equal(article.lead, 'Der Büroflächenmarkt verändert sich.');
    assert.equal(article.content_html, expectedHtml);
    assert.doesNotMatch(article.content_text, /\[|Signatur|Hinweis/);
});

test('handles Outlook HTML, split marker spans, numeric entities and HTML source wrapping', () => {
    const html = `<html><head><style>p { color: red }</style></head><body>
      <div><p>Signatur vor dem Artikel</p><p><b>[LE</b><span>AD]</span></p>
      <p>Ein Lead mit &Uuml;berblick &amp; Zahlen.</p><p>[/LEAD]</p><p>[TEXT]</p>
      <p>45&#x2019;000 Quadratmeter
      bleiben verfügbar.</p><p>&nbsp;</p><p>[ZWISCHENTITEL]</p>
      <p>Nachfrage &amp; Angebot</p><p>[/ZWISCHENTITEL]</p>
      <p>Text mit &#228;, &ouml; und &#252;.</p><p>[/TEXT]</p><p>Signatur danach</p></div>
      </body></html>`;
    const article = parseOriginalMail({ subject: 'HTML-Test', html_body: html, text_body: 'Andere Mailversion' });
    assert.equal(article.lead, 'Ein Lead mit Überblick & Zahlen.');
    assert.equal(article.content_html, '<p>45’000 Quadratmeter bleiben verfügbar.</p>\n' +
        '<p><strong>Nachfrage &amp; Angebot</strong><br>Text mit ä, ö und ü.</p>');
});

test('supports div/br mail bodies and CRLF plain text without headings', () => {
    for (const body of [
        { html_body: '<div>[LEAD]<br>Lead.<br>[/LEAD]<br>[TEXT]<br>Absatz eins.<br><br>Absatz zwei.<br>[/TEXT]</div>' },
        { text_body: '[LEAD]\r\nLead.\r\n[/LEAD]\r\n[TEXT]\r\nAbsatz eins.\r\n\r\nAbsatz zwei.\r\n[/TEXT]' }
    ]) {
        assert.equal(parseOriginalMail({ subject: 'Titel', ...body }).content_html,
            '<p>Absatz eins.</p>\n<p>Absatz zwei.</p>');
    }
});

test('does not truncate titles or leads to the previous AI schema limits', () => {
    const title = 'Langer Titel '.repeat(25).trim();
    const lead = 'Langer Lead. '.repeat(100).trim();
    const article = parseOriginalMail({ subject: title, text_body: `[LEAD]\n${lead}\n[/LEAD]\n[TEXT]\nText.\n[/TEXT]` });
    assert.equal(article.title, title);
    assert.equal(article.lead, lead);
});

test('caps article paragraph gaps while preserving no gap and single line breaks', () => {
    for (const count of [0, 1, 2, 3, 5, 20]) {
        const article = parseOriginalMail({ subject: 'Titel', text_body:
            `[LEAD]Lead eins.\n\n\nLead zwei.[/LEAD][TEXT]Absatz A.${'\n'.repeat(count)}Absatz B.[/TEXT]` });
        assert.equal(article.lead, 'Lead eins. Lead zwei.');
        assert.equal(article.content_html, count === 0 ? '<p>Absatz A.Absatz B.</p>' :
            count === 1 ? '<p>Absatz A.<br>Absatz B.</p>' : '<p>Absatz A.</p>\n<p>Absatz B.</p>');
        assert.equal(article.content_text, `Absatz A.${'\n'.repeat(Math.min(count, 2))}Absatz B.`);
    }
});

test('removes whitespace-only and invisible empty mail paragraphs between article paragraphs', () => {
    for (const body of [
        { text_body: '[LEAD]Lead.[/LEAD][TEXT]Absatz A.\r\n \t\r\n\u00a0\r\n\u200b\r\nAbsatz B.[/TEXT]' },
        { html_body: '<p>[LEAD]Lead.[/LEAD]</p><p>[TEXT]</p><p>Absatz A.</p>' +
            '<p>&nbsp;</p><div><br></div><p><span>&#8203;</span></p><p>&nbsp;</p>' +
            '<p>Absatz B.</p><p>[/TEXT]</p>' }
    ]) {
        const article = parseOriginalMail({ subject: 'Titel', ...body });
        assert.equal(article.content_html, '<p>Absatz A.</p>\n<p>Absatz B.</p>');
        assert.equal(article.content_text, 'Absatz A.\n\nAbsatz B.');
    }
});

test('escapes article content instead of interpreting it as output HTML', () => {
    const article = parseOriginalMail({ subject: 'Titel', text_body:
        '[LEAD]\nLead.\n[/LEAD]\n[TEXT]\n[ZWISCHENTITEL]\nAngebot & Nachfrage\n[/ZWISCHENTITEL]\n2 < 3 & 4 > 1.\n[/TEXT]' });
    assert.equal(article.content_html, '<p><strong>Angebot &amp; Nachfrage</strong><br>2 &lt; 3 &amp; 4 &gt; 1.</p>');
});

const invalidBodies = {
    'unmarked legacy mail': 'Titel\n\nLead\n\nText',
    'missing closing marker': '[LEAD]\nLead\n[/LEAD]\n[TEXT]\nText',
    'empty lead': '[LEAD]\n \n[/LEAD]\n[TEXT]\nText\n[/TEXT]',
    'empty text': '[LEAD]\nLead\n[/LEAD]\n[TEXT]\n \n[/TEXT]',
    'wrong order': '[TEXT]\nText\n[/TEXT]\n[LEAD]\nLead\n[/LEAD]',
    'duplicate lead': '[LEAD]\nLead\n[/LEAD]\n[LEAD]\nLead\n[/LEAD]\n[TEXT]\nText\n[/TEXT]',
    'duplicate text': '[LEAD]\nLead\n[/LEAD]\n[TEXT]\nText\n[/TEXT]\n[TEXT]\nText\n[/TEXT]',
    'nested text in lead': '[LEAD]\nLead\n[TEXT]\nText\n[/TEXT]\n[/LEAD]',
    'heading outside text': '[LEAD]\nLead\n[/LEAD]\n[ZWISCHENTITEL]\nTitel\n[/ZWISCHENTITEL]\n[TEXT]\nText\n[/TEXT]',
    'empty heading': '[LEAD]\nLead\n[/LEAD]\n[TEXT]\n[ZWISCHENTITEL]\n \n[/ZWISCHENTITEL]\nText\n[/TEXT]',
    'unknown marker in article': '[LEAD]\nLead\n[/LEAD]\n[TEXT]\n[ZWISCHENTITLE]\nText\n[/TEXT]',
    'invalid mixed-case nesting': '[lead]Lead[text]Text[/text][/lead]',
    'duplicate inline text': '[ lead ]Lead[/lead][text]A[/text][ TEXT ]B[/TEXT]'
};
for (const [name, text_body] of Object.entries(invalidBodies)) {
    test(`rejects ${name} with an actionable input error`, () => {
        assert.throws(() => parseOriginalMail({ subject: 'Titel', text_body }),
            (error) => error.statusCode === 400 && error.message.startsWith('Ungültige Original-Mail:'));
    });
}

test('requires a nonempty subject and never falls back to a different mail version', () => {
    assert.throws(() => parseOriginalMail({ subject: ' ', text_body: markedBody }), /Betreff/);
    assert.throws(() => parseOriginalMail({ subject: 'Titel', html_body: '<p>Keine Markierungen</p>', text_body: markedBody }), /erforderlich/);
});

test('accepts inline markers, mixed case and whitespace without changing article wording', () => {
    const article = parseOriginalMail({ subject: 'Titel', text_body:
        '[ lead ]Lead mit KI.[ / LeAd ] [ TeXt ]Erster Absatz.' +
        '[ zwischenTitel ]Nachfrage & Angebot[ / ZWISCHENTITEL ]Direkter Folgeabsatz.' +
        '[ZWISCHENTITEL]Programm und Anmeldung[ / zwischentitel ][ / text ]' });
    assert.equal(article.lead, 'Lead mit KI.');
    assert.equal(article.content_html, '<p>Erster Absatz.</p>\n' +
        '<p><strong>Nachfrage &amp; Angebot</strong><br>Direkter Folgeabsatz.</p>\n' +
        '<p><strong>Programm und Anmeldung</strong></p>');
    assert.equal(article.content_text, 'Erster Absatz.\n\nNachfrage & Angebot\n\nDirekter Folgeabsatz.\n\nProgramm und Anmeldung');
});

test('renders consecutive standalone headings and a heading-only text block', () => {
    for (const [text, expected] of [
        ['[ZWISCHENTITEL]A[/ZWISCHENTITEL][ZWISCHENTITEL]B[/ZWISCHENTITEL]Text.',
            '<p><strong>A</strong></p>\n<p><strong>B</strong><br>Text.</p>'],
        ['[ZWISCHENTITEL]Schluss & Anmeldung[/ZWISCHENTITEL]',
            '<p><strong>Schluss &amp; Anmeldung</strong></p>']
    ]) {
        const article = parseOriginalMail({ subject: 'Titel', text_body: `[LEAD]Lead[/LEAD][TEXT]${text}[/TEXT]` });
        assert.equal(article.content_html, expected);
    }
});

test('TITEL is an alias for section headings in plain text and HTML with identical formatting', () => {
    const expected = parseOriginalMail({ subject: 'Beitragstitel aus Betreff', text_body: markedBody });
    for (const variant of ['TITEL', 'titel', ' TiTeL ']) {
        const body = markedBody.replaceAll('ZWISCHENTITEL', variant);
        for (const input of [{ text_body: body }, { html_body: `<div>${body.replaceAll('\n', '<br>')}</div>` }]) {
            const article = parseOriginalMail({ subject: expected.title, ...input });
            assert.equal(article.title, expected.title);
            assert.equal(article.lead, expected.lead);
            assert.equal(article.content_html, expected.content_html);
            assert.equal(article.content_text, expected.content_text);
        }
    }
    const standalone = parseOriginalMail({ subject: expected.title, text_body:
        '[LEAD]Lead[/LEAD][TEXT]Text.[TITEL]Schlusszeile[/TITEL][/TEXT]' });
    assert.equal(standalone.content_html, '<p>Text.</p>\n<p><strong>Schlusszeile</strong></p>');
    assert.throws(() => parseOriginalMail({ subject: expected.title, text_body:
        '[LEAD]Lead[/LEAD][TITEL]Ausserhalb[/TITEL][TEXT]Text[/TEXT]' }), /falsch verschachtelt/);
});

test('accepts inline HTML markers with formatting, spaces and a standalone final heading', () => {
    const article = parseOriginalMail({ subject: 'Titel', html_body:
        '<p><b>[ lead ]</b>Lead.<b>[ / Lead ]</b></p><p>[ text ]</p>' +
        '<p>Absatz eins.</p><p><strong>[ Zwischentitel ]</strong><b>Programm und Anmeldung</b>' +
        '<strong>[ / Zwischentitel ]</strong></p><p>[ / TEXT ]</p>' });
    assert.equal(article.lead, 'Lead.');
    assert.equal(article.content_html, '<p>Absatz eins.</p>\n<p><strong>Programm und Anmeldung</strong></p>');
});

// Load production modules with a fake network and config, keeping all parsing,
// enrichment and WordPress serialization real. No live APIs are accessible.
function loadModule(relativePath, overrides = {}, fetch = () => { throw new Error('Unexpected network call'); }) {
    const filename = path.resolve(__dirname, '..', relativePath);
    const localRequire = createRequire(filename);
    const module = { exports: {} };
    const wrapper = vm.runInNewContext(`(function(require, module, exports) { ${fs.readFileSync(filename, 'utf8')}\n})`,
        { fetch, Buffer, console, URL, Date, Intl }, { filename });
    wrapper((name) => Object.hasOwn(overrides, name) ? overrides[name] : localRequire(name), module, module.exports);
    return module.exports;
}

const environment = {
    ...require('../src/config/environment'),
    openAiApiKey: 'test-key',
    wordpressBaseUrl: 'https://wordpress.test',
    wordpressUsername: 'test',
    wordpressApplicationPassword: 'test-password',
    wordpressDefaultStatus: 'draft',
    mailAllowedSenders: []
};
const metadata = {
    summary_points: ['Der Büroflächenmarkt verändert sich.'],
    selected_category_keys: ['zinsen_kapitalmaerkte', 'standortfoerderung', 'personen', 'interviews'],
    best_category_key: 'zinsen_kapitalmaerkte',
    keyword_names: ['Büroflächen', 'Vermietung', 'Standortqualität'],
    featured_image_prompt_en: 'A realistic editorial photograph of an office interior with people.',
    featured_image_alt_text_de: 'Menschen in einem Büro.',
    midjourney_prompt_en: 'Realistic editorial photography of an office interior with people.',
    location_names: ['Zürich']
};

function setupFlow(imageEnabled = false) {
    const calls = [];
    const config = { ...environment, enableFeaturedImageGeneration: imageEnabled };
    const fakeFetch = async (url, options = {}) => {
        const body = typeof options.body === 'string' ? JSON.parse(options.body) : options.body;
        calls.push({ url, body, method: options.method || 'GET' });
        let result;
        if (url === 'https://api.openai.com/v1/responses') result = { output_text: JSON.stringify(metadata) };
        else if (url === 'https://api.openai.com/v1/images/generations') result = { data: [{ b64_json: Buffer.from('fake-image').toString('base64') }] };
        else if (url.includes('/tags?')) result = [{ id: 42 }];
        else if (url.endsWith('/posts')) result = { id: 123, status: 'draft', title: { rendered: body.title }, slug: body.slug };
        else if (url.endsWith('/posts/123')) result = {};
        else if (url.endsWith('/media')) result = { id: 456, source_url: 'https://wordpress.test/image.jpg' };
        else if (url.endsWith('/media/456')) result = {};
        else throw new Error(`Unexpected network route: ${url}`);
        return { ok: true, json: async () => result };
    };
    const services = loadModule('src/services/openAiService.js', { '../config/environment': config }, fakeFetch);
    const wordpress = loadModule('src/services/wordpressService.js', { '../config/environment': config }, fakeFetch);
    let handler;
    loadModule('src/functions/processOriginalMailToWordPress.js', {
        '@azure/functions': { app: { http: (_name, registration) => { handler = registration.handler; } } },
        '../config/environment': config,
        '../services/openAiService': services,
        '../services/wordpressService': wordpress
    });
    return {
        calls,
        invoke: (body) => handler({ method: 'POST', json: async () => body }, { log: () => {} })
    };
}

for (const imageEnabled of [false, true]) {
    test(`original endpoint preserves source and stores all metadata (image generation ${imageEnabled})`, async () => {
        const { calls, invoke } = setupFlow(imageEnabled);
        const response = await invoke({ subject: 'Betreff als Titel', from: 'editor@example.com', text_body: markedBody });
        assert.equal(response.status, 200, response.jsonBody.message);
        const aiCall = calls.find((call) => call.url.endsWith('/responses'));
        const aiInput = JSON.parse(aiCall.body.input[1].content[0].text);
        assert.equal(aiInput.title, 'Betreff als Titel');
        assert.equal(aiInput.lead, 'Der Büroflächenmarkt verändert sich.');
        assert.doesNotMatch(aiInput.source_text, /\[|Signatur|Hinweis/);
        const schema = aiCall.body.text.format.schema;
        assert.equal(schema.properties.title, undefined);
        assert.equal(schema.properties.lead, undefined);
        assert.ok(!schema.required.includes('title') && !schema.required.includes('lead'));
        const post = calls.find((call) => call.url.endsWith('/posts')).body;
        assert.equal(post.title, aiInput.title);
        assert.equal(post.excerpt, aiInput.lead);
        assert.equal(post.content, expectedHtml);
        assert.equal(post.status, 'draft');
        assert.ok(post.categories.length >= 3);
        assert.ok(post.tags.length >= 3);
        const acf = Object.assign({}, ...calls.filter((call) => call.body?.acf).map((call) => call.body.acf));
        assert.equal(acf[configField('Lead')], aiInput.lead);
        assert.match(acf[configField('Summary')], /<ul>/);
        assert.match(acf[configField('MidjourneyPrompt')], /--ar 2:1 --q 2 --no logos, text, cartoon$/);
        assert.equal(acf[configField('Location')], 'Zürich');
        assert.ok(acf[configField('BestCategory')]);
        assert.equal(acf[configField('Sources')], '');
        assert.match(acf[configField('EmailText')], /\[LEAD\]/);
        assert.match(acf[configField('EmailText')], /Signatur/);
        assert.equal(calls.some((call) => call.url.endsWith('/images/generations')), imageEnabled);
        assert.equal(response.jsonBody.created_post.featured_image_media_id, imageEnabled ? 456 : null);
    });
}
function configField(name) {
    return environment[`wordpressAcf${name}FieldName`];
}

test('original endpoint rejects invalid markers before any API call or WordPress write', async () => {
    const { calls, invoke } = setupFlow(true);
    const response = await invoke({ subject: 'Titel', text_body: 'Unmarkierter Text' });
    assert.equal(response.status, 400);
    assert.equal(response.jsonBody.failed_step, 'parse_original_mail');
    assert.match(response.jsonBody.message, /\[LEAD\].*\[TEXT\]/);
    assert.equal(calls.length, 0);
});

test('original endpoint uses HTML body markers all the way to WordPress', async () => {
    const { calls, invoke } = setupFlow();
    const html_body = '<div>[LEAD]</div><div>Der Büroflächenmarkt verändert sich.</div><div>[/LEAD]</div>' +
        '<div>[TEXT]</div><div>Erster Absatz.</div><div>[ZWISCHENTITEL]</div>' +
        '<div>Nachfrage &amp; Angebot</div><div>[/ZWISCHENTITEL]</div>' +
        '<div>Folgeabsatz.</div><div>[/TEXT]</div><div>Signatur</div>';
    const response = await invoke({ subject: 'HTML-Titel', html_body, text_body: 'Abweichende Version' });
    assert.equal(response.status, 200, response.jsonBody.message);
    const post = calls.find((call) => call.url.endsWith('/posts')).body;
    assert.equal(post.title, 'HTML-Titel');
    assert.equal(post.excerpt, 'Der Büroflächenmarkt verändert sich.');
    assert.equal(post.content, '<p>Erster Absatz.</p>\n<p><strong>Nachfrage &amp; Angebot</strong><br>Folgeabsatz.</p>');
});

test('original endpoint stores tolerant inline markers and a bold closing line without changing error responses', async () => {
    const { calls, invoke } = setupFlow();
    const response = await invoke({ subject: 'Titel', text_body:
        '[ lead ]Lead.[ / LeAd ][ text ]Absatz.[ zwischentitel ]Schlusszeile.[ / ZWISCHENTITEL ][ / TEXT ]' });
    assert.equal(response.status, 200, response.jsonBody.message);
    const post = calls.find((call) => call.url.endsWith('/posts')).body;
    assert.equal(post.excerpt, 'Lead.');
    assert.equal(post.content, '<p>Absatz.</p>\n<p><strong>Schlusszeile.</strong></p>');

    calls.length = 0;
    const invalid = await invoke({ subject: 'Titel', text_body: '[lead]Lead.[/lead][text]Ohne Abschluss.' });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.jsonBody.success, false);
    assert.equal(invalid.jsonBody.failed_step, 'parse_original_mail');
    assert.match(invalid.jsonBody.message, /schliessende Markierung fehlt/);
    assert.ok(invalid.jsonBody.correlation_id);
    assert.equal(calls.length, 0);
});

test('rewrite request keeps its existing input and title/excerpt/content schema', async () => {
    let payload;
    const service = loadModule('src/services/openAiService.js', { '../config/environment': environment }, async (_url, options) => {
        payload = JSON.parse(options.body);
        return { ok: false, status: 418, text: async () => 'Stop after request inspection' };
    });
    await assert.rejects(service.rewriteMailWithOpenAi({ subject: 'News', from: 'editor@example.com', sourceText: 'Unmarkierte Nachricht.' }), /OpenAI Fehler 418/);
    const input = JSON.parse(payload.input[1].content[0].text);
    assert.equal(input.subject, 'News');
    assert.equal(input.source_text, 'Unmarkierte Nachricht.');
    for (const field of ['title', 'excerpt', 'content_html']) {
        assert.ok(payload.text.format.schema.required.includes(field));
    }
});
