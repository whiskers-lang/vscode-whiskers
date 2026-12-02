const assert = require('node:assert/strict');
const test = require('node:test');
const { parse } = require('../out/parser');

const cases = [
    { template: '{{name}}', kind: 'variable', name: 'name', sigil: '' },
    { template: '{{{html}}}', kind: 'triple', name: 'html', sigil: '{{{' },
    { template: '{{& html}}', kind: 'unescaped', name: 'html', sigil: '&' },
    { template: '{{@index}}', kind: 'variable-meta', name: '@index', sigil: '@' },
    { template: '{{#items}}', kind: 'section-open', name: 'items', sigil: '#' },
    { template: '{{/items}}', kind: 'section-close', name: 'items', sigil: '/' },
    { template: '{{> header}}', kind: 'partial', name: 'header', sigil: '>' },
    { template: '{{!note}}', kind: 'comment', name: 'note', sigil: '!' },
    { template: '{{=<% %>=}}', kind: 'set-delimiter', name: '<% %>', sigil: '=' },
];

for (const expected of cases) {
    test(`parses ${expected.kind}`, () => {
        const tag = singleTag(expected.template);

        assert.equal(tag.kind, expected.kind);
        assert.equal(tag.name, expected.name);
        assert.equal(tag.sigil, expected.sigil);
        assert.equal(sourceSpan(expected.template, tag.tagOffset, tag.tagLength), expected.template);
        assert.equal(sourceSpan(expected.template, tag.nameOffset, tag.nameLength), expected.name);

        if (tag.sigilLength > 0) {
            assert.equal(
                sourceSpan(expected.template, tag.sigilOffset, tag.sigilLength),
                expected.sigil,
            );
        }
    });
}

test('parses every block sigil as a section opener', () => {
    for (const sigil of '#^*%?<~$') {
        const tag = singleTag(`{{${sigil}value}}`);
        assert.equal(tag.kind, 'section-open');
        assert.equal(tag.sigil, sigil);
        assert.equal(tag.name, 'value');
    }
});

test('parses a dynamic partial sigil', () => {
    const tag = singleTag('{{>* template}}');
    assert.equal(tag.kind, 'partial');
    assert.equal(tag.sigil, '>*');
    assert.equal(sourceSpan('{{>* template}}', tag.sigilOffset, tag.sigilLength), '>*');
});

test('applies a delimiter change to following tags', () => {
    const template = '{{=<% %>=}}<%#items%><%name%><%/items%>';
    const tags = parse(template);

    assert.deepEqual(tags.map(tag => tag.kind), [
        'set-delimiter',
        'section-open',
        'variable',
        'section-close',
    ]);
    assert.deepEqual(tags.map(tag => tag.name), ['<% %>', 'items', 'name', 'items']);
    assert.equal(tags[0].customDelim, false);

    for (const tag of tags.slice(1)) {
        assert.equal(tag.customDelim, true);
        assert.equal(tag.openDelimLen, 2);
        assert.equal(tag.closeDelimLen, 2);
        assert.equal(sourceSpan(template, tag.tagOffset, tag.tagLength),
            template.slice(tag.tagOffset, tag.tagOffset + tag.tagLength));
    }
});

test('supports arbitrary delimiter pairs and restores defaults', () => {
    const template = '{{=[[ ]]=}}[[value]][[={{ }}=]]{{after}}';
    const tags = parse(template);

    assert.deepEqual(tags.map(tag => [tag.kind, tag.name]), [
        ['set-delimiter', '[[ ]]'],
        ['variable', 'value'],
        ['set-delimiter', '{{ }}'],
        ['variable', 'after'],
    ]);
    assert.equal(tags[1].customDelim, true);
    assert.equal(tags[1].openDelimLen, 2);
    assert.equal(tags[1].closeDelimLen, 2);
    assert.equal(tags[2].customDelim, true);
    assert.equal(tags[3].customDelim, false);
    assert.equal(sourceSpan(template, tags[3].tagOffset, tags[3].tagLength), '{{after}}');
});

function singleTag(template) {
    const tags = parse(template);
    assert.equal(tags.length, 1);
    return tags[0];
}

test('parses interpolation lambda arguments without opening a section', () => {
    for (const [prefix, open, close] of [
        ['', '{{', '}}'],
        ['{{=[[ ]]=}}', '[[', ']]'],
    ]) {
        const template = prefix + `${open}#items:item${close}` +
            `${open}foo "abc" 2 *item.name bare${close}` +
            `${open}item${close}${open}/items${close}${open}after${close}`;
        const tags = parse(template);
        const lambda = tags.find(tag => tag.name === 'foo');
        assert.equal(lambda.kind, 'variable');
        assert.equal(lambda.hasArguments, true);
        assert.equal(lambda.depth, 1);
        assert.deepEqual(lambda.aliases, []);
        assert.deepEqual(lambda.arguments.map(argument => ({
            kind: argument.kind,
            text: sourceSpan(template, argument.offset, argument.length),
        })), [
            { kind: 'string', text: '"abc"' },
            { kind: 'number', text: '2' },
            { kind: 'dynamic', text: 'item.name' },
            { kind: 'string', text: 'bare' },
        ]);
        assert.equal(template[lambda.arguments[2].sigilOffset], '*');
        assert.deepEqual(tags.find(tag => tag.name === 'item').scopeAliases.map(alias => alias.name), ['item']);
        assert.equal(tags.find(tag => tag.name === 'after').depth, 0);
        assert.deepEqual(tags.find(tag => tag.name === 'after').scopeAliases, []);
    }
});

test('plain variables with trailing whitespace have no arguments', () => {
    const tag = singleTag('{{foo  }}');
    assert.equal(tag.hasArguments, false);
    assert.deepEqual(tag.arguments, []);
});

function sourceSpan(template, offset, length) {
    return template.slice(offset, offset + length);
}

test('parses trailing aliases after arguments without treating quoted colons as declarations', () => {
    for (const [prefix, open, close] of [
        ['', '{{', '}}'],
        ['{{=[[ ]]=}}', '[[', ']]'],
    ]) {
        const template = prefix + `${open}#choose "label:inside" 42 *user.name : selection ${close}` +
            `${open}selection${close}${open}/choose${close}`;
        const tags = parse(template);
        const section = tags.find(tag => tag.kind === 'section-open');
        assert.deepEqual(section.aliases.map(alias => ({
            name: alias.name,
            text: sourceSpan(template, alias.offset, alias.length),
        })), [{ name: 'selection', text: 'selection' }]);
        assert.deepEqual(section.arguments.map(argument => ({
            kind: argument.kind,
            text: sourceSpan(template, argument.offset, argument.length),
        })), [
            { kind: 'string', text: '"label:inside"' },
            { kind: 'number', text: '42' },
            { kind: 'dynamic', text: 'user.name' },
        ]);
        assert.equal(tags.find(tag => tag.name === 'selection').scopeAliases[0].name, 'selection');
    }
    assert.deepEqual(singleTag('{{#choose "label:inside"}}').aliases, []);
});