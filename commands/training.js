const { SlashCommandBuilder } = require('discord.js');
const { getCommandRoles } = require('../utils/guildConfig');
const {
    buildInvitePost,
    ensureThreadActive,
    findCadetEntry,
    isCadetClosed,
    isPassedAndClosed,
    readState,
    writeState
} = require('../utils/cadetRecords');
const {
    getInstructor,
    getInstructorChoices
} = require('../utils/performanceLogs');
const { scheduleCtoCheck } = require('../utils/ctoMonitor');

function buildTrainingNotice(toName, customTrainings = '') {
    const now = new Date();
    const day = String(now.getUTCDate()).padStart(2, '0');
    const month = String(now.getUTCMonth() + 1).padStart(2, '0');
    const year = now.getUTCFullYear();
    const hours = String(now.getUTCHours()).padStart(2, '0');
    const minutes = String(now.getUTCMinutes()).padStart(2, '0');
    const dateFormatted = `${day}.${month}.${year} ${hours}:${minutes}`;
    const customTrainingLines = customTrainings
        .split(',')
        .map(training => training.trim())
        .filter(Boolean)
        .map(training => `- ${training}`);
    const trainingLines = customTrainingLines.length > 0
        ? customTrainingLines
        : [
            '- Radio Procedure & Communication',
            '- Basic Law Enforcement Theory',
            '- Levels of Force',
            '- Traffic Stops',
            '- Arrest',
            '- OOC Rules and Information'
        ];

    return [
        '```ansi',
        '\u001b[2;32mPerformance review\u001b[0m',
        `\u001b[1;2mCO name: ${toName}`,
        'Rank: Training Officer',
        `Date: ${dateFormatted}\u001b[0m`,
        '',
        'The results of the performance review:',
        'AUTOMATED: This employee has completed mandatory introductory training and demonstrated satisfactory comprehension of standard operating guidelines.',
        '',
        'PERSONAL:',
        'Training Conducted:',
        ...trainingLines,
        '```'
    ].join('\n');
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('training')
        .setDescription('Post a training completion review into the cadet thread')
        .addStringOption(opt => opt
            .setName('cadet_name')
            .setDescription('Exact name of the cadet')
            .setAutocomplete(true)
            .setRequired(true))
        .addStringOption(opt => opt
            .setName('to_name')
            .setDescription('Training Officer name')
            .setAutocomplete(true)
            .setRequired(true))
        .addStringOption(opt => opt
            .setName('custom_trainings')
            .setDescription('Optional custom trainings separated by commas (e.g., X, Y)')
            .setRequired(false)),

    async execute(interaction) {
        const roleIds = getCommandRoles(interaction.guildId, 'training_officer');
        if (roleIds.length === 0) {
            return interaction.reply({
                content: 'The `/training` command has not been configured for this server.',
                ephemeral: true
            });
        }

        if (!roleIds.some(roleId => interaction.member.roles.cache.has(roleId))) {
            return interaction.reply({
                content: 'You do not have the role required to use `/training`.',
                ephemeral: true
            });
        }

        await interaction.deferReply({ ephemeral: true });
        const cadetName = interaction.options.getString('cadet_name').trim().toLowerCase();
        const toName = interaction.options.getString('to_name').trim();
        const customTrainings = interaction.options.getString('custom_trainings') || '';
        if (!getInstructor(toName)) {
            return interaction.editReply(`**${toName}** is not on the instructor roster. Use \`/instructor add\` first.`);
        }

        const state = readState();
        const entry = findCadetEntry(state, cadetName);

        if (!entry || !entry.threadId || isCadetClosed(entry)) {
            return interaction.editReply(`Could not find a valid forum thread for cadet: **${cadetName}**.`);
        }

        try {
            const thread = await interaction.client.channels.fetch(entry.threadId);
            await ensureThreadActive(thread);
            const notice = buildTrainingNotice(toName, customTrainings);
            await thread.send({ content: notice });
            entry.trainings = 'Done';
            entry.guildId = interaction.guildId;
            entry.ctoDueAt = new Date(Date.now() + (2 * 60 * 1000)).toISOString();
            const starterMessage = await thread.fetchStarterMessage();
            await starterMessage.edit({ content: buildInvitePost(entry) });
            writeState(state);
            scheduleCtoCheck(interaction.client, entry);
            return interaction.editReply(`Successfully posted training log for **${entry.name}**. CTO is due <t:${Math.floor(new Date(entry.ctoDueAt).getTime() / 1000)}:F>.`);
        } catch (err) {
            console.error(err);
            return interaction.editReply(`Failed to post training notice: ${err.message}`);
        }
    },

    async autocomplete(interaction) {
        const roleIds = getCommandRoles(interaction.guildId, 'training_officer');
        if (!roleIds.some(roleId => interaction.member.roles.cache.has(roleId))) {
            return interaction.respond([]);
        }

        const focusedOption = interaction.options.getFocused(true);
        if (focusedOption.name === 'to_name') {
            return interaction.respond(getInstructorChoices(focusedOption.value));
        }

        const focusedValue = focusedOption.value.toLowerCase();
        const seenNames = new Set();
        const choices = Object.values(readState().processed)
            .filter(entry => entry.threadId && entry.name)
            .filter(entry => !isCadetClosed(entry))
            .filter(entry => entry.name.toLowerCase().includes(focusedValue))
            .filter(entry => {
                const normalizedName = entry.name.toLowerCase();
                if (seenNames.has(normalizedName)) {
                    return false;
                }
                seenNames.add(normalizedName);
                return true;
            })
            .slice(0, 25)
            .map(entry => ({ name: entry.name, value: entry.name }));

        await interaction.respond(choices);
    }
};
