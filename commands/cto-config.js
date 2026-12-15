const { SlashCommandBuilder } = require('discord.js');
const {
    getCommandRole,
    getCtoTrainingRequired,
    setCtoTrainingRequired
} = require('../utils/guildConfig');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('cto-config')
        .setDescription('Configure whether CTO exams require completed field training')
        .addBooleanOption(option => option
            .setName('require_training')
            .setDescription('Require all four field training phases before a CTO exam')
            .setRequired(false)),

    async execute(interaction) {
        const roleId = getCommandRole(interaction.guildId, 'command');
        if (!roleId) {
            return interaction.reply({
                content: 'The Command role has not been configured for this server.',
                ephemeral: true
            });
        }

        if (!interaction.member.roles.cache.has(roleId)) {
            return interaction.reply({
                content: 'You need the Command role to change CTO training requirements.',
                ephemeral: true
            });
        }

        const required = interaction.options.getBoolean('require_training');
        if (required === null) {
            return interaction.reply({
                content: `CTO training requirement is currently **${getCtoTrainingRequired(interaction.guildId) ? 'ON' : 'OFF'}**. Use \`/cto-config require_training:true\` to require all four phases or \`false\` to allow CTO exams at any time.`,
                ephemeral: true
            });
        }

        setCtoTrainingRequired(interaction.guildId, required);
        return interaction.reply({
            content: required
                ? 'CTO training requirement is now **ON**. Cadets must complete all four field training phases before starting a CTO exam.'
                : 'CTO training requirement is now **OFF**. Cadets can take a CTO exam at any time.',
            ephemeral: true
        });
    }
};
