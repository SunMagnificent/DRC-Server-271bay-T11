const test = require('node:test');
const assert = require('node:assert/strict');
const {
    normalizeKeyType,
    normalizeKeyPrefix,
    buildKeyCode,
    calculateActivationExpiry,
    deriveValidDays
} = require('./key-utils');

test('legacy and explicit key types normalize predictably', () => {
    assert.equal(normalizeKeyType(undefined), 'activation');
    assert.equal(normalizeKeyType('activation'), 'activation');
    assert.equal(normalizeKeyType('renewal'), 'renewal');
    assert.throws(() => normalizeKeyType('other'), /key type/i);
});

test('custom prefixes are normalized and key codes remain unique-format compatible', () => {
    assert.equal(normalizeKeyPrefix(' vip- '), 'VIP-');
    assert.equal(buildKeyCode('VIP-', 'ABC123'), 'VIP-ABC123');
    assert.throws(() => normalizeKeyPrefix('bad prefix'), /prefix/i);
    assert.throws(() => normalizeKeyPrefix('12345678901234567'), /prefix/i);
});

test('expiry starts at activation time', () => {
    const activationAt = new Date('2026-08-17T10:00:00.000Z');
    assert.equal(
        calculateActivationExpiry(activationAt, 30).toISOString(),
        '2026-09-16T10:00:00.000Z'
    );
});

test('legacy unused keys retain their original duration during migration', () => {
    assert.equal(
        deriveValidDays(new Date('2026-07-01T10:00:00Z'), new Date('2026-07-31T10:00:00Z')),
        30
    );
    assert.equal(
        deriveValidDays(new Date('2026-07-01T10:00:00Z'), new Date('2026-07-01T09:00:00Z')),
        1
    );
});
