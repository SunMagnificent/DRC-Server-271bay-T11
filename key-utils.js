const crypto = require('crypto');

const KEY_TYPES = new Set(['activation', 'renewal']);
const PREFIX_RE = /^[A-Z0-9-]{1,16}$/i;

function normalizeKeyType(value) {
    const type = value == null || value === '' ? 'activation' : String(value).trim().toLowerCase();
    if (!KEY_TYPES.has(type)) throw new Error('Invalid key type');
    return type;
}

function normalizeKeyPrefix(value) {
    const prefix = value == null ? '' : String(value).trim().toUpperCase();
    if (!prefix) return '';
    if (!PREFIX_RE.test(prefix)) throw new Error('Invalid key prefix');
    return prefix;
}

function buildKeyCode(prefix = '', randomPart) {
    const normalizedPrefix = normalizeKeyPrefix(prefix);
    const body = randomPart == null ? crypto.randomBytes(16).toString('hex').toUpperCase() : String(randomPart).toUpperCase();
    return `${normalizedPrefix}${body}`;
}

function calculateActivationExpiry(activationAt, validDays) {
    const start = new Date(activationAt);
    const days = Math.max(1, Number.parseInt(validDays, 10) || 30);
    if (Number.isNaN(start.getTime())) throw new Error('Invalid activation time');
    start.setDate(start.getDate() + days);
    return start;
}

function deriveValidDays(createdAt, expireDate) {
    const created = new Date(createdAt);
    const expire = new Date(expireDate);
    const diffDays = (expire.getTime() - created.getTime()) / (24 * 3600 * 1000);
    if (!Number.isFinite(diffDays)) return 1;
    return Math.max(1, Math.ceil(diffDays));
}

module.exports = {
    KEY_TYPES,
    normalizeKeyType,
    normalizeKeyPrefix,
    buildKeyCode,
    calculateActivationExpiry,
    deriveValidDays
};
