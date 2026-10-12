const OWN_PATTERNS = [
  { eventType: "free_trial", pattern: /^test key generated: <@!?(\d{15,25})> [^\r\n]+$/ },
  { eventType: "hwid_reset", pattern: /^hwid reset: <@!?(\d{15,25})>$/ },
  { eventType: "hwid_reset", pattern: /^admin hwid reset: <@!?(\d{15,25})> by <@!?\d{15,25}>$/ },
  { eventType: "script_request", pattern: /^script requested: <@!?(\d{15,25})> [^\r\n]+$/ },
  { eventType: "license_generated", pattern: /^key generated: <@!?(\d{15,25})> [^\r\n]+$/ },
  { eventType: "purchase_approved", pattern: /^purchase approved: <@!?(\d{15,25})> by <@!?\d{15,25}>$/ },
  { eventType: "burner_reset", pattern: /^burner reset: <@!?(\d{15,25})> by <@!?\d{15,25}>$/ },
  { eventType: "user_reset", pattern: /^user reset: <@!?(\d{15,25})> by <@!?\d{15,25}>$/ },
  { eventType: "license_action", pattern: /^license (?:enabled|disabled|removed): <@!?(\d{15,25})> by <@!?\d{15,25}>(?: role removals \d+)?$/ },
];

function embedText(embed) {
  const data = embed?.toJSON ? embed.toJSON() : embed || {};
  return [
    data.title, data.description, data.author?.name, data.footer?.text,
    ...(data.fields || []).flatMap((field) => [field.name, field.value]),
  ].filter(Boolean).join("\n");
}

function externalUserId(message, text) {
  const mentions = [...text.matchAll(/<@!?(\d{15,25})>/g)].map((match) => match[1]);
  const uniqueMentions = [...new Set(mentions)];
  if (uniqueMentions.length === 1) return uniqueMentions[0];
  if (uniqueMentions.length > 1) return "";

  const relevantValues = (message.embeds || []).flatMap((embed) => {
    const data = embed?.toJSON ? embed.toJSON() : embed || {};
    return (data.fields || [])
      .filter((field) => /^(?:user|member|ticket (?:owner|creator)|opened by|verified user)$/i.test(String(field.name || "").trim()))
      .map((field) => String(field.value || ""));
  });
  const ids = relevantValues.flatMap((value) => [...value.matchAll(/\b(\d{15,25})\b/g)].map((match) => match[1]));
  const uniqueIds = [...new Set(ids)];
  return uniqueIds.length === 1 ? uniqueIds[0] : "";
}

export function parseCountableLog(message, { ownBotId, ticketToolBotId, ticketKingBotId, doubleCounterBotId }) {
  const authorId = String(message.author?.id || "");
  const content = String(message.content || "").trim();

  if (authorId === ownBotId) {
    for (const entry of OWN_PATTERNS) {
      const match = content.match(entry.pattern);
      if (match) return { eventType: entry.eventType, discordUserId: match[1] };
    }
    return null;
  }

  const text = [content, ...(message.embeds || []).map(embedText)].filter(Boolean).join("\n").trim();
  if (!text) return null;
  const discordUserId = externalUserId(message, text);
  if (!discordUserId) return null;

  if ([ticketToolBotId, ticketKingBotId].filter(Boolean).includes(authorId) && /(?:ticket.{0,40}(?:created|opened)|(?:created|opened).{0,40}ticket)/i.test(text)) {
    return { eventType: "ticket_opened", discordUserId };
  }
  if (authorId === doubleCounterBotId &&
      /(?:successful verification|verification successful|successfully verified|has been verified)/i.test(text) &&
      !/(?:failed|denied|alt detected|vpn)/i.test(text)) {
    return { eventType: "verification", discordUserId };
  }
  return null;
}

