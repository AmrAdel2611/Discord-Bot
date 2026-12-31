const { SlashCommandBuilder } = require('discord.js');
const { getCommandRoles } = require('../utils/guildConfig');
const {
    buildInvitePost,
    completeTrainingPhase,
    ensureThreadActive,
    findCadetEntry,
    getCompletedTrainingPhaseCount,
    getRemainingTrainingPhases,
    getTrainingPhases,
    isAllPhasesCompleted,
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
    phasesLogged,
    cadetName,
    instructorNames,
    completedAtStr,
    ctoEligibleAtStr,
    notes,
    trainingPhases,
    completedCount,
    remainingPhases,
    allPhasesCompleted
}) {
    const status = completed => completed
        ? `${ESC}[1;32mPASS${ESC}[0m`
        : `${ESC}[1;31mTO BE DONE${ESC}[0m`;
    const lines = [
        `${ESC}[1;34mCadet Name:${ESC}[0m ${cadetName}`,
        `${ESC}[1;34mEvaluating Instructor(s):${ESC}[0m Training Officer - ${instructorNames.join(', ')}`,
        `${ESC}[1;34mDate:${ESC}[0m ${completedAtStr}`,
        '',
        `${ESC}[1;34mPractical Assessment Checklist:${ESC}[0m`,
    ];

    for (let currentPhase = 1; currentPhase <= 4; currentPhase += 1) {
        const info = PHASE_META[currentPhase];
        lines.push(
            `-> ${info.code} - ${info.title} (${info.duration}): ${status(trainingPhases[String(currentPhase)]?.completed === true)}`,
            `   ${info.covered}`
        );
    }

    const scorecardStatus = allPhasesCompleted
        ? `${ESC}[1;32mPASSED${ESC}[0m`
        : status(false);
    lines.push(
        `-> 2.1.5 - Instructor Evaluation Scorecard: ${scorecardStatus}`,
        '',
        `${ESC}[1;34mInstructor Notes:${ESC}[0m ${notes || 'None'}`,
        `${ESC}[1;34mFinal Result:${ESC}[0m ${status(allPhasesCompleted)}`
    );

    if (allPhasesCompleted) {
        lines.push(
            `${ESC}[1;34mTraining Progress:${ESC}[0m ${phasesLogged.map(phase => `Phase ${phase}`).join(', ')} completed - 4 / 4 Phases Complete`,
            `${ESC}[1;34mField Training Status:${ESC}[0m ${ESC}[1;32mField Training Cleared${ESC}[0m`,
            `${ESC}[1;34mCTO Cooldown:${ESC}[0m ${ESC}[1;33m12-hour post-training cooldown is now active${ESC}[0m`,
            `${ESC}[1;34mEligible at:${ESC}[0m ${ctoEligibleAtStr}`
        );
    } else {
        lines.push(
            `${ESC}[1;34mTraining Progress:${ESC}[0m ${phasesLogged.map(phase => `Phase ${phase}`).join(', ')} completed - ${completedCount} / 4 Phases Complete`,
            `${ESC}[1;34mRemaining Phases:${ESC}[0m ${remainingPhases.map(remaining => `Phase ${remaining}`).join(', ')}`,
            `${ESC}[1;34mCTO Exam Window:${ESC}[0m ${ESC}[1;31mLOCKED - Complete all 4 phases and the cooldown${ESC}[0m`
        );
    }

    return `\`\`\`ansi\n${lines.join('\n')}\n\`\`\``;
}

function formatCompletionDate(date) {
    return `${String(date.getUTCDate()).padStart(2, '0')}.${String(date.getUTCMonth() + 1).padStart(2, '0')}.${date.getUTCFullYear()} ${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')} UTC`;
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('training')
        .setDescription('Log one or more field training phases in any order in the cadet thread')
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
            .setDescription('Phase to log; phases can be completed in any order')
            .setRequired(true)
            .addChoices(
                { name: 'Phase 1 - Garage Setup & Radio Discipline (10 min)', value: '1' },
                { name: 'Phase 2 - Routine Traffic Stop (10-55) & Friction (15 min)', value: '2' },
                { name: 'Phase 3 - Use of Force Continuum Drill (15 min)', value: '3' },
                { name: 'Phase 4 - Felony Arrest, Gunfight & Garage Processing (20 min)', value: '4' }
            ))
        .addStringOption(opt => opt
            .setName('through_phase')
            .setDescription('Optional last phase in the numeric range to log')
            .setRequired(false)
            .addChoices(
                { name: 'Phase 1', value: '1' },
                { name: 'Phase 2', value: '2' },
                { name: 'Phase 3', value: '3' },
                { name: 'Phase 4', value: '4' }
            ))
        .addStringOption(opt => opt
            .setName('co_instructor')
            .setDescription('Optional second instructor')
            .setAutocomplete(true)
            .setRequired(false))
        .addStringOption(opt => opt
            .setName('co_instructor2')
            .setDescription('Optional third instructor')
            .setAutocomplete(true)
            .setRequired(false))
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
        const coInstructorName = interaction.options.getString('co_instructor')?.trim();
        const coInstructor2Name = interaction.options.getString('co_instructor2')?.trim();
        const primaryInstructor = getInstructor(toName);
        const coInstructor = coInstructorName ? getInstructor(coInstructorName) : null;
        const coInstructor2 = coInstructor2Name ? getInstructor(coInstructor2Name) : null;
        const instructorNames = [...new Set([primaryInstructor, coInstructor, coInstructor2].filter(Boolean))];
        const notes = [
            interaction.options.getString('notes')?.trim(),
            interaction.options.getString('custom_trainings')?.trim()
        ].filter(Boolean).join('\n');
        if (!primaryInstructor) {
            return interaction.editReply(`**${toName}** is not on the instructor roster. Use \`/instructor add\` first.`);
        }
        if (coInstructorName && !coInstructor) {
            return interaction.editReply(`**${coInstructorName}** is not on the instructor roster. Use \`/instructor add\` first.`);
        }
        if (coInstructor2Name && !coInstructor2) {
            return interaction.editReply(`**${coInstructor2Name}** is not on the instructor roster. Use \`/instructor add\` first.`);
        }

        const state = readState();
        const entry = findCadetEntry(state, cadetName);

        if (!entry || !entry.threadId || isCadetClosed(entry)) {
            return interaction.editReply(`Could not find a valid forum thread for cadet: **${cadetName}**.`);
        }

        if (throughPhase < phase) {
            return interaction.editReply('The final phase must be the same as or later than the first phase.');
        }

        try {
            const thread = await interaction.client.channels.fetch(entry.threadId);
            await ensureThreadActive(thread);
            entry.guildId = interaction.guildId;
            const loggedPhases = [];
            let completedAt;
            for (let currentPhase = phase; currentPhase <= throughPhase; currentPhase += 1) {
                if (getTrainingPhases(entry)[String(currentPhase)].completed) {
                    continue;
                }

                completedAt = new Date();
                completeTrainingPhase(entry, currentPhase, {
                    completedAt,
                    instructorNames,
                    notes
                });
                loggedPhases.push(currentPhase);
            }

            if (loggedPhases.length === 0) {
                return interaction.editReply(`All selected training phases are already complete for **${entry.name}**.`);
            }

            const allPhasesCompleted = isAllPhasesCompleted(entry);
            const eligibleAt = allPhasesCompleted ? new Date(entry.ctoEligibleAt) : null;
            await thread.send({
                content: buildTrainingPhaseAnsi({
                    phasesLogged: loggedPhases,
                    cadetName: entry.name,
                    instructorNames,
                    completedAtStr: formatCompletionDate(completedAt),
                    ctoEligibleAtStr: eligibleAt ? formatCompletionDate(eligibleAt) : '',
                    notes,
                    trainingPhases: getTrainingPhases(entry),
                    completedCount: getCompletedTrainingPhaseCount(entry),
                    remainingPhases: getRemainingTrainingPhases(entry),
                    allPhasesCompleted
                })
            });

            writeState(state);
            const starterMessage = await thread.fetchStarterMessage();
            await starterMessage.edit({ content: buildInvitePost(entry) });

            const completedPhases = getCompletedTrainingPhaseCount(entry);
            if (isAllPhasesCompleted(entry)) {
                scheduleCtoCheck(interaction.client, entry);
                const eligibleUnix = Math.floor(new Date(entry.ctoEligibleAt).getTime() / 1000);
                return interaction.editReply(
                    `Successfully logged Phase${loggedPhases.length === 1 ? '' : 's'} ${loggedPhases.join(', ')} for **${entry.name}**. Training: 4/4 Phases Complete. The 12-hour CTO cooldown is active; eligible <t:${eligibleUnix}:F> (<t:${eligibleUnix}:R>).`
                );
            }
            return interaction.editReply(
                `Successfully logged Phase${loggedPhases.length === 1 ? '' : 's'} ${loggedPhases.join(', ')} for **${entry.name}**. Training: ${completedPhases}/4 Phases Complete.`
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
        if (focusedOption.name === 'to_name' || focusedOption.name === 'co_instructor' || focusedOption.name === 'co_instructor2') {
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
