export const SERVICES = {
  script: "Get script",
  freeTrial: "Free trial",
  privateAccess: "Private user access",
  purchases: "Purchases",
  hwid: "HWID reset"
};

// Keep existing component bit positions so already-open panels remain safe to use.
export const STATUS_FLAG_BITS = { interactions: 1, script: 2, freeTrial: 4, privateAccess: 8, purchases: 32, hwid: 64, staffTools: 128 };

export function defaultStatusState() {
  const online = Object.fromEntries(Object.keys(STATUS_FLAG_BITS).map((key) => [key, true]));
  const offline = Object.fromEntries(Object.keys(STATUS_FLAG_BITS).map((key) => [key, false]));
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

export function serviceDenial(active, service, { admin, privateUser }) {
  if (admin) return "";
  const off = `Services are ${active.name}.`;
  const flags = active.services;
  if (!flags.interactions) return off;
  if (!flags[service]) return SERVICES[service] ? `${SERVICES[service]} is unavailable. ${off}` : off;
  if (privateUser) return flags.privateAccess ? "" : `Private user access is unavailable. ${off}`;
  return "";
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
  return effective;
}
