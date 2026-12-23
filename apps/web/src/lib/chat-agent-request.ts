export function resolveAgentHistory(
  dbMessages: Array<{ id?: string; role: string; content: string }>,
  isResume: boolean,
  editMessageId?: string,
  submittedMessage?: string,
): { history: Array<{ role: string; content: string }>; userMessage?: string } {
  if (editMessageId) {
    const editedIndex = dbMessages.findIndex(
      (message) => message.id === editMessageId && message.role === "user",
    );
    if (editedIndex < 0) throw new Error("edited user message not found");
    if (isResume) {
      return { history: dbMessages.slice(0, editedIndex + 1), userMessage: undefined };
    }
    return {
      history: dbMessages.slice(0, editedIndex),
      userMessage: submittedMessage ?? dbMessages[editedIndex].content,
    };
  }

  if (isResume) return { history: dbMessages, userMessage: undefined };

  const history = [...dbMessages];
  const userMessage = history.pop()?.content;
  return { history, userMessage };
}
