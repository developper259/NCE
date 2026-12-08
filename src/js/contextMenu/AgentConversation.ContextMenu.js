function buildAgentConversationContextMenu(sidebar, options = {}) {
  const menu = {};
  if (options.includeOpen !== false) {
    menu.open = {
      name: "Open session",
      callback: (session) => sidebar.openSession(session?.id),
    };
  }
  menu.rename = {
    name: "Rename session",
    callback: (session) => options.conversation
      ? sidebar.beginConversationRename(session?.id)
      : sidebar.startRenameSession(session?.id),
  };
  menu.delete = {
    name: "Delete session",
    callback: (session) => sidebar.deleteSession(session?.id),
  };
  return menu;
}
