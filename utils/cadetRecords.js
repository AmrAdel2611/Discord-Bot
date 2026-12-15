const fs = require('fs');
const path = require('path');
require('dotenv').config();

const { getGuildChannel } = require('./guildConfig');
const { recordInvite } = require('./performanceLogs');

const statePath = path.join(__dirname, '..', 'invite_logs.json');
const sourceChannelId = process.env.INVITE_LOGS_CHANNEL_ID;
const outputChannelId = process.env.post_channel;
const TRAINING_PHASES = [1, 2, 3, 4];

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeTrainingEntry(entry) {
    let changed = false;
    const legacyTrainingCompleted = entry.trainingCompleted === true;
    if (!isRecord(entry.trainingPhases)) {
        entry.trainingPhases = {};
        changed = true;
    }

    for (const phase of TRAINING_PHASES) {
        const key = String(phase);
        const existing = isRecord(entry.trainingPhases[key])
            ? entry.trainingPhases[key]
            : {};
        const normalized = {
            completed: legacyTrainingCompleted || existing.completed === true,
            completedAt: typeof existing.completedAt === 'string' ? existing.completedAt : null,
            instructorId: typeof existing.instructorId === 'string' ? existing.instructorId : null,
            notes: typeof existing.notes === 'string' ? existing.notes : ''
        };
        if (JSON.stringify(existing) !== JSON.stringify(normalized)) {
            entry.trainingPhases[key] = normalized;
            changed = true;
        }
    }

    const completed = isAllPhasesCompleted(entry);
    if (entry.trainingCompleted !== completed) {
        entry.trainingCompleted = completed;
        changed = true;
    }

    if (completed) {
        if (entry.trainings !== 'Done') {
            entry.trainings = 'Done';
            changed = true;
        }
    } else {
        if (typeof entry.trainings === 'string' && entry.trainings.trim().toLowerCase() === 'done') {
            entry.trainings = 'TBD';
            changed = true;
        }
        for (const field of ['ctoDueAt', 'lastCtoPingAt', 'nextCtoPingAt']) {
            if (Object.prototype.hasOwnProperty.call(entry, field)) {
                delete entry[field];
                changed = true;
            }
        }
    }

    return changed;
}

function getTrainingPhases(entry) {
    normalizeTrainingEntry(entry);
    return entry.trainingPhases;
}

function getCompletedTrainingPhaseCount(entry) {
    const phases = getTrainingPhases(entry);
    return TRAINING_PHASES.filter(phase => phases[String(phase)].completed).length;
}

function getNextTrainingPhase(entry) {
    const phases = getTrainingPhases(entry);
    return TRAINING_PHASES.find(phase => !phases[String(phase)].completed) || null;
}

function isAllPhasesCompleted(entry) {
    if (entry?.trainingCompleted === true) return true;
    const phases = isRecord(entry?.trainingPhases) ? entry.trainingPhases : {};
    return TRAINING_PHASES.every(phase => phases[String(phase)]?.completed === true);
}

function completeTrainingPhase(entry, phase, { completedAt = new Date(), instructorId, notes = '' } = {}) {
    if (!Number.isInteger(phase) || !TRAINING_PHASES.includes(phase)) {
        throw new RangeError('Training phase must be an integer from 1 through 4.');
    }

    normalizeTrainingEntry(entry);
    const nextPhase = getNextTrainingPhase(entry);
    if (nextPhase !== phase) {
        throw new Error(nextPhase
            ? `Phase ${nextPhase} must be completed before Phase ${phase}.`
            : 'All four field training phases are already complete.');
    }

    entry.trainingPhases[String(phase)] = {
        completed: true,
        completedAt: completedAt.toISOString(),
        instructorId: typeof instructorId === 'string' ? instructorId : null,
        notes: typeof notes === 'string' ? notes : ''
    };

    const allPhasesCompleted = isAllPhasesCompleted(entry);
    entry.trainingCompleted = allPhasesCompleted;
    if (allPhasesCompleted) {
        entry.trainings = 'Done';
        entry.ctoDueAt = new Date(completedAt.getTime() + 12 * 60 * 60 * 1000).toISOString();
        entry.lastCtoPingAt = null;
        entry.nextCtoPingAt = null;
    } else {
        entry.trainings = 'TBD';
        delete entry.ctoDueAt;
        delete entry.lastCtoPingAt;
        delete entry.nextCtoPingAt;
    }
}

function resetTrainingProgress(entry) {
    entry.trainingPhases = Object.fromEntries(TRAINING_PHASES.map(phase => [
        String(phase),
        { completed: false, completedAt: null, instructorId: null, notes: '' }
    ]));
    entry.trainingCompleted = false;
    entry.trainings = 'TBD';
}

function hasPassedCto(entry) {
    return entry?.ctoResult?.toLowerCase() === 'passed'
        || /^passed(?:\s|$)/i.test(entry?.ctoExam || '');
}

function readState() {
    if (!fs.existsSync(statePath)) {
        return { processed: {} };
    }

    try {
        const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
        const normalizedState = {
            ...state,
            processed: state && typeof state.processed === 'object' ? state.processed : {}
        };

        let changed = false;
        for (const entry of Object.values(normalizedState.processed)) {
            if (typeof entry.isSO !== 'boolean') {
                entry.isSO = false;
                changed = true;
            }

            if (normalizeTrainingEntry(entry)) {
                changed = true;
            }

            if (Object.keys(entry).length === 1 && entry.messageId) {
                continue;
            }

            if (!entry.trainings) {
                entry.trainings = 'TBD';
                changed = true;
            }
            if (!entry.ctoExam) {
                entry.ctoExam = 'TBD';
                changed = true;
            }
            if (!entry.accountType) {
                entry.accountType = 'Main';
                changed = true;
            }

            if (hasPassedCto(entry)) {
                for (const field of ['ctoDueAt', 'lastCtoPingAt', 'nextCtoPingAt']) {
                    if (Object.prototype.hasOwnProperty.call(entry, field)) {
                        delete entry[field];
                        changed = true;
                    }
                }
            }
        }

        if (changed) {
            writeState(normalizedState);
        }

        return normalizedState;
    } catch (error) {
        console.error('Failed to read invite log state:', error.message);
        return { processed: {} };
    }
}

function writeState(state) {
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
}

function parseInviteLog(message) {
    const content = [
        message.content,
        ...(message.embeds || []).flatMap(embed => [embed.title, embed.description]),
        ...(message.embeds || []).flatMap(embed => (embed.fields || []).map(field => `${field.name}: ${field.value}`))
    ].filter(Boolean).join('\n');
    const nameMatch = content.match(/\bname\s*:\s*"?([^"\r\n]+)"?/i);
    const invitedByMatch = content.match(/\binvited_by\s*:\s*"?([^"\r\n]+)"?/i);
    const timestampMatch = content.match(/\btimestamp\s*:\s*"?([^"\r\n]+)"?/i);

    if (!nameMatch || !invitedByMatch || !timestampMatch) {
        return null;
    }

    const date = new Date(timestampMatch[1]);
    if (Number.isNaN(date.getTime())) {
        return null;
    }

    return {
        messageId: message.id,
        name: nameMatch[1].trim(),
        invitedBy: invitedByMatch[1].trim(),
        date: date.toISOString().split('T')[0].split('-').reverse().join('.'),
        accountType: 'Main',
        isSO: false,
        trainings: 'TBD',
        ctoExam: 'TBD'
    };
}

function buildInvitePost(invite) {
    const completedPhases = getCompletedTrainingPhaseCount(invite);
    const trainingStatus = completedPhases === 4
        ? '4/4 Phases Complete (CTO Eligible)'
        : `${completedPhases}/4 Phases Complete`;
    const lines = [
        `Date of Invite: ${invite.date}`,
        `Invited By: ${invite.invitedBy}`,
        `PR: ${invite.pr || 'TBA'}`,
        `Main or Alt: ${invite.accountType || ''}`,
        `If alt, main: ${invite.mainUcp || (invite.accountType === 'Main' ? invite.ucp || '' : '')}`,
        `Training: ${trainingStatus}`,
        `CTO Exam: ${invite.ctoExam || 'TBD'}`
    ];

    if (invite.ctoDueAt) {
        const dueDate = new Date(invite.ctoDueAt);
        if (!Number.isNaN(dueDate.getTime())) {
            lines.push(`CTO Due: ${dueDate.getTime() <= Date.now() ? 'True' : 'False'}`);
        }
    }

    if (invite.nextCtoPingAt) {
        const nextPing = new Date(invite.nextCtoPingAt);
        if (!Number.isNaN(nextPing.getTime())) {
            const nextUnix = Math.floor(nextPing.getTime() / 1000);
            lines.push(`Next CTO Notification: <t:${nextUnix}:F> (<t:${nextUnix}:R>)`);
        }
    } else if (invite.ctoDueAt) {
        lines.push('Next CTO Notification: When due and the cadet is online');
    }

    return lines.join('\n');
}

function isPassedAndClosed(entry) {
    const closed = entry.closed === true || entry.isclosed === true || entry.isClosed === true;
    return hasPassedCto(entry) && closed;
}

function isCadetClosed(entry) {
    if (!entry) return true;
    return entry.closed === true
        || entry.isclosed === true
        || entry.isClosed === true
        || typeof entry.status === 'string' && entry.status.trim() !== '';
}

function findCadetEntry(state, name) {
    const normalizedName = name.trim().toLowerCase();
    const matches = Object.values(state?.processed || {})
        .filter(entry => typeof entry.name === 'string' && entry.name.toLowerCase() === normalizedName)
        .filter(entry => entry.threadId)
        .sort((left, right) => String(right.messageId || 0).localeCompare(
            String(left.messageId || 0),
            undefined,
            { numeric: true }
        ));

    return matches.find(entry => !isCadetClosed(entry))
        || matches[0]
        || null;
}

async function ensureThreadActive(thread) {
    if (thread?.archived) {
        await thread.setArchived(false);
    }
    return thread;
}

async function postInvite(client, guildId, invite) {
    const channelId = getGuildChannel(guildId, 'forum', outputChannelId);
    if (!channelId) {
        throw new Error('Forum channel is not configured.');
    }

    const outputChannel = await client.channels.fetch(channelId);
    if (!outputChannel?.isThreadOnly()) {
        throw new Error('The configured forum channel must be a Discord forum channel.');
    }

    const thread = await outputChannel.threads.create({
        name: `CADET | ${invite.name}`.slice(0, 100),
        message: { content: buildInvitePost(invite) }
    });

    invite.threadId = thread.id;
    return thread;
}

async function processInviteMessage(message, client) {
    const configuredSourceChannelId = getGuildChannel(message.guildId, 'inviteLogs', sourceChannelId);
    if (!configuredSourceChannelId || message.channel.id !== configuredSourceChannelId) {
        return false;
    }

    const invite = parseInviteLog(message);
    if (!invite) {
        return false;
    }

    const state = readState();
    if (state.processed[invite.messageId]) {
        return false;
    }

    await postInvite(client, message.guildId, invite);
    state.processed[invite.messageId] = invite;
    writeState(state);
    recordInvite(invite);
    return true;
}

async function refreshInviteLogs(interaction) {
    const configuredSourceChannelId = getGuildChannel(interaction.guildId, 'inviteLogs', sourceChannelId);
    const configuredOutputChannelId = getGuildChannel(interaction.guildId, 'forum', outputChannelId);
    if (!configuredSourceChannelId || !configuredOutputChannelId) {
        return interaction.reply({
            content: 'Invite log and forum channels are not configured for this server.',
            ephemeral: true
        });
    }

    await interaction.deferReply({ ephemeral: true });
    const state = readState();
    const sourceChannel = await interaction.client.channels.fetch(configuredSourceChannelId);
    const messages = await sourceChannel.messages.fetch({ limit: 100 });
    const newInvites = [];
    let parsedInvites = 0;
    let alreadyImported = 0;
    let contentMessages = 0;
    let firstPreview = '';

    for (const message of messages.values()) {
        const content = message.content || message.embeds?.[0]?.description || '';
        if (content) {
            contentMessages += 1;
            if (!firstPreview) {
                firstPreview = content.replace(/\s+/g, ' ').slice(0, 120);
            }
        }

        const invite = parseInviteLog(message);
        if (!invite) {
            continue;
        }

        parsedInvites += 1;
        if (state.processed[invite.messageId]) {
            alreadyImported += 1;
            continue;
        }

        await postInvite(interaction.client, interaction.guildId, invite);
        state.processed[invite.messageId] = invite;
        recordInvite(invite);
        newInvites.push(invite);
    }

    writeState(state);
    return interaction.editReply(
        newInvites.length > 0
            ? `Posted ${newInvites.length} new invite log${newInvites.length === 1 ? '' : 's'}.`
            : `No new invite logs found in the last 100 messages in <#${configuredSourceChannelId}>. Scanned ${messages.size}; readable ${contentMessages}; parsed ${parsedInvites}; already imported ${alreadyImported}. Preview: ${firstPreview || '[empty content]'}`
    );
}

module.exports = {
    buildInvitePost,
    completeTrainingPhase,
    ensureThreadActive,
    findCadetEntry,
    getCompletedTrainingPhaseCount,
    getNextTrainingPhase,
    getTrainingPhases,
    hasPassedCto,
    isAllPhasesCompleted,
    isCadetClosed,
    isPassedAndClosed,
    normalizeTrainingEntry,
    parseInviteLog,
    postInvite,
    processInviteMessage,
    readState,
    refreshInviteLogs,
    resetTrainingProgress,
    writeState
};
