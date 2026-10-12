import test from "node:test";
import assert from "node:assert/strict";
import { parseCountableLog } from "../src/log-counter.js";

const ids = {
  ownBotId: "1547954845154148393",
  ticketToolBotId: "1506999581722804274",
  ticketKingBotId: "710034409214181396",
  doubleCounterBotId: "703886990948565003",
};
const message = (authorId, content = "", embeds = []) => ({ author: { id: authorId }, content, embeds });

test("log counter accepts only exact Ghost audit formats", () => {
  assert.deepEqual(parseCountableLog(message(ids.ownBotId,
    "test key generated: <@1524158831540572441> KEY-1234...5678"), ids),
  { eventType: "free_trial", discordUserId: "1524158831540572441" });
  assert.deepEqual(parseCountableLog(message(ids.ownBotId,
    "admin hwid reset: <@1524158831540572441> by <@1531660951361683570>"), ids),
  { eventType: "hwid_reset", discordUserId: "1524158831540572441" });
  assert.equal(parseCountableLog(message(ids.ownBotId,
    "random message <@1524158831540572441>"), ids), null);
  assert.equal(parseCountableLog(message("999999999999999999",
    "test key generated: <@1524158831540572441> KEY-1234"), ids), null);
});

test("external logs require the official bot ID, a success phrase, and one unambiguous user", () => {
  const verified = [{ title: "Verification successful", description: "User <@1524158831540572441> has been verified" }];
  assert.deepEqual(parseCountableLog(message(ids.doubleCounterBotId, "", verified), ids),
    { eventType: "verification", discordUserId: "1524158831540572441" });
  assert.equal(parseCountableLog(message(ids.doubleCounterBotId, "",
    [{ title: "Verification failed", description: "User <@1524158831540572441>" }]), ids), null);
  assert.equal(parseCountableLog(message(ids.doubleCounterBotId, "",
    [{ title: "Verification successful", description: "<@1524158831540572441> linked to <@1524932297562918942>" }]), ids), null);

  const ticket = [{ title: "Ticket created", fields: [{ name: "Ticket Owner", value: "<@1524158831540572441>" }] }];
  assert.deepEqual(parseCountableLog(message(ids.ticketToolBotId, "", ticket), ids),
    { eventType: "ticket_opened", discordUserId: "1524158831540572441" });
  assert.deepEqual(parseCountableLog(message(ids.ticketKingBotId, "", ticket), ids),
    { eventType: "ticket_opened", discordUserId: "1524158831540572441" });
  assert.equal(parseCountableLog(message(ids.ticketKingBotId, "", [{ title: "Ticket closed", description: "<@1524158831540572441>" }]), ids), null);
  assert.equal(parseCountableLog(message("999999999999999999", "", ticket), ids), null);
});

