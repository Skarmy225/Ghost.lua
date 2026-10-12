export const SERVICES = {
  interactions: "Bot interactions",
  script: "Get script",
  freeTrial: "Free trial",
  privateAccess: "Private user access",
  verifiedAccess: "Verified user access",
  purchases: "Purchases",
  hwid: "HWID reset",
  staffTools: "Moderator tools"
};

export function defaultStatusState() {
  const online = Object.fromEntries(Object.keys(SERVICES).map((key) => [key, true]));
  const offline = Object.fromEntries(Object.keys(SERVICES).map((key) => [key, false]));
  const presets = [
    { id: "online", name: "🟢・ONLINE・🟢", services: online },
    { id: "offline", name: "🔴・OFFLINE・🔴", services: offline },
    { id: "private", name: "🟩・PRIVATE ONLINE・🟩", services: { ...offline, interactions: true, script: true, privateAccess: true, hwid: true } }
  ];
  return { presets, active: structuredClone(presets[0]), changedAt: 0, changes: [] };
}

export function serviceForInteraction(interaction) {
  const id = interaction.customId || "";
  if (id.startsWith("burner:") || id === "purchase:free-trial") return "freeTrial";
  if (id === "script:reset-hwid") return "hwid";
  if (id === "script:execute" || id === "script:choose-execute") return "script";
  if (id.startsWith("purchase:")) return "purchases";
  if (id.startsWith("license:") || id.startsWith("script-url:") || id.startsWith("status:")) return "staffTools";
  const sub = interaction.options?.getSubcommand?.(false);
  if (interaction.commandName === "script" && sub === "execute") return "script";
  if (interaction.commandName === "reset" && sub === "hwid") return "hwid";
  return "staffTools";
}

export function serviceDenial(active, service, { admin, privateUser, verified, staff }) {
  if (admin) return "";
  const off = `Services are ${active.name}.`;
  const flags = active.services;
  if (!flags.interactions) return off;
  if (!flags[service]) return `${SERVICES[service]} is unavailable. ${off}`;
  // Private members commonly also have the verified role. Their private access takes priority.
  if (privateUser) return flags.privateAccess ? "" : `Private user access is unavailable. ${off}`;
  if (staff && flags.staffTools) return "";
  if (verified) return flags.verifiedAccess ? "" : `Verified user access is unavailable. ${off}`;
  return "You need the verified role to use this service.";
}

export function serviceChanges(previous, next) {
  const before = effectiveServices(previous);
  const after = effectiveServices(next);
  return Object.keys(SERVICES).filter((key) => before[key] !== after[key])
    .map((key) => ({ key, enabled: after[key] }));
}

export function effectiveServices(flags) {
  const effective = Object.fromEntries(Object.keys(SERVICES).map((key) => [key, flags.interactions && flags[key]]));
  effective.script &&= effective.privateAccess;
  effective.hwid &&= effective.privateAccess;
  effective.freeTrial &&= effective.privateAccess || effective.verifiedAccess;
  effective.purchases &&= effective.privateAccess || effective.verifiedAccess;
  return effective;
}
