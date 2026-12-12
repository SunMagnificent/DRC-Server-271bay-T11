const AUDIO_MAX_BYTES = 20 * 1024 * 1024;
const AUDIO_MIME_TYPES = new Set(['audio/mpeg', 'audio/mp3']);

function isSupportedAudioMime(mime) {
    return AUDIO_MIME_TYPES.has(String(mime || '').split(';')[0].trim().toLowerCase());
}

function audioExtension() {
    return 'mp3';
}

function audioMessagePayload(row, audioFile) {
    return {
        id: row.id,
        username: row.username || row.from_username,
        content: row.content || '',
        messageType: 'audio',
        audioUrl: audioFile ? `/api/chat/audios/${encodeURIComponent(audioFile)}` : null,
        audioExpiresAt: row.audio_expires_at || null,
        audioSize: row.audio_size || 0,
        audioName: row.audio_name || 'MP3 音乐',
        audioDurationMs: row.audio_duration_ms || 0,
        createdAt: row.created_at || new Date().toISOString(),
        isRead: false
    };
}

module.exports = { AUDIO_MAX_BYTES, isSupportedAudioMime, audioExtension, audioMessagePayload };
