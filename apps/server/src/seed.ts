import type { Engine } from "@reflow/core";

/** Demo program: counter (ephemeral vs persistent vars, rendered view) plus a
 * chat app implemented ENTIRELY in Reflow cells — persistent conversation via
 * pvar, agent() for replies (which can create new cells in this same graph). */
export function seedGraph(e: Engine): void {
  e.addCell("count = var(0)", { id: "c_count", position: { x: 40, y: 60 } });
  e.addCell("best = pvar(0)", { id: "c_best", position: { x: 40, y: 220 } });
  e.addCell("doubled = count * 2", { id: "c_doubled", position: { x: 360, y: 60 } });
  e.addCell(
    [
      "view = ui.column(",
      "  ui.h1('Counter'),",
      "  ui.text('Count: ' + count, {testid: 'count-text'}),",
      "  ui.text('Doubled: ' + doubled, {testid: 'doubled-text'}),",
      "  ui.text('Best: ' + best, {testid: 'best-text'}),",
      "  ui.row(",
      "    ui.button('-1', set('count', count - 1), {testid: 'dec'}),",
      "    ui.button('+1', set('count', count + 1), {testid: 'inc'}),",
      "    ui.button('Save best', set('best', count > best ? count : best), {testid: 'save-best'})",
      "  )",
      ")",
    ].join("\n"),
    { id: "c_view", position: { x: 360, y: 220 } },
  );

  // ---- chat, made of cells ----
  e.addCell("chatMessages = pvar([])", { id: "c_chat_msgs", position: { x: 760, y: 60 } });
  e.addCell("chatDraft = var('')", { id: "c_chat_draft", position: { x: 760, y: 180 } });
  e.addCell(
    "chatConvo = join(map(chatMessages, m => m.role + ': ' + m.text), '\\n')",
    { id: "c_chat_convo", position: { x: 1060, y: 60 } },
  );
  e.addCell(
    "awaitingReply = len(chatMessages) > 0 && last(chatMessages).role == 'user'",
    { id: "c_chat_await", position: { x: 1060, y: 180 } },
  );
  e.addCell("chatReply = awaitingReply ? agent(chatConvo) : null", {
    id: "c_chat_reply",
    position: { x: 1060, y: 300 },
  });
  e.addCell(
    [
      "chat = ui.column(",
      "  ui.h2('Chat'),",
      "  len(chatMessages) == 0",
      "    ? ui.text('Ask me anything — I can create and edit cells too.', {testid: 'chat-empty'})",
      "    : map(chatMessages, m => ui.text(m.role + ': ' + m.text, {testid: 'chat-msg'})),",
      "  awaitingReply ? ui.text('assistant: ' + (chatReply ?? '…'), {testid: 'chat-reply'}) : null,",
      "  ui.row(",
      "    ui.input(chatDraft, set('chatDraft'), {testid: 'chat-input', placeholder: 'Message…'}),",
      "    ui.button('Send',",
      "      [set('chatMessages', push(awaitingReply && chatReply != null ? push(chatMessages, {role: 'assistant', text: chatReply}) : chatMessages, {role: 'user', text: chatDraft})),",
      "       set('chatDraft', '')],",
      "      {testid: 'chat-send'})",
      "  )",
      ")",
    ].join("\n"),
    { id: "c_chat_view", position: { x: 760, y: 420 } },
  );
}
