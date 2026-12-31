const { SlashCommandBuilder } = require('discord.js');
const { getCommandRoles } = require('../utils/guildConfig');
const {
    buildInvitePost,
    ensureThreadActive,
    findCadetEntry,
    isCadetClosed,
    readState,
    resetTrainingProgress,
    writeState
} = require('../utils/cadetRecords');
const { cancelCtoCheck } = require('../utils/ctoMonitor');

function buildTrainingRemovalNotice(coName) {
    const now = new Date();
    const date = `${String(now.getUTCDate()).padStart(2, '0')}.${String(now.getUTCMonth() + 1).padStart(2, '0')}.${now.getUTCFullYear()}`;

    return [
        '```ansi',
        '\u001b[0;33mRecord Notice\u001b[0m',
        `\u001b[1mCO name:\u001b[0m ${coName}`,
        '\u001b[1mRank:\u001b[0m Training Officer',
        `\u001b[1mDate:\u001b[0m ${date}`,
        '',
        '\u001b[1mPERSONAL:\u001b[0m',
        'Training completion marked invalid. Training status reset to TBD and CTO monitoring disabled.',
        '```'
    ].join('\n');
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('training-remove')
        .setDescription('Undo a cadet training completion and stop CTO notifications')
        .addStringOption(option => option
            .setName('cadet_name')
            .setDescription('Exact name of the cadet')
            .setAutocomplete(true)
            .setRequired(true)),

    async execute(interaction) {
        const roleIds = getCommandRoles(interaction.guildId, 'training_officer');
        if (roleIds.length === 0) {
            return interaction.reply({
                content: 'The `/training-remove` command has not been configured for this server.',
                ephemeral: true
            });
        }

        if (!roleIds.some(roleId => interaction.member.roles.cache.has(roleId))) {
            return interaction.reply({
                content: 'You do not have the role required to use `/training-remove`.',
                ephemeral: true
            });
        }

        await interaction.deferReply({ ephemeral: true });
        const cadetName = interaction.options.getString('cadet_name').trim();
        const state = readState();
        const entry = findCadetEntry(state, cadetName);

        if (!entry || !entry.threadId || isCadetClosed(entry)) {
            return interaction.editReply(`Could not find a valid forum thread for cadet: **${cadetName}**.`);
        }

        resetTrainingProgress(entry);
        for (const field of ['ctoEligibleAt', 'ctoDueAt', 'lastCtoPingAt', 'nextCtoPingAt']) {
            delete entry[field];
        }
        writeState(state);
        cancelCtoCheck(entry);

        try {
            const thread = await interaction.client.channels.fetch(entry.threadId);
            await ensureThreadActive(thread);
            await thread.send({
                content: buildTrainingRemovalNotice(
                    interaction.member?.displayName || interaction.user.username
                ),
                allowedMentions: { parse: [] }
            });
            const starterMessage = await thread.fetchStarterMessage();
            await starterMessage.edit({ content: buildInvitePost(entry) });
            return interaction.editReply(
                `Training completion removed for **${entry.name}**. CTO monitoring and pending notifications have been disabled.`
            );
        } catch (error) {
            console.error(`Failed to update cadet thread after removing training for ${entry.name}:`, error);
            return interaction.editReply(
                `Training completion removed for **${entry.name}** and CTO monitoring disabled, but the Record Notice or thread status could not be updated: ${error.message}`
            );
        }
    },

    async autocomplete(interaction) {
        const roleIds = getCommandRoles(interaction.guildId, 'training_officer');
        if (!roleIds.some(roleId => interaction.member.roles.cache.has(roleId))) {
            return interaction.respond([]);
        }

        const focusedValue = interaction.options.getFocused().toLowerCase();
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
