const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ComponentType,
    ContainerBuilder,
    MessageFlags,
    SeparatorBuilder,
    SlashCommandBuilder,
    TextDisplayBuilder
} = require('discord.js');
require('dotenv').config();

const { hasCommandAccess } = require('../utils/commandPerms');
const { readState: readCadetState } = require('../utils/cadetRecords');
const {
    resolveInstructorName,
    syncInviteRecords
} = require('../utils/performanceLogs');

const PAGE_SIZE = 10;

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
        .map(officer => ({
            ...officer,
            totalPoints: officer.fieldTrainings + officer.ctoExams
        }))
        .sort((left, right) =>
            right.totalPoints - left.totalPoints
            || right.invites - left.invites
            || left.name.localeCompare(right.name));
}

function buildRosterContainer(officers, requestedPage = 0, { disabled = false } = {}) {
    const pageCount = Math.max(1, Math.ceil(officers.length / PAGE_SIZE));
    const page = Math.max(0, Math.min(requestedPage, pageCount - 1));
    const start = page * PAGE_SIZE;
    const pageOfficers = officers.slice(start, start + PAGE_SIZE);

    const container = new ContainerBuilder()
        .setAccentColor(0x3498db)
        .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
                `## Training Officer Roster\n` +
                `Officers: **${officers.length}**` +
                (pageCount > 1 ? ` • Page **${page + 1}/${pageCount}**` : '') +
                `\n-# Click an officer to view their full performance breakdown.`
            )
        )
        .addSeparatorComponents(new SeparatorBuilder().setDivider(true));

    if (pageOfficers.length === 0) {
        container.addTextDisplayComponents(
            new TextDisplayBuilder().setContent('No Training Officer performance records found.')
        );
        return { container, page };
    }

    for (let i = 0; i < pageOfficers.length; i += 5) {
        const row = new ActionRowBuilder();
        for (const [offset, officer] of pageOfficers.slice(i, i + 5).entries()) {
            const globalIndex = start + i + offset;
            row.addComponents(
                new ButtonBuilder()
                    .setCustomId(`roster:view:${globalIndex}`)
                    .setLabel(`${officer.name} — ${officer.totalPoints} pts`.slice(0, 80))
                    .setStyle(ButtonStyle.Secondary)
                    .setDisabled(disabled)
            );
        }
        container.addActionRowComponents(row);
    }

    if (pageCount > 1) {
        container.addSeparatorComponents(new SeparatorBuilder().setDivider(true));
        container.addActionRowComponents(
            new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId(`roster:page:${page - 1}`)
                    .setLabel('Previous')
                    .setStyle(ButtonStyle.Primary)
                    .setDisabled(disabled || page === 0),
                new ButtonBuilder()
                    .setCustomId(`roster:page:${page + 1}`)
                    .setLabel('Next')
                    .setStyle(ButtonStyle.Primary)
                    .setDisabled(disabled || page === pageCount - 1)
            )
        );
    }

    return { container, page };
}

function buildOfficerDetailContainer(officer) {
    return new ContainerBuilder()
        .setAccentColor(0x3498db)
        .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(`## ${officer.name}\n**Total Points:** ${officer.totalPoints}`)
        )
        .addSeparatorComponents(new SeparatorBuilder().setDivider(true))
        .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
                [
                    `Field Trainings Conducted: **${officer.fieldTrainings} phases**`,
                    `Phase Breakdown: P1 **${officer.phaseCounts[0]}** • P2 **${officer.phaseCounts[1]}** • P3 **${officer.phaseCounts[2]}** • P4 **${officer.phaseCounts[3]}**`,
                    `CTO Exams Conducted: **${officer.ctoExams}** (Pass: **${officer.ctoPasses}** / Fail: **${officer.ctoFails}**)`,
                    `Invites: **${officer.invites}**`
                ].join('\n')
            )
        );
}

module.exports = {
    buildPerformanceReport,
    data: new SlashCommandBuilder()
        .setName('roster')
        .setDescription('View the Training Officer roster and total points.'),

    async execute(interaction) {
        const access = hasCommandAccess(interaction, 'roster');
        if (!access.allowed) {
            return interaction.reply({
                content: `❌ ${access.reason || 'You do not have permission to use `/roster`.'}`,
                ephemeral: true
            });
        }

        const cadetState = readCadetState();
        const entries = Object.values(cadetState.processed);
        const performanceState = syncInviteRecords(entries);
        const officers = buildPerformanceReport(performanceState, entries);

        let currentPage = 0;
        const { container } = buildRosterContainer(officers, currentPage);

        await interaction.reply({
            components: [container],
            flags: MessageFlags.IsComponentsV2
        });

        if (officers.length === 0) return;

        const message = await interaction.fetchReply();
        const collector = message.createMessageComponentCollector({
            componentType: ComponentType.Button,
            time: 5 * 60 * 1000
        });

        collector.on('collect', async (btn) => {
            if (!hasCommandAccess(btn, 'roster').allowed) {
                return btn.reply({
                    content: '❌ You do not have permission to view this roster.',
                    ephemeral: true
                });
            }

            if (btn.customId.startsWith('roster:page:')) {
                currentPage = Number(btn.customId.split(':')[2]) || 0;
                const updated = buildRosterContainer(officers, currentPage);
                return btn.update({
                    components: [updated.container],
                    flags: MessageFlags.IsComponentsV2
                });
            }

            if (btn.customId.startsWith('roster:view:')) {
                const index = Number(btn.customId.split(':')[2]);
                const officer = officers[index];
                if (!officer) {
                    return btn.reply({
                        content: 'Could not find details for that Training Officer.',
                        ephemeral: true
                    });
                }

                return btn.reply({
                    components: [buildOfficerDetailContainer(officer)],
                    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral
                });
            }
        });

        collector.on('end', async () => {
            try {
                const expired = buildRosterContainer(officers, currentPage, { disabled: true });
                await interaction.editReply({
                    components: [expired.container],
                    flags: MessageFlags.IsComponentsV2
                });
            } catch {
                // Message may have been deleted
            }
        });
    }
};
