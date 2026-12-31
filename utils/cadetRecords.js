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

/**
 * Looks up a player's ID from the IMRP faction members API by name.
 */
async function lookupPlayerIdByName(name) {
    const token = process.env.IMRP_ACCESS_TOKEN;
    if (!token || !name) return null;

    const target = name.trim().toLowerCase().replace(/\s+/g, '_');

    try {
        const response = await fetch('https://api.sa-mp.im/v2/faction/members', {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${token}`,
                Accept: 'application/json'
            }
        });
        if (!response.ok) return null;

        const rawJson = await response.json();
        let foundId = null;

        function search(obj) {
            if (!obj || typeof obj !== 'object' || foundId !== null) return;

            if (typeof obj.name === 'string') {
                const normalized = obj.name.trim().toLowerCase().replace(/\s+/g, '_');
                if (normalized === target) {
                    const id = obj.id ?? obj.player_id ?? obj.playerId ?? obj.user_id ?? null;
                    if (id !== null && id !== undefined) {
                        foundId = String(id);
                        return;
                    }
                }
            }

            const values = Array.isArray(obj) ? obj : Object.values(obj);
            for (const val of values) {
                if (val && typeof val === 'object') search(val);
            }
        }

        search(rawJson);
        return foundId;
    } catch (err) {
        console.error(`[cadetRecords] Failed to fetch playerId for ${name}:`, err.message);
        return null;
    }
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
        const instructorNames = [...new Set([
            ...(Array.isArray(existing.instructorNames) ? existing.instructorNames : []),
            ...(typeof existing.instructorName === 'string' && existing.instructorName
                ? [existing.instructorName]
                : [])
        ].filter(name => typeof name === 'string' && name))];
        const normalized = {
            completed: legacyTrainingCompleted || existing.completed === true,
            completedAt: typeof existing.completedAt === 'string' ? existing.completedAt : null,
            instructorId: typeof existing.instructorId === 'string'
                ? existing.instructorId
                : null,
            instructorName: typeof existing.instructorName === 'string'
                ? existing.instructorName
                : instructorNames[0] || null,
            instructorNames,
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
        const existingEligibleAt = new Date(entry.ctoEligibleAt || '');
        if (Number.isNaN(existingEligibleAt.getTime())) {
            const legacyDueAt = new Date(entry.ctoDueAt || '');
            const latestPhaseCompletion = TRAINING_PHASES.map(phase =>
                entry.trainingPhases[String(phase)].completedAt
            ).filter(value => value && !Number.isNaN(new Date(value).getTime()))
                .sort()
                .slice(-1)[0];
            const phaseCompletionAt = latestPhaseCompletion ? new Date(latestPhaseCompletion) : null;
            const eligibilityTime = !Number.isNaN(legacyDueAt.getTime())
                ? legacyDueAt.getTime()
                : phaseCompletionAt
                    ? phaseCompletionAt.getTime() + 12 * 60 * 60 * 1000
                    : 0;
            entry.ctoEligibleAt = new Date(eligibilityTime).toISOString();
            changed = true;
        }
        if (entry.ctoDueAt !== entry.ctoEligibleAt) {
            entry.ctoDueAt = entry.ctoEligibleAt;
            changed = true;
        }
    } else {
        if (typeof entry.trainings === 'string' && entry.trainings.trim().toLowerCase() === 'done') {
            entry.trainings = 'TBD';
            changed = true;
        }
        for (const field of ['ctoEligibleAt', 'ctoDueAt', 'lastCtoPingAt', 'nextCtoPingAt']) {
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

function getRemainingTrainingPhases(entry) {
    const phases = getTrainingPhases(entry);
    return TRAINING_PHASES.filter(phase => !phases[String(phase)].completed);
}

function isAllPhasesCompleted(entry) {
    if (entry?.trainingCompleted === true) return true;
    const phases = isRecord(entry?.trainingPhases) ? entry.trainingPhases : {};
    return TRAINING_PHASES.every(phase => phases[String(phase)]?.completed === true);
}

function completeTrainingPhase(entry, phase, {
    completedAt = new Date(),
    instructorNames,
    notes = ''
} = {}) {
    if (!Number.isInteger(phase) || !TRAINING_PHASES.includes(phase)) {
        throw new RangeError('Training phase must be an integer from 1 through 4.');
    }

    normalizeTrainingEntry(entry);
    if (entry.trainingPhases[String(phase)].completed) {
        throw new Error(`Phase ${phase} is already complete.`);
    }

    const creditedInstructorNames = [...new Set(
        (Array.isArray(instructorNames) ? instructorNames : [])
            .filter(name => typeof name === 'string' && name)
    )];
    entry.trainingPhases[String(phase)] = {
        completed: true,
        completedAt: completedAt.toISOString(),
        instructorName: creditedInstructorNames[0] || null,
        instructorNames: creditedInstructorNames,
        notes: typeof notes === 'string' ? notes : ''
    };

    const allPhasesCompleted = isAllPhasesCompleted(entry);
    entry.trainingCompleted = allPhasesCompleted;
    if (allPhasesCompleted) {
        entry.trainings = 'Done';
        entry.ctoEligibleAt = new Date(completedAt.getTime() + 12 * 60 * 60 * 1000).toISOString();
        entry.ctoDueAt = entry.ctoEligibleAt;
        entry.lastCtoPingAt = null;
        entry.nextCtoPingAt = null;
    } else {
        entry.trainings = 'TBD';
        delete entry.ctoEligibleAt;
        delete entry.ctoDueAt;
        delete entry.lastCtoPingAt;
        delete entry.nextCtoPingAt;
    }
}

function resetTrainingProgress(entry) {
    entry.trainingPhases = Object.fromEntries(TRAINING_PHASES.map(phase => [
        String(phase),
        { completed: false, completedAt: null, instructorName: null, instructorNames: [], notes: '' }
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
                for (const field of ['ctoEligibleAt', 'ctoDueAt', 'lastCtoPingAt', 'nextCtoPingAt']) {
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
        ? '4/4 Phases Complete (CTO Cooldown)'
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

    const ctoEligibleAt = invite.ctoEligibleAt || invite.ctoDueAt;
    if (ctoEligibleAt) {
        const eligibleDate = new Date(ctoEligibleAt);
        if (!Number.isNaN(eligibleDate.getTime())) {
            const eligibleUnix = Math.floor(eligibleDate.getTime() / 1000);
            lines.push(`CTO Eligible At: <t:${eligibleUnix}:F> (<t:${eligibleUnix}:R>)`);
        }
    }

    if (invite.nextCtoPingAt) {
        const nextPing = new Date(invite.nextCtoPingAt);
        if (!Number.isNaN(nextPing.getTime())) {
            const nextUnix = Math.floor(nextPing.getTime() / 1000);
            lines.push(`Next CTO Notification: <t:${nextUnix}:F> (<t:${nextUnix}:R>)`);
        }
    } else if (ctoEligibleAt) {
        lines.push('Next CTO Notification: When eligible and the cadet is online');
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

    // Lookup and store playerId if available from the API
    const playerId = await lookupPlayerIdByName(invite.name);
    if (playerId) {
        invite.playerId = playerId;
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

        const playerId = await lookupPlayerIdByName(invite.name);
        if (playerId) {
            invite.playerId = playerId;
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
    getRemainingTrainingPhases,
    getNextTrainingPhase,
    getTrainingPhases,
    hasPassedCto,
    isAllPhasesCompleted,
    isCadetClosed,
    isPassedAndClosed,
    lookupPlayerIdByName,
    normalizeTrainingEntry,
    parseInviteLog,
    postInvite,
    processInviteMessage,
    readState,
    refreshInviteLogs,
    resetTrainingProgress,
    writeState
};
