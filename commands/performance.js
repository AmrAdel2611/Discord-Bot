const { EmbedBuilder, SlashCommandBuilder } = require('discord.js');
require('dotenv').config();

const { getCommandRoles } = require('../utils/guildConfig');
const { readState: readCadetState } = require('../utils/cadetRecords');
const {
    resolveInstructorName,
    syncInviteRecords
} = require('../utils/performanceLogs');

function getInstructorNames(value, legacyValue) {
    if (Array.isArray(value)) {
        return value.filter(name => typeof name === 'string' && name.trim());
    }
    if (typeof value === 'string' && value.trim()) {
        return [value];
    }
    return typeof legacyValue === 'string' && legacyValue.trim() ? [legacyValue] : [];
}

function buildPerformanceReport(state, cadetEntries) {
    const officers = new Map();
    const getOfficer = name => {
        const canonicalName = resolveInstructorName(name, state);
        if (!canonicalName) return null;
        const key = canonicalName.toLowerCase();
        if (!officers.has(key)) {
            officers.set(key, {
                name: canonicalName,
                invites: 0,
                fieldTrainings: 0,
                phaseCounts: [0, 0, 0, 0],
                ctoExams: 0,
                ctoPasses: 0,
                ctoFails: 0
            });
        }
        return officers.get(key);
    };

    for (const instructor of state.instructors) {
        getOfficer(instructor);
    }

    for (const event of state.events) {
        const officer = getOfficer(event.instructor);
        if (!officer) continue;

        if (event.type === 'invite') {
            officer.invites += 1;
        } else if (event.type === 'cto') {
            officer.ctoExams += 1;
            if (String(event.result).toLowerCase() === 'passed') {
                officer.ctoPasses += 1;
            } else if (String(event.result).toLowerCase() === 'failed') {
                officer.ctoFails += 1;
            }
        }
    }

    for (const entry of cadetEntries) {
        const phases = entry.trainingPhases && typeof entry.trainingPhases === 'object'
            ? entry.trainingPhases
            : {};

        for (let index = 0; index < 4; index += 1) {
            const phase = phases[String(index + 1)];
            if (phase && phase.completed !== true) continue;
            if (!phase && entry.trainingCompleted !== true) continue;

            const names = getInstructorNames(
                phase?.instructorNames,
                phase?.instructorName || phase?.instructorId
            );
            if (names.length === 0) {
                names.push(...getInstructorNames(
                    entry.instructorNames,
                    entry.instructorName || entry.instructorId || entry.instructor
                ));
            }

            for (const name of new Set(names)) {
                const officer = getOfficer(name);
                if (!officer) continue;
                officer.fieldTrainings += 1;
                officer.phaseCounts[index] += 1;
            }
        }

        const hasCtoResult = typeof entry.ctoResult === 'string'
            || typeof entry.ctoExam === 'string' && !/^tbd$/i.test(entry.ctoExam)
            || entry.ctoPassed === true
            || entry.ctoPassed === false;
        const hasRecordedCtoEvent = entry.messageId && state.events.some(event =>
            event.type === 'cto' && String(event.id).startsWith(`cto:${entry.messageId}:`)
        );
        if (hasCtoResult && !hasRecordedCtoEvent) {
            const names = getInstructorNames(
                entry.examinerNames,
                entry.examinerName || entry.examinerId || entry.ctoExaminer || entry.ctoOfficer
            );
            const result = String(entry.ctoResult || entry.ctoExam || '').toLowerCase();
            const passed = result.startsWith('passed') || entry.ctoPassed === true;
            for (const name of new Set(names)) {
                const officer = getOfficer(name);
                if (!officer) continue;
                officer.ctoExams += 1;
                if (passed) {
                    officer.ctoPasses += 1;
                } else {
                    officer.ctoFails += 1;
                }
            }
        }
    }

    return [...officers.values()]
        .sort((left, right) =>
            right.fieldTrainings + right.ctoExams - left.fieldTrainings - left.ctoExams
            || right.invites - left.invites
            || left.name.localeCompare(right.name));
}

module.exports = {
    buildPerformanceReport,
    data: new SlashCommandBuilder()
        .setName('performance')
        .setDescription('View performance information of all Training Officers.'),

    async execute(interaction) {
        const roleIds = getCommandRoles(interaction.guildId, 'training_officer');
        if (roleIds.length === 0) {
            return interaction.reply({
                content: 'The `/performance` command has not been configured for this server.',
                ephemeral: true
            });
        }

        if (!roleIds.some(roleId => interaction.member.roles.cache.has(roleId))) {
            return interaction.reply({
                content: 'You do not have the role required to use `/performance`.',
                ephemeral: true
            });
        }

        const cadetState = readCadetState();
        const entries = Object.values(cadetState.processed);
        const performanceState = syncInviteRecords(entries);
        const officers = buildPerformanceReport(performanceState, entries);

        if (officers.length === 0) {
            return interaction.reply({
                embeds: [new EmbedBuilder()
                    .setTitle('Training Officer Performance')
                    .setDescription('No Training Officer performance records found.')
                    .setColor(0x3498db)]
            });
        }

        const embeds = [];
        for (let index = 0; index < officers.length; index += 25) {
            const embed = new EmbedBuilder()
                .setTitle('Training Officer Performance')
                .setColor(0x3498db)
                .addFields(officers.slice(index, index + 25).map(officer => ({
                    name: officer.name,
                    value: [
                        `Field Trainings Conducted: **${officer.fieldTrainings} phases**`,
                        `Phase breakdown: P1 ${officer.phaseCounts[0]} • P2 ${officer.phaseCounts[1]} • P3 ${officer.phaseCounts[2]} • P4 ${officer.phaseCounts[3]}`,
                        `CTO Exams Conducted: **${officer.ctoExams}** (Pass: ${officer.ctoPasses} / Fail: ${officer.ctoFails})`,
                        `Total Combined Activity: **${officer.fieldTrainings + officer.ctoExams}**`,
                        `Invites: ${officer.invites}`
                    ].join('\n'),
                    inline: true
                })));

            embeds.push(embed);
        }

        await interaction.reply({ embeds: [embeds[0]] });
        for (const embed of embeds.slice(1)) {
            await interaction.followUp({ embeds: [embed] });
        }
    }
};
