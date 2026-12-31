const { SlashCommandBuilder, ChannelType } = require('discord.js');
const { getCommandRole } = require('../utils/guildConfig');
const { readState, isCadetClosed } = require('../utils/cadetRecords');
const {
    setGuildDetectorConfig,
    buildMissingCadetPayload,
    runInitialLog,
    startGuildPoller,
    stopGuildPoller
} = require('../utils/detectorSys');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('detector')
        .setDescription('Manage the Cadet Auto-Uninvite Detector')
        .addSubcommand((sub) =>
            sub
                .setName('setup')
                .setDescription('Configure polling interval and log channel')
                .addIntegerOption((opt) =>
                    opt
                        .setName('poll_interval')
                        .setDescription('Poll interval in minutes (e.g. 5–15)')
                        .setMinValue(1)
                        .setMaxValue(120)
                        .setRequired(true)
                )
                .addChannelOption((opt) =>
                    opt
                        .setName('log_channel')
                        .setDescription('Channel to log Resigned/Fired actions')
                        .addChannelTypes(ChannelType.GuildText)
                        .setRequired(true)
                )
        )
        .addSubcommand((sub) =>
            sub
                .setName('toggle')
                .setDescription('Enable or pause live cadet monitoring')
                .addBooleanOption((opt) =>
                    opt
                        .setName('enabled')
                        .setDescription('True = live monitoring, False = pause')
                        .setRequired(true)
                )
        )
        .addSubcommand((sub) =>
            sub
                .setName('initiallog')
                .setDescription('Backfill Player IDs for existing open cadets and report missing ones')
        )
        .addSubcommand((sub) =>
            sub
                .setName('test')
                .setDescription('Simulate a missing cadet alert with test buttons')
                .addBooleanOption((opt) =>
                    opt
                        .setName('dry_run')
                        .setDescription('Send test embed without archiving or editing records (default: true)')
                        .setRequired(false)
                )
        ),

    async execute(interaction) {
        // Strictly require the configured "command" role only
        const roleId = getCommandRole(interaction.guildId, 'command');
        if (!roleId) {
            return interaction.reply({
                content: 'The `/detector` command role has not been configured for this server.',
                ephemeral: true
            });
        }

        if (!interaction.member.roles.cache.has(roleId)) {
            return interaction.reply({
                content: 'You do not have the required command role to use `/detector`.',
                ephemeral: true
            });
        }

        const sub = interaction.options.getSubcommand();

        if (sub === 'setup') {
            const pollIntervalMinutes = interaction.options.getInteger('poll_interval');
            const logChannel = interaction.options.getChannel('log_channel');

            const cfg = setGuildDetectorConfig(interaction.guildId, {
                pollIntervalMinutes,
                logChannelId: logChannel.id
            });

            if (cfg.enabled) startGuildPoller(interaction.client, interaction.guildId);

            return interaction.reply({
                content: `✅ Detector configured: polling every **${pollIntervalMinutes}m**, logging to <#${logChannel.id}>.`,
                ephemeral: true
            });
        }

        if (sub === 'toggle') {
            const enabled = interaction.options.getBoolean('enabled');
            const cfg = setGuildDetectorConfig(interaction.guildId, { enabled });

            if (enabled) {
                startGuildPoller(interaction.client, interaction.guildId);
            } else {
                stopGuildPoller(interaction.guildId);
            }

            return interaction.reply({
                content: enabled
                    ? `🟢 Auto-Uninvite Detector **enabled** (polling every **${cfg.pollIntervalMinutes}m**).`
                    : '⏸️ Auto-Uninvite Detector **paused**.',
                ephemeral: true
            });
        }

        if (sub === 'initiallog') {
            await interaction.deferReply({ ephemeral: true });

            try {
                const { total, matched, backfilled, missing, alerted } = await runInitialLog(interaction.client);

                const backfilledText = backfilled.length > 0
                    ? backfilled.map((b) => `• \`${b.name}\` → ID \`${b.playerId}\``).join('\n')
                    : '*None needed (all matched cadets already had a Player ID).*';

                const missingText = missing.length > 0
                    ? missing.map((m) => `• \`${m.name}\` (ID: \`${m.playerId || 'None'}\`)`).join('\n')
                    : '*None — all open cadets are currently in the faction.*';

                const summary = [
                    '### Initial Cadet Log Complete',
                    `**Open Cadets Scanned:** \`${total}\` • **Found in Faction:** \`${matched}\` • **Missing:** \`${missing.length}\` • **Alerts Sent:** \`${alerted}\``,
                    '',
                    `**Newly Backfilled Player IDs (${backfilled.length}):**`,
                    backfilledText.slice(0, 900),
                    '',
                    `**Not Found in Faction (${missing.length}):**`,
                    missingText.slice(0, 900)
                ].join('\n');

                return interaction.editReply({ content: summary });
            } catch (err) {
                console.error('detector initiallog error:', err);
                return interaction.editReply({ content: `❌ Failed to run initial log: ${err.message}` });
            }
        }

        if (sub === 'test') {
            const dryRun = interaction.options.getBoolean('dry_run') ?? true;
            const state = readState();
            const sampleCadet =
                Object.values(state.processed || {}).find((c) => !isCadetClosed(c)) || {
                    messageId: '0000000000000000000',
                    name: 'Test_Cadet',
                    playerId: null,
                    invitedBy: 'System',
                    date: '01.10.2026'
                };

            return interaction.reply({
                ...buildMissingCadetPayload(sampleCadet, { dryRun }),
                ephemeral: dryRun
            });
        }
    }
};
