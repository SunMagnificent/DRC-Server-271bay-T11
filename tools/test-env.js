const { randomBytes } = require('node:crypto');

process.env.DRC_TOKEN_SECRET = randomBytes(32).toString('hex');
process.env.SESSION_SECRET = randomBytes(32).toString('hex');
