const { SlashCommandBuilder } = require('discord.js');
const { hasCommandAccess } = require('../utils/commandPerms');
const {
    addInstructor,
    getInstructorChoices,
    removeInstructor,
    updateInstructor
} = require('../utils/performanceLogs');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('instructor')
        .setDescription('Manage the Training Officer roster')
        .addSubcommand(subcommand => subcommand
            .setName('add')
            .setDescription('Add an instructor to the roster')
            .addStringOption(option => option
                .setName('ig_name')
                .setDescription('In-game instructor name')
                .setRequired(true)))
        .addSubcommand(subcommand => subcommand
            .setName('remove')
            .setDescription('Remove an instructor from the roster')
            .addStringOption(option => option
                .setName('ig_name')
                .setDescription('In-game instructor name')
                .setAutocomplete(true)
                .setRequired(true)))
        .addSubcommand(subcommand => subcommand
            .setName('alias')
            .setDescription('Change an instructor\'s name in the roster')
            .addStringOption(option => option
                .setName('ig_name')
                .setDescription('In-game instructor name')
                .setAutocomplete(true)
                .setRequired(true))
            .addStringOption(option => option
                .setName('new_name')
                .setDescription('New in-game instructor name')
                .setRequired(true))),

    async execute(interaction) {
        const name = interaction.options.getString('ig_name').trim();
        const newName = interaction.options.getString('new_name')?.trim();
        const subcommand = interaction.options.getSubcommand();

        if (subcommand === 'add') {
            const result = addInstructor(name);
            return interaction.reply({
                content: result.added
                    ? `Added **${name}** to the instructor roster.`
                    : `**${name}** is already on the instructor roster.`,
                ephemeral: true
            });
        }

        if (subcommand === 'remove') {
            const result = removeInstructor(name);
            return interaction.reply({
                content: result.removed
                    ? `Removed **${name}** from the instructor roster.`
                    : `Could not find **${name}** on the instructor roster.`,
                ephemeral: true
            });
        }

        const result = updateInstructor(name, newName);
        return interaction.reply({
            content: result.updated
                ? `Updated [${name}] to [${newName}] in the instructor roster.`
                : result.duplicate
                    ? `**${newName}** is already on the instructor roster.`
                : `Could not find **${name}** on the instructor roster.`,
            ephemeral: true
        });
    },

    async autocomplete(interaction) {
        if (!hasCommandAccess(interaction, interaction.commandName).allowed) {
            return interaction.respond([]);
        }

        await interaction.respond(
            getInstructorChoices(interaction.options.getFocused())
        );
    }
};
