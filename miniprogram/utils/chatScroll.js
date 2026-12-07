function scrollChatToLatest(view, nextTick) {
  const revision = (view.chatScrollRevision || 0) + 1;
  view.chatScrollRevision = revision;
  const anchor = `chat-bottom-${revision}`;
  view.setData({ scrollEndId: "", bottomAnchorId: anchor }, () => {
    nextTick(() => {
      if (view.chatScrollRevision === revision) view.setData({ scrollEndId: anchor });
    });
  });
}

function cancelChatScroll(view) {
  view.chatScrollRevision = (view.chatScrollRevision || 0) + 1;
}

module.exports = { scrollChatToLatest, cancelChatScroll };
