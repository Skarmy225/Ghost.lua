import { ChannelType, SlashCommandBuilder } from "discord.js";

export const scriptCommand = new SlashCommandBuilder()
  .setName("script")
  .setDescription("Manage saved script URLs")
  .setDMPermission(false)
  .addSubcommand((subcommand) =>
    subcommand
      .setName("execute")
      .setDescription("Get or create your script key")
      .addStringOption((option) =>
        option
          .setName("script")
          .setDescription("Saved script URL name")
          .setRequired(true)
          .setAutocomplete(true)
          .setMaxLength(64)
      )
  )
  .addSubcommandGroup((group) =>
    group
      .setName("url")
      .setDescription("Manage saved script URLs")
      .addSubcommand((subcommand) =>
        subcommand
          .setName("list")
          .setDescription("List saved script URLs")
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("add")
          .setDescription("Save a script URL")
          .addStringOption((option) =>
            option
              .setName("name")
              .setDescription("Short script name")
              .setRequired(true)
              .setMaxLength(64)
          )
          .addStringOption((option) =>
            option
              .setName("url")
              .setDescription("HTTPS script URL")
              .setRequired(true)
              .setMaxLength(1000)
          )
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("remove")
          .setDescription("Remove a saved script URL")
          .addStringOption((option) =>
            option
              .setName("name")
              .setDescription("Saved script name")
              .setRequired(true)
              .setAutocomplete(true)
              .setMaxLength(64)
          )
      )
  );

export const resetCommand = new SlashCommandBuilder()
  .setName("reset")
  .setDescription("Reset stored Discord user data")
  .setDMPermission(false)
  .addSubcommand((subcommand) =>
    subcommand
      .setName("user")
      .setDescription("Reset stored Discord user data")
      .addUserOption((option) =>
        option.setName("user").setDescription("Discord user to reset").setRequired(true)
      )
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName("hwid")
      .setDescription("Reset your HWID")
  );

export const burnCommand = new SlashCommandBuilder()
  .setName("burn")
  .setDescription("Manage burner access")
  .setDMPermission(false)
  .addSubcommand((subcommand) =>
    subcommand
      .setName("reset")
      .setDescription("Let a user claim another burner key")
      .addUserOption((option) =>
        option.setName("user").setDescription("Discord user to reset").setRequired(true)
      )
  );

export const setupCommand = new SlashCommandBuilder()
  .setName("setup")
  .setDescription("Set up public bot panels")
  .setDMPermission(false)
  .addSubcommand((subcommand) =>
    subcommand
      .setName("server")
      .setDescription("Set up all selling panels")
      .addChannelOption((option) =>
        option
          .setName("access")
          .setDescription("Customer access channel")
          .setRequired(true)
          .addChannelTypes(ChannelType.GuildText)
      )
      .addChannelOption((option) =>
        option
          .setName("admin")
          .setDescription("Private staff approval channel")
          .setRequired(true)
          .addChannelTypes(ChannelType.GuildText)
      )
      .addChannelOption((option) =>
        option
          .setName("logs")
          .setDescription("Private audit log channel")
          .setRequired(true)
          .addChannelTypes(ChannelType.GuildText)
      )
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName("panel")
      .setDescription("Post one panel in this channel")
      .addStringOption((option) =>
        option
          .setName("type")
          .setDescription("Panel type")
          .setRequired(true)
          .addChoices(
            { name: "licenses", value: "licenses" },
            { name: "script", value: "script" },
            { name: "script url", value: "script_url" },
            { name: "purchase", value: "purchase" },
            { name: "status", value: "status" }
          )
      )
  );

export const countCommand = new SlashCommandBuilder()
  .setName("count")
  .setDescription("Store recognized user logs and remove the stored messages")
  .setDMPermission(false);

export const statsCommand = new SlashCommandBuilder()
  .setName("stats")
  .setDescription("View a user's license and counted activity")
  .setDMPermission(false)
  .addUserOption((option) =>
    option.setName("user").setDescription("Discord user to view").setRequired(true)
  );

export const commands = [
  scriptCommand.toJSON(),
  resetCommand.toJSON(),
  burnCommand.toJSON(),
  setupCommand.toJSON(),
  countCommand.toJSON(),
  statsCommand.toJSON()
];
