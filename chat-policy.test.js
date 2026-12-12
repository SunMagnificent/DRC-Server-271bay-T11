const test = require('node:test');
const assert = require('node:assert/strict');
const { canReadPrivateConversation } = require('./chat-policy');

test('普通用户不能因为对方是管理员而读取私聊', () => {
    assert.equal(canReadPrivateConversation({ isAdminReader: false, isFriend: false }), false);
});

test('普通用户只能读取已建立好友关系的私聊', () => {
    assert.equal(canReadPrivateConversation({ isAdminReader: false, isFriend: true }), true);
});

test('管理员可以读取私聊会话', () => {
    assert.equal(canReadPrivateConversation({ isAdminReader: true, isFriend: false }), true);
});
