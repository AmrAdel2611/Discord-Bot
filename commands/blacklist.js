const { SlashCommandBuilder } = require('discord.js');
const {
    syncBlacklist,
    handleBlacklistButton
} = require('../utils/blacklistApi');
const {
    setBlacklistSyncEnabled,
    setBlacklistStartupEnabled
} = require('../utils/commandPerms');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('blacklist')
        .setDescription('Manage and refresh the automated faction blacklist')
        .addSubcommand(sub => sub
            .setName('refresh')
            .setDescription('Manually refresh the automated faction blacklist'))
        .addSubcommand(sub => sub
            .setName('toggle')
            .setDescription('Enable or disable daily automated blacklist syncing')
            .addBooleanOption(opt => opt
                .setName('enabled')
                .setDescription('True = daily auto-sync enabled, False = paused')
                .setRequired(true)))
        .addSubcommand(sub => sub
            .setName('startup')
            .setDescription('Enable or disable blacklist syncing on bot restart')
            .addBooleanOption(opt => opt
                .setName('enabled')
                .setDescription('True = sync every restart, False = skip on restart')
                .setRequired(true))),

    async execute(interaction) {
        const sub = interaction.options.getSubcommand();

        if (sub === 'toggle') {
            const enabled = interaction.options.getBoolean('enabled');
            setBlacklistSyncEnabled(interaction.guildId, enabled);

            return interaction.reply({
                content: enabled
                    ? '🟢 Daily automated blacklist sync is now **ENABLED**.'
                    : '🔴 Daily automated blacklist sync is now **DISABLED**.',
                ephemeral: true
            });
        }

        if (sub === 'startup') {
            const enabled = interaction.options.getBoolean('enabled');
            setBlacklistStartupEnabled(interaction.guildId, enabled);

            return interaction.reply({
                content: enabled
                    ? '🟢 Blacklist **startup sync** (on every restart) is now **ENABLED**.'
                    : '🔴 Blacklist **startup sync** is now **DISABLED** (will only run on scheduled daily checks if enabled).',
                ephemeral: true
            });
        }

        // sub === 'refresh'
        await interaction.deferReply({ ephemeral: true });
        try {
            const result = await syncBlacklist(interaction.client, interaction.guildId);
            return interaction.editReply(
                `Blacklist refreshed: **${result.blacklistEventsProcessed}** blacklist events processed; ` +
                `**${result.blacklistEventsPending}** pending; **${result.auditEventsSent}** audit posts sent; ` +
                `**${result.activeEntries}** active entries.`
            );
        } catch (error) {
            console.error('[Blacklist] Manual refresh failed:', error);
            return interaction.editReply(`Could not refresh the blacklist: ${error.message}`);
        }
    },

    async handleButton(interaction) {
        return handleBlacklistButton(interaction);
    }
};
