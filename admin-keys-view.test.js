const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

const view = fs.readFileSync(require.resolve('./views/admin/keys.ejs'), 'utf8');

test('admin key generator exposes key type and custom prefix fields', () => {
    assert.match(view, /name=["']keyType["']/);
    assert.match(view, /name=["']prefix["']/);
    assert.match(view, /option[^>]+value=["']activation["']/);
    assert.match(view, /option[^>]+value=["']renewal["']/);
});

test('admin key list renders the key type', () => {
    assert.match(view, />类型</);
    assert.match(view, /k\.key_type/);
    assert.match(view, /账号激活/);
    assert.match(view, /账号续费/);
});
