function canReadPrivateConversation({ isAdminReader, isFriend }) {
    return Boolean(isAdminReader || isFriend);
}

module.exports = { canReadPrivateConversation };
