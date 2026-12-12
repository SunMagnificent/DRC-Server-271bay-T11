const test = require('node:test');
const assert = require('node:assert/strict');
const {
    AUDIO_MAX_BYTES,
    isSupportedAudioMime,
    audioExtension,
    audioMessagePayload
} = require('./audio-policy');

test('只接受 MP3 音频类型并拒绝图片类型', () => {
    assert.equal(isSupportedAudioMime('audio/mpeg'), true);
    assert.equal(isSupportedAudioMime('audio/mp3'), true);
    assert.equal(isSupportedAudioMime('image/jpeg'), false);
});

test('MP3 上传大小上限为 20MB', () => {
    assert.equal(AUDIO_MAX_BYTES, 20 * 1024 * 1024);
});

test('音频文件扩展名和消息负载保持稳定', () => {
    assert.equal(audioExtension('audio/mpeg'), 'mp3');
    assert.equal(audioExtension('audio/mp3'), 'mp3');
    assert.equal(audioMessagePayload({ id: 7, username: 'alice', created_at: 'now' }, 'x.mp3').audioUrl, '/api/chat/audios/x.mp3');
});

test('音频消息保留原始文件名', () => {
    assert.equal(audioMessagePayload({ id: 8, username: 'alice', audio_name: '我的歌曲.mp3' }, 'x.mp3').audioName, '我的歌曲.mp3');
});
