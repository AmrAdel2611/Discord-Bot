const { SlashCommandBuilder } = require('discord.js');
const {
    getCtoTrainingRequired,
    setCtoTrainingRequired
} = require('../utils/guildConfig');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('cto-config')
        .setDescription('Configure whether CTO exams require completed field training')
        .addBooleanOption(option => option
            .setName('require_training')
            .setDescription('Require all four training phases and the 12-hour cooldown before a CTO exam')
            .setRequired(false)),

    async execute(interaction) {
        const required = interaction.options.getBoolean('require_training');
        if (required === null) {
            return interaction.reply({
                content: `CTO strict requirements are currently **${getCtoTrainingRequired(interaction.guildId) ? 'ON' : 'OFF'}**. Use \`/cto-config require_training:true\` to require all four phases and the cooldown, or \`false\` to allow CTO exams at any time.`,
                ephemeral: true
            });
        }

        setCtoTrainingRequired(interaction.guildId, required);
        return interaction.reply({
            content: required === false
                ? 'CTO strict requirements are now **OFF**. Cadets can attempt a CTO exam at any time.'
                : 'CTO strict requirements are now **ON**. Cadets must complete all four field training phases and wait 12 hours before attempting a CTO exam.',
            ephemeral: true
        });
    }
};
