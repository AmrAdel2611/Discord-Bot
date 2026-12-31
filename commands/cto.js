const {
    ActionRowBuilder,
    ModalBuilder,
    SlashCommandBuilder,
    TextInputBuilder,
    TextInputStyle
} = require('discord.js');
const { randomBytes } = require('crypto');
require('dotenv').config();

const {
    getCommandRoles,
    getCtoTrainingRequired,
    getGuildChannel
} = require('../utils/guildConfig');
const {
    buildInvitePost,
    ensureThreadActive,
    findCadetEntry,
    getCompletedTrainingPhaseCount,
    getRemainingTrainingPhases,
    isAllPhasesCompleted,
    isCadetClosed,
    readState,
    writeState
} = require('../utils/cadetRecords');
const {
    getInstructor,
    getInstructorChoices,
    recordCto
} = require('../utils/performanceLogs');
const { cancelCtoCheck } = require('../utils/ctoMonitor');

const setRankChannelId = process.env.SET_RANK_CHANNEL_ID;
const pendingCtoExams = new Map();
const PENDING_CTO_EXAM_TTL_MS = 15 * 60 * 1000;
const BADGE_NUMBER_PATTERN = /^(?:SO-)?\d{1,10}$/i;

function formatStatusDate(now = new Date()) {
    return `${String(now.getUTCDate()).padStart(2, '0')}.${String(now.getUTCMonth() + 1).padStart(2, '0')}.${now.getUTCFullYear()}`;
}

function formatCooldownDuration(milliseconds) {
    const totalMinutes = Math.max(0, Math.ceil(milliseconds / 60000));
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return `${hours}h ${minutes}m`;
}

function getCooldownReply(entry) {
    const eligibleAt = new Date(entry.ctoEligibleAt || entry.ctoDueAt || 0);
    if (Number.isNaN(eligibleAt.getTime()) || Date.now() >= eligibleAt.getTime()) {
        return null;
    }

    return `The mandatory 12-hour post-training cooldown is still active for **${entry.name}**. Remaining: **${formatCooldownDuration(eligibleAt.getTime() - Date.now())}**. Eligible <t:${Math.floor(eligibleAt.getTime() / 1000)}:R>.`;
}

function formatServiceNumber(badge, accountType) {
    const serviceNumber = badge.trim();
    if (accountType !== 'Alt') {
        return serviceNumber.replace(/^SO-/i, '');
    }

    return serviceNumber.toUpperCase().startsWith('SO-')
        ? serviceNumber
        : `SO-${serviceNumber}`;
}

async function sendSetRankMessage(client, guildId, cadetName, rank, serviceNumber = '', accountType) {
    const channelId = getGuildChannel(guildId, 'setrank', setRankChannelId);
    if (!channelId) {
        throw new Error('SET_RANK_CHANNEL_ID is not configured in .env.');
    }

    const channel = await client.channels.fetch(channelId);
    if (!channel?.isTextBased()) {
        throw new Error('SET_RANK_CHANNEL_ID must point to a text channel.');
    }

    const badgePart = serviceNumber ? ` [${formatServiceNumber(serviceNumber, accountType)}]` : '';
    await channel.send(`/setrank ${cadetName}${badgePart} ${rank}`);
}

const ESC = '\u001b';

function buildCtoExamAnsi({
    cadetName,
    examinerNames,
    dateStr,
    stage1,
    stage2,
    stage3,
    badgeNumber,
    notes
}) {
    const allPassed = stage1 === 'PASS' && stage2 === 'PASS' && stage3 === 'PASS';
    const fmtResult = res =>
        res === 'PASS' ? `${ESC}[1;32mPASS${ESC}[0m` : `${ESC}[1;31mFAIL${ESC}[0m`;

    const lines = [
        `${ESC}[1;34m==================================================${ESC}[0m`,
        `${ESC}[1;37mSAN ANDREAS POLICE ACADEMY — CTO EXAM SCORECARD${ESC}[0m`,
        `${ESC}[1;34m==================================================${ESC}[0m`,
        '',
        `${ESC}[0;37m• Cadet Name:${ESC}[0m ${ESC}[1;37m${cadetName}${ESC}[0m`,
        `${ESC}[0;37m• CTO Examiner(s):${ESC}[0m ${examinerNames.join(', ')}`,
        `${ESC}[0;37m• Date:${ESC}[0m ${dateStr}`,
    ];

    if (allPassed && badgeNumber) {
        lines.push(`${ESC}[0;37m• Assigned Badge:${ESC}[0m ${ESC}[1;36m#${badgeNumber}${ESC}[0m`);
    }

    lines.push(
        '',
        `${ESC}[1;34m[CTO EXAMINATION BREAKDOWN]${ESC}[0m`,
        `${ESC}[0;37m-> Stage 1 — Oral Theory, 10-Codes & Conduct Rules:${ESC}[0m ${fmtResult(stage1)}`,
        `${ESC}[0;37m-> Stage 2 — Live Patrol, Radio Syntax & 10-55 Execution:${ESC}[0m ${fmtResult(stage2)}`,
        `${ESC}[0;37m-> Stage 3 — Use of Force, Tactical Comms & Garage Processing:${ESC}[0m ${fmtResult(stage3)}`,
        ''
    );

    if (notes) {
        lines.push(`${ESC}[0;37m• Examiner Notes:${ESC}[0m ${notes}`);
    }

    if (allPassed) {
        lines.push(
            `${ESC}[0;37m• Final Recommendation:${ESC}[0m ${ESC}[1;32mPROMOTE TO POLICE OFFICER${ESC}[0m`
        );
    } else {
        lines.push(
            `${ESC}[0;37m• Final Recommendation:${ESC}[0m ${ESC}[1;31mFAILED — REMEDIAL REQUIRED${ESC}[0m`
        );
    }

    lines.push(`${ESC}[1;34m==================================================${ESC}[0m`);
    return `\`\`\`ansi\n${lines.join('\n')}\n\`\`\``;
}

function createBadgeModal(token) {
    return new ModalBuilder()
        .setCustomId(`cto:badge:${token}`)
        .setTitle('Assign Cadet Badge Number')
        .addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('badge_number')
                    .setLabel('Cadet Badge Number')
                    .setPlaceholder('e.g. 12345')
                    .setStyle(TextInputStyle.Short)
                    .setRequired(true)
                    .setMinLength(1)
                    .setMaxLength(20)
            )
        );
}

function cleanupPendingCtoExams(now = Date.now()) {
    for (const [token, pending] of pendingCtoExams) {
        if (pending.expiresAt <= now) {
            pendingCtoExams.delete(token);
        }
    }
}

function validateBadgeNumber(value) {
    return BADGE_NUMBER_PATTERN.test(value);
}

async function postCtoExam(interaction, {
    state,
    entry,
    toName,
    examinerNames,
    stage1,
    stage2,
    stage3,
    notes,
    badgeNumber
}) {
    const allPassed = stage1 === 'PASS' && stage2 === 'PASS' && stage3 === 'PASS';
    const result = allPassed ? 'Passed' : 'Failed';

    try {
        const thread = await interaction.client.channels.fetch(entry.threadId);
        await ensureThreadActive(thread);
        const completedAt = new Date();
        const notice = buildCtoExamAnsi({
            cadetName: entry.name,
            examinerNames,
            dateStr: formatStatusDate(completedAt),
            stage1,
            stage2,
            stage3,
            badgeNumber,
            notes
        });
        await thread.send({ content: notice });

        entry.ctoExam = `${result} (${formatStatusDate(completedAt)})`;
        entry.ctoResult = result;
        entry.ctoOfficer = toName;
        entry.ctoPassed = allPassed;
        entry.ctoStages = { stage1, stage2, stage3 };
        entry.ctoCompletedAt = completedAt.toISOString();
        entry.ctoExaminer = toName;
        entry.examinerName = examinerNames[0] || null;
        entry.examinerNames = examinerNames;
        entry.ctoNotes = notes;
        if (allPassed) {
            entry.ctoBadgeNumber = badgeNumber;
        }
        recordCto(entry, examinerNames, result);

        if (allPassed) {
            entry.closed = true;
            cancelCtoCheck(entry);
            entry.isSO = true;
            for (const field of ['ctoEligibleAt', 'ctoDueAt', 'lastCtoPingAt', 'nextCtoPingAt']) {
                delete entry[field];
            }
        }

        const starterMessage = await thread.fetchStarterMessage();
        await starterMessage.edit({ content: buildInvitePost(entry) });
        writeState(state);

        if (allPassed) {
            await sendSetRankMessage(
                interaction.client,
                interaction.guildId,
                entry.name,
                'Police Officer I',
                badgeNumber,
                entry.accountType
            );
            await closePassedCtoThread(thread);

            return interaction.editReply(
                `Successfully posted CTO result (Passed), sent the promotion command for badge **${badgeNumber}**, and closed the post.`
            );
        }

        return interaction.editReply(`Successfully posted CTO result (Failed) for **${entry.name}**.`);
    } catch (err) {
        console.error(err);
        return interaction.editReply(`Failed to post CTO review: ${err.message}`);
    }
}

async function closePassedCtoThread(thread) {
    const cadetName = thread.name
        .replace(/^PASSED\s*\|\s*/i, '')
        .replace(/^\{PASSED\}\s*/i, '')
        .replace(/^PASSED\s+/i, '')
        .replace(/^CADET\s*\|\s*/i, '')
        .trim();
    const passedTitle = `PASSED | ${cadetName}`.slice(0, 100);

    await thread.setName(passedTitle);
    await thread.setArchived(true);
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('cto')
        .setDescription('Post a CTO Exam performance review')
        .addStringOption(opt => opt
            .setName('cadet_name')
            .setDescription('Exact name of the cadet')
            .setAutocomplete(true)
            .setRequired(true))
        .addStringOption(opt => opt
            .setName('to_name')
            .setDescription('Testing Officer name')
            .setAutocomplete(true)
            .setRequired(true))
        .addStringOption(opt => opt
            .setName('stage1')
            .setDescription('Stage 1 — Oral Theory, 10-Codes & Conduct Rules')
            .setRequired(true)
            .addChoices(
                { name: 'PASS', value: 'PASS' },
                { name: 'FAIL', value: 'FAIL' }
            ))
        .addStringOption(opt => opt
            .setName('stage2')
            .setDescription('Stage 2 — Live Patrol, Radio Syntax & 10-55 Execution')
            .setRequired(true)
            .addChoices(
                { name: 'PASS', value: 'PASS' },
                { name: 'FAIL', value: 'FAIL' }
            ))
        .addStringOption(opt => opt
            .setName('stage3')
            .setDescription('Stage 3 — Use of Force, Tactical Comms & Garage Processing')
            .setRequired(true)
            .addChoices(
                { name: 'PASS', value: 'PASS' },
                { name: 'FAIL', value: 'FAIL' }
            ))
        .addStringOption(opt => opt
            .setName('co_examiner')
            .setDescription('Optional second examiner')
            .setAutocomplete(true)
            .setRequired(false))
        .addStringOption(opt => opt
            .setName('notes')
            .setDescription('Examiner Notes (optional)')
            .setMaxLength(800)
            .setRequired(false)),

    async execute(interaction) {
        const roleIds = getCommandRoles(interaction.guildId, 'training_officer');
        if (roleIds.length === 0) {
            return interaction.reply({
                content: 'The `/cto` command has not been configured for this server.',
                ephemeral: true
            });
        }

        if (!roleIds.some(roleId => interaction.member.roles.cache.has(roleId))) {
            return interaction.reply({
                content: 'You do not have the role required to use `/cto`.',
                ephemeral: true
            });
        }

        const cadetName = interaction.options.getString('cadet_name').trim().toLowerCase();
        const toName = interaction.options.getString('to_name').trim();
        const coExaminerName = interaction.options.getString('co_examiner')?.trim();
        const primaryExaminer = getInstructor(toName);
        const coExaminer = coExaminerName ? getInstructor(coExaminerName) : null;
        const examinerNames = [...new Set([primaryExaminer, coExaminer].filter(Boolean))];
        const stage1 = interaction.options.getString('stage1');
        const stage2 = interaction.options.getString('stage2');
        const stage3 = interaction.options.getString('stage3');
        const notes = interaction.options.getString('notes')?.trim() || '';
        const allPassed = stage1 === 'PASS' && stage2 === 'PASS' && stage3 === 'PASS';

        if (!primaryExaminer) {
            return interaction.reply({
                content: `**${toName}** is not on the instructor roster. Use \`/instructor add\` first.`,
                ephemeral: true
            });
        }
        if (coExaminerName && !coExaminer) {
            return interaction.reply({
                content: `**${coExaminerName}** is not on the instructor roster. Use \`/instructor add\` first.`,
                ephemeral: true
            });
        }

        const state = readState();
        const entry = findCadetEntry(state, cadetName);

        if (!entry || !entry.threadId || isCadetClosed(entry)) {
            return interaction.reply({
                content: `Could not find a valid forum thread for cadet: **${cadetName}**.`,
                ephemeral: true
            });
        }

        const strictRequirements = getCtoTrainingRequired(interaction.guildId);
        if (strictRequirements && !isAllPhasesCompleted(entry)) {
            const completedPhases = getCompletedTrainingPhaseCount(entry);
            const remainingPhases = getRemainingTrainingPhases(entry)
                .map(phase => `Phase ${phase}`).join(', ');
            return interaction.reply({
                content: `**${entry.name}** cannot attempt the CTO exam yet. Training progress: ${completedPhases}/4 phases complete. Remaining: ${remainingPhases || 'all four phases'}.`,
                ephemeral: true
            });
        }

        if (strictRequirements) {
            const cooldownReply = getCooldownReply(entry);
            if (cooldownReply) {
                return interaction.reply({ content: cooldownReply, ephemeral: true });
            }
        }

        const exam = { toName: primaryExaminer, examinerNames, stage1, stage2, stage3, notes };
        if (allPassed) {
            const entryId = Object.entries(state.processed)
                .find(([, record]) => record === entry)?.[0];
            if (!entryId) {
                return interaction.reply({
                    content: 'Could not preserve the selected cadet record for badge confirmation. Run `/cto` again.',
                    ephemeral: true
                });
            }

            cleanupPendingCtoExams();
            const token = randomBytes(16).toString('hex');
            pendingCtoExams.set(token, {
                ...exam,
                userId: interaction.user.id,
                guildId: interaction.guildId,
                entryId,
                threadId: entry.threadId,
                expiresAt: Date.now() + PENDING_CTO_EXAM_TTL_MS
            });

            try {
                return await interaction.showModal(createBadgeModal(token));
            } catch (error) {
                pendingCtoExams.delete(token);
                throw error;
            }
        }

        await interaction.deferReply({ ephemeral: true });
        return postCtoExam(interaction, { state, entry, ...exam });
    },

    async handleModal(interaction) {
        const [commandName, action, token] = interaction.customId.split(':');
        if (commandName !== 'cto' || action !== 'badge') {
            return;
        }

        cleanupPendingCtoExams();
        const pending = pendingCtoExams.get(token);
        if (!pending) {
            return interaction.reply({
                content: 'This badge request has expired. Run `/cto` again.',
                ephemeral: true
            });
        }

        if (interaction.user.id !== pending.userId || interaction.guildId !== pending.guildId) {
            return interaction.reply({
                content: 'This badge request belongs to a different examiner or server.',
                ephemeral: true
            });
        }

        pendingCtoExams.delete(token);
        const badgeNumber = interaction.fields.getTextInputValue('badge_number').trim();
        if (!validateBadgeNumber(badgeNumber)) {
            return interaction.reply({
                content: 'Enter a badge number containing 1-10 digits, optionally prefixed with `SO-`.',
                ephemeral: true
            });
        }

        const roleIds = getCommandRoles(interaction.guildId, 'training_officer');
        if (!roleIds.some(roleId => interaction.member.roles.cache.has(roleId))) {
            return interaction.reply({
                content: 'You no longer have the role required to use `/cto`.',
                ephemeral: true
            });
        }

        const primaryExaminer = getInstructor(pending.toName);
        const examinerNames = [...new Set((pending.examinerNames || [pending.toName])
            .map(name => getInstructor(name))
            .filter(Boolean))];
        if (!primaryExaminer || examinerNames.length === 0) {
            return interaction.reply({
                content: `**${pending.toName}** is no longer on the instructor roster.`,
                ephemeral: true
            });
        }

        const state = readState();
        const entry = state.processed[pending.entryId];
        if (!entry || entry.threadId !== pending.threadId || isCadetClosed(entry)) {
            return interaction.reply({
                content: 'The cadet thread is no longer available for this CTO exam.',
                ephemeral: true
            });
        }

        const strictRequirements = getCtoTrainingRequired(interaction.guildId);
        if (strictRequirements && !isAllPhasesCompleted(entry)) {
            const completedPhases = getCompletedTrainingPhaseCount(entry);
            const remainingPhases = getRemainingTrainingPhases(entry)
                .map(phase => `Phase ${phase}`).join(', ');
            return interaction.reply({
                content: `**${entry.name}** cannot attempt the CTO exam yet. Training progress: ${completedPhases}/4 phases complete. Remaining: ${remainingPhases || 'all four phases'}.`,
                ephemeral: true
            });
        }
        if (strictRequirements) {
            const cooldownReply = getCooldownReply(entry);
            if (cooldownReply) {
                return interaction.reply({ content: cooldownReply, ephemeral: true });
            }
        }

        await interaction.deferReply({ ephemeral: true });
        return postCtoExam(interaction, {
            state,
            entry,
            toName: primaryExaminer,
            examinerNames,
            stage1: pending.stage1,
            stage2: pending.stage2,
            stage3: pending.stage3,
            notes: pending.notes,
            badgeNumber
        });
    },

    async autocomplete(interaction) {
        const roleIds = getCommandRoles(interaction.guildId, 'training_officer');
        if (!roleIds.some(roleId => interaction.member.roles.cache.has(roleId))) {
            return interaction.respond([]);
        }

        const focusedValue = interaction.options.getFocused().toLowerCase();
        if (['to_name', 'co_examiner'].includes(interaction.options.getFocused(true).name)) {
            return interaction.respond(getInstructorChoices(focusedValue));
        }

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

    buildCtoExamAnsi
};
