const { SlashCommandBuilder } = require('discord.js');
require('dotenv').config();

const { getCommandRole } = require('../utils/guildConfig');
const { refreshInviteLogs } = require('../utils/cadetRecords');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('refreshlogs')
        .setDescription('Import old invite logs into the cadet forum.'),

    async execute(interaction) {

        try {
            return await refreshInviteLogs(interaction);
        } catch (error) {
            console.error('Failed to refresh invite logs:', error);
            if (interaction.deferred || interaction.replied) {
                return interaction.editReply(`Failed to refresh invite logs: ${error.message}`);
            }

            return interaction.reply({
                content: `Failed to refresh invite logs: ${error.message}`,
                ephemeral: true
            });
        }
    }
};