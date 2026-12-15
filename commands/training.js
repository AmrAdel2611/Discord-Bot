const { SlashCommandBuilder } = require('discord.js');
const { getCommandRoles } = require('../utils/guildConfig');
const {
    buildInvitePost,
    completeTrainingPhase,
    ensureThreadActive,
    findCadetEntry,
    getCompletedTrainingPhaseCount,
    getNextTrainingPhase,
    isCadetClosed,
    readState,
    writeState
} = require('../utils/cadetRecords');
const {
    getInstructor,
    getInstructorChoices
} = require('../utils/performanceLogs');
const { scheduleCtoCheck } = require('../utils/ctoMonitor');

const ESC = '\u001b';

const PHASE_META = {
    1: {
        code: '2.1.1',
        title: 'Phase 1: Garage Setup & Radio Discipline',
        covered: 'Cruiser setup, /clothes 71 uniform, Radio & 10-Codes',
        duration: '10 min',
        next: '2.1.2 - Phase 2: Routine Traffic Stop (10-55) & Friction',
    },
    2: {
        code: '2.1.2',
        title: 'Phase 2: Routine Traffic Stop (10-55) & Friction',
        covered: 'Positioning, callouts, driver interaction & friction handling',
        duration: '15 min',
        next: '2.1.3 - Phase 3: Use of Force Continuum Drill',
    },
    3: {
        code: '2.1.3',
        title: 'Phase 3: Use of Force Continuum Drill',
        covered: 'Escalation stages, non-lethal/lethal transition & CPL+ rules',
        duration: '15 min',
        next: '2.1.4 - Phase 4: Felony Arrest, Gunfight & Garage Processing',
    },
    4: {
        code: '2.1.4',
        title: 'Phase 4: Felony Arrest, Gunfight & Garage Processing',
        covered: 'High-risk stops, tactical engagement, /getnear, /do, /lic & booking',
        duration: '20 min',
        next: null,
    },
};

function buildTrainingPhaseAnsi({
    phase,
    cadetName,
    instructorTag,
    completedAtStr,
    ctoDueStr,
    notes
}) {
    const status = completed => completed
        ? `${ESC}[1;32mPASS${ESC}[0m`
        : `${ESC}[1;31mTO BE DONE${ESC}[0m`;
    const lines = [
        `${ESC}[1;34mCadet Name:${ESC}[0m ${cadetName}`,
        `${ESC}[1;34mEvaluating Instructor(s):${ESC}[0m Training Officer - ${instructorTag}`,
        `${ESC}[1;34mDate:${ESC}[0m ${completedAtStr}`,
        '',
        `${ESC}[1;34mPractical Assessment Checklist:${ESC}[0m`,
    ];

    for (let currentPhase = 1; currentPhase <= 4; currentPhase += 1) {
        const info = PHASE_META[currentPhase];
        lines.push(
            `-> ${info.code} - ${info.title} (${info.duration}): ${status(currentPhase <= phase)}`,
            `   ${info.covered}`
        );
    }

    lines.push(
        `-> 2.1.5 - Instructor Evaluation Scorecard: ${status(phase === 4)}`,
        '',
        `${ESC}[1;34mInstructor Notes:${ESC}[0m ${notes || 'None'}`,
        `${ESC}[1;34mFinal Result:${ESC}[0m ${status(phase === 4)}`
    );

    if (phase === 4) {
        lines.push(
            `${ESC}[1;34mCTO Exam Window:${ESC}[0m ${ESC}[1;32mACTIVATED - Within 12 Hours${ESC}[0m`,
            `${ESC}[1;34mAction Required:${ESC}[0m Contact an available SAPA Instructor / CTO Proctor.`
        );
    } else {
        lines.push(
            `${ESC}[1;34mCTO Exam Window:${ESC}[0m ${ESC}[1;31mLOCKED - Complete all 4 phases to unlock${ESC}[0m`
        );
    }

    const ansiNotice = `\`\`\`ansi\n${lines.join('\n')}\n\`\`\``;
    return phase === 4 && ctoDueStr
        ? `${ansiNotice}\nExam Deadline: ${ctoDueStr}`
        : ansiNotice;
}

function formatCompletionDate(date) {
    return `${String(date.getUTCDate()).padStart(2, '0')}/${String(date.getUTCMonth() + 1).padStart(2, '0')}/${date.getUTCFullYear()}`;
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('training')
        .setDescription('Log one or more sequential field training phases in the cadet thread')
        .addStringOption(opt => opt
            .setName('cadet_name')
            .setDescription('Exact name of the cadet')
            .setMaxLength(100)
            .setAutocomplete(true)
            .setRequired(true))
        .addStringOption(opt => opt
            .setName('to_name')
            .setDescription('Training Officer name')
            .setMaxLength(100)
            .setAutocomplete(true)
            .setRequired(true))
        .addStringOption(opt => opt
            .setName('phase')
            .setDescription('First incomplete phase: P1 10m, P2 15m, P3 15m, P4 20m')
            .setRequired(true)
            .addChoices(
                { name: 'Phase 1 - Garage Setup & Radio Discipline (10 min)', value: '1' },
                { name: 'Phase 2 - Routine Traffic Stop (10-55) & Friction (15 min)', value: '2' },
                { name: 'Phase 3 - Use of Force Continuum Drill (15 min)', value: '3' },
                { name: 'Phase 4 - Felony Arrest, Gunfight & Garage Processing (20 min)', value: '4' }
            ))
        .addStringOption(opt => opt
            .setName('through_phase')
            .setDescription('Optional final phase; completes the range and posts one scorecard notice')
            .setRequired(false)
            .addChoices(
                { name: 'Phase 1', value: '1' },
                { name: 'Phase 2', value: '2' },
                { name: 'Phase 3', value: '3' },
                { name: 'Phase 4', value: '4' }
            ))
        .addStringOption(opt => opt
            .setName('notes')
            .setDescription('Optional instructor notes for each phase logged')
            .setMaxLength(250)
            .setRequired(false))
        .addStringOption(opt => opt
            .setName('custom_trainings')
            .setDescription('Optional additional covered items separated by commas')
            .setMaxLength(250)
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
        const phase = Number(interaction.options.getString('phase'));
        const throughPhase = Number(interaction.options.getString('through_phase') || phase);
        const notes = [
            interaction.options.getString('notes')?.trim(),
            interaction.options.getString('custom_trainings')?.trim()
        ].filter(Boolean).join('\n');
        if (!getInstructor(toName)) {
            return interaction.editReply(`**${toName}** is not on the instructor roster. Use \`/instructor add\` first.`);
        }

        const state = readState();
        const entry = findCadetEntry(state, cadetName);

        if (!entry || !entry.threadId || isCadetClosed(entry)) {
            return interaction.editReply(`Could not find a valid forum thread for cadet: **${cadetName}**.`);
        }

        if (throughPhase < phase) {
            return interaction.editReply('The final phase must be the same as or later than the first phase.');
        }

        const nextPhase = getNextTrainingPhase(entry);
        if (nextPhase === null) {
            return interaction.editReply(`All four field training phases are already complete for **${entry.name}**.`);
        }
        if (phase !== nextPhase) {
            return interaction.editReply(
                phase < nextPhase
                    ? `Phase ${phase} is already complete. The next phase to log is Phase ${nextPhase}.`
                    : `Phase ${nextPhase} must be completed before Phase ${phase}.`
            );
        }

        try {
            const thread = await interaction.client.channels.fetch(entry.threadId);
            await ensureThreadActive(thread);
            entry.guildId = interaction.guildId;
            let completedAt;
            for (let currentPhase = phase; currentPhase <= throughPhase; currentPhase += 1) {
                completedAt = new Date();
                completeTrainingPhase(entry, currentPhase, {
                    completedAt,
                    instructorId: interaction.user.id,
                    notes
                });
            }

            const notice = buildTrainingPhaseAnsi({
                phase: throughPhase,
                cadetName: entry.name,
                instructorTag: toName,
                completedAtStr: formatCompletionDate(completedAt),
                ctoDueStr: throughPhase === 4
                    ? `<t:${Math.floor(new Date(entry.ctoDueAt).getTime() / 1000)}:F>`
                    : '',
                notes
            });
            await thread.send({ content: notice });
            writeState(state);
            const starterMessage = await thread.fetchStarterMessage();
            await starterMessage.edit({ content: buildInvitePost(entry) });

            const completedPhases = getCompletedTrainingPhaseCount(entry);
            if (completedPhases === 4) {
                scheduleCtoCheck(interaction.client, entry);
                const dueUnix = Math.floor(new Date(entry.ctoDueAt).getTime() / 1000);
                return interaction.editReply(
                    `Successfully logged Phases ${phase}-${throughPhase} for **${entry.name}**. Training: 4/4 Phases Complete (CTO Eligible). CTO is due <t:${dueUnix}:F>.`
                );
            }
            return interaction.editReply(
                `Successfully logged Phase${phase === throughPhase ? '' : 's'} ${phase}${phase === throughPhase ? '' : `-${throughPhase}`} for **${entry.name}**. Training: ${completedPhases}/4 Phases Complete.`
            );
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
    },

    buildTrainingPhaseAnsi
};
