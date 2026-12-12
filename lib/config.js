function requireEnv(name) {
    const value = process.env[name];
    if (!value?.trim()) throw new Error('请设置环境变量 ' + name);
    return value;
}

function allowsPlaygroundOrigin(origin, host) {
    if (!origin) return false;
    const configured = process.env.PLAYGROUND_ORIGIN;
    if (configured) return origin === configured;
    try {
        const url = new URL(origin);
        return (url.protocol === 'http:' || url.protocol === 'https:') &&
            origin === url.origin && url.host === host;
    } catch {
        return false;
    }
}

module.exports = { requireEnv, allowsPlaygroundOrigin };
