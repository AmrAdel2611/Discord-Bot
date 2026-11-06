const fs = require('fs');
const path = require('path');
const { SlashCommandBuilder } = require('discord.js');
require('dotenv').config();

const { getCommandRole, getGuildChannel } = require('../utils/guildConfig');
const { syncInviteRecordsFromDatabase } = require('../utils/performanceLogs');
const { buildInvitePost, isPassedAndClosed, isCadetClosed } = require('../utils/cadetRecords');
const { scheduleCtoCheck } = require('../utils/ctoMonitor');

const ROOT = path.join(__dirname, '..');
const STATE_PATH = path.join(ROOT, 'invite_logs.json');
const SET_RANK_CHANNEL_ID = process.env.SET_RANK_CHANNEL_ID;

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readJsonObject(fileName, defaultValue) {
    const filePath = path.join(ROOT, fileName);
    if (!fs.existsSync(filePath)) {
        return {
            fileName,
            filePath,
            existed: false,
            state: JSON.parse(JSON.stringify(defaultValue)),
            changed: true
        };
    }

    let state;
    try {
        state = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (error) {
        throw new Error(`Cannot normalize ${fileName}: invalid JSON (${error.message}). File left untouched.`);
    }

    if (!isRecord(state)) {
        throw new Error(`Cannot normalize ${fileName}: expected a JSON object. File left untouched.`);
    }

    return { fileName, filePath, existed: true, state, changed: false };
}

function normalizeGuilds(file) {
    for (const [guildId, guild] of Object.entries(file.state)) {
        if (!isRecord(guild)) {
            file.state[guildId] = {};
            file.changed = true;
            continue;
        }

        if (!isRecord(guild.roles)) {
            guild.roles = {};
            file.changed = true;
        }
        if (!isRecord(guild.channels)) {
            guild.channels = {};
            file.changed = true;
        }
        if (!isRecord(guild.commands)) {
            guild.commands = {};
            file.changed = true;
        }
    }
}

function normalizeInviteLogs(file) {
    if (!isRecord(file.state.processed)) {
        file.state.processed = {};
        file.changed = true;
    }

    const processed = {};
    for (const [key, value] of Object.entries(file.state.processed)) {
        if (!isRecord(value)) {
            processed[key] = { messageId: String(key) };
            file.changed = true;
            continue;
        }

        const entry = value;
        if (typeof entry.messageId !== 'string' || entry.messageId !== String(key)) {
            entry.messageId = String(key);
            file.changed = true;
        }
        if (typeof entry.isSO !== 'boolean') {
            entry.isSO = entry.isSO === true || String(entry.isSO).toLowerCase() === 'true';
            file.changed = true;
        }
        if (typeof entry.trainings !== 'string') {
            entry.trainings = 'TBD';
            file.changed = true;
        }
        if (typeof entry.ctoExam !== 'string') {
            entry.ctoExam = 'TBD';
            file.changed = true;
        }
        if (typeof entry.accountType !== 'string' || !entry.accountType.trim()) {
            entry.accountType = 'Main';
            file.changed = true;
        }
        if (typeof entry.closed !== 'boolean' && entry.closed !== undefined) {
            entry.closed = String(entry.closed).toLowerCase() === 'true';
            file.changed = true;
        }

        if (isPassedAndClosed(entry) || isCadetClosed(entry)) {
            for (const field of ['ctoDueAt', 'nextCtoPingAt']) {
                if (Object.prototype.hasOwnProperty.call(entry, field)) {
                    delete entry[field];
                    file.changed = true;
                }
            }
        } else if (entry.trainings.trim().toLowerCase() === 'done') {
            const due = entry.ctoDueAt ? new Date(entry.ctoDueAt) : null;
            if (!due || Number.isNaN(due.getTime())) {
                entry.ctoDueAt = new Date(Date.now() + 2 * 60 * 1000).toISOString();
                file.changed = true;
            }
        }

        processed[String(key)] = entry;
    }
    file.state.processed = processed;
}

function normalizePerformanceLogs(file) {
    if (!Array.isArray(file.state.instructors)) {
        file.state.instructors = [];
        file.changed = true;
    }
    if (!Array.isArray(file.state.events)) {
        file.state.events = [];
        file.changed = true;
    }
    if (!isRecord(file.state.aliases)) {
        file.state.aliases = {};
        file.changed = true;
    }

    const instructors = [];
    const seen = new Set();
    for (const value of file.state.instructors) {
        if (typeof value !== 'string' || !value.trim()) {
            file.changed = true;
            continue;
        }
        const name = value.trim();
        const key = name.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            instructors.push(name);
        } else {
            file.changed = true;
        }
    }
    instructors.sort((left, right) => left.localeCompare(right));
    file.state.instructors = instructors;

    const aliases = {};
    for (const [alias, canonical] of Object.entries(file.state.aliases)) {
        if (typeof alias === 'string' && typeof canonical === 'string' && alias.trim() && canonical.trim()) {
            aliases[alias.trim().toLowerCase()] = canonical.trim();
        } else {
            file.changed = true;
        }
    }
    file.state.aliases = aliases;

    const events = [];
    const seenEventIds = new Set();
    for (const event of file.state.events) {
        if (!isRecord(event)) {
            file.changed = true;
            continue;
        }
        if (typeof event.instructor === 'string') event.instructor = event.instructor.trim();
        if (typeof event.id === 'string' && seenEventIds.has(event.id)) {
            file.changed = true;
            continue;
        }
        if (typeof event.id === 'string') seenEventIds.add(event.id);
        events.push(event);
    }
    file.state.events = events;
}

function normalizeBlacklistState(file) {
    if (!isRecord(file.state.guilds)) {
        file.state.guilds = {};
        file.changed = true;
    }
    for (const guild of Object.values(file.state.guilds)) {
        if (!isRecord(guild)) continue;
        if (!Array.isArray(guild.activeEntries)) {
            guild.activeEntries = [];
            file.changed = true;
        }
    }
}

function normalizeCachedLogs(file) {
    if (!isRecord(file.state.data)) {
        file.state.data = { logs: [] };
        file.changed = true;
        return;
    }
    if (!Array.isArray(file.state.data.logs)) {
        file.state.data.logs = [];
        file.changed = true;
    }
}

function normalizeRuntimeJsonFiles() {
    const files = [
        readJsonObject('guilds.json', {}),
        readJsonObject('invite_logs.json', { processed: {} }),
        readJsonObject('performance_logs.json', { instructors: [], aliases: {}, events: [] }),
        readJsonObject('blacklist_api_state.json', { guilds: {} }),
        readJsonObject('logs.json', { data: { logs: [] } }),
        readJsonObject('blacklist_logs.json', { data: { logs: [] } })
    ];

    normalizeGuilds(files[0]);
    normalizeInviteLogs(files[1]);
    normalizePerformanceLogs(files[2]);
    normalizeBlacklistState(files[3]);
    normalizeCachedLogs(files[4]);
    normalizeCachedLogs(files[5]);

    const changedFiles = [];
    for (const file of files) {
        if (!file.existed || file.changed) {
            const temporaryPath = `${file.filePath}.tmp-${process.pid}`;
            fs.writeFileSync(temporaryPath, JSON.stringify(file.state, null, 2));
            fs.renameSync(temporaryPath, file.filePath);
            changedFiles.push(file.fileName);
        }
    }

    return changedFiles;
}

function readInviteState() {
    return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
}

function writeInviteState(state) {
    fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getCadetNameFromInvite(message) {
    return message?.content.match(/\bname\s*:\s*"([^"]*)"/i)?.[1]?.trim();
}

function isSetRankPost(message, cadetName) {
    const name = escapeRegExp(cadetName.trim());
    return new RegExp(`^\\/setrank\\s+${name}(?:\\s+\\[[^\\]]+\\])?\\s+(?:Police Cadet|Police Officer I)\\s*$`, 'i')
        .test(message.content.trim());
}

function isAltCadetSetRankPost(message, cadetName) {
    const name = escapeRegExp(cadetName.trim());
    return new RegExp(`^\\/setrank\\s+${name}\\s+\\[SO\\]\\s+Police Cadet\\s*$`, 'i')
        .test(message.content.trim());
}

async function fetchAllMessages(channel) {
    const messages = new Map();
    let before;
    while (true) {
        const batch = await channel.messages.fetch(before ? { limit: 100, before } : { limit: 100 });
        if (!batch.size) break;
        for (const message of batch.values()) messages.set(message.id, message);
        if (batch.size < 100) break;
        const oldest = batch.last();
        if (!oldest) break;
        before = oldest.id;
    }
    return messages;
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('update')
        .setDescription('Normalize bot JSON files and verify runtime records'),

    async execute(interaction) {
        const roleId = getCommandRole(interaction.guildId, 'command');
        if (!roleId) {
            return interaction.reply({ content: 'The Command role has not been configured.', ephemeral: true });
        }
        if (!interaction.member.roles.cache.has(roleId)) {
            return interaction.reply({ content: 'You do not have the required Command role.', ephemeral: true });
        }

        await interaction.deferReply({ ephemeral: true });

        try {
            const normalizedFiles = normalizeRuntimeJsonFiles();
            const performanceSync = syncInviteRecordsFromDatabase();
            const state = readInviteState();
            let cadetStateChanged = false;
            let ctoTracked = 0;

            for (const entry of Object.values(state.processed)) {
                if (!isRecord(entry) || !entry.messageId) continue;
                const trainingsDone = typeof entry.trainings === 'string'
                    && entry.trainings.trim().toLowerCase() === 'done';
                if (!trainingsDone || isPassedAndClosed(entry) || !entry.ctoDueAt || !entry.threadId) continue;

                entry.guildId = entry.guildId || interaction.guildId;
                scheduleCtoCheck(interaction.client, entry);
                ctoTracked += 1;

                try {
                    const thread = await interaction.client.channels.fetch(entry.threadId);
                    const starter = await thread.fetchStarterMessage();
                    await starter.edit({ content: buildInvitePost(entry) });
                } catch (error) {
                    console.error(`Failed to refresh cadet thread ${entry.name}:`, error.message);
                }
            }
            if (ctoTracked > 0) {
                writeInviteState(state);
                cadetStateChanged = true;
            }

            const channelId = getGuildChannel(interaction.guildId, 'setrank', SET_RANK_CHANNEL_ID);
            if (!channelId) {
                return interaction.editReply([
                    `Normalized or created JSON files: **${normalizedFiles.join(', ') || 'none'}**.`,
                    `Historical invite events imported: **${performanceSync.imported}**.`,
                    'The setrank request channel is not configured.'
                ].join('\n'));
            }

            const channel = await interaction.client.channels.fetch(channelId);
            if (!channel?.isTextBased() || !channel.messages) {
                return interaction.editReply('The configured setrank request channel is not a text channel.');
            }

            const messages = await fetchAllMessages(channel);
            const inviteLogsChannelId = getGuildChannel(interaction.guildId, 'inviteLogs', process.env.INVITE_LOGS_CHANNEL_ID);
            const inviteLogsChannel = inviteLogsChannelId
                ? await interaction.client.channels.fetch(inviteLogsChannelId)
                : null;

            let altChecked = 0;
            let verified = 0;
            let posted = 0;
            let missing = 0;

            for (const entry of Object.values(state.processed)) {
                if (!isRecord(entry) || !entry.messageId) continue;
                let cadetName = typeof entry.name === 'string' ? entry.name.trim() : '';
                if (!cadetName && inviteLogsChannel?.messages) {
                    const inviteMessage = await inviteLogsChannel.messages.fetch(entry.messageId).catch(() => null);
                    cadetName = getCadetNameFromInvite(inviteMessage) || '';
                }

                if (entry.accountType?.toLowerCase() === 'alt') {
                    altChecked += 1;
                    const exists = cadetName && [...messages.values()]
                        .some(message => isAltCadetSetRankPost(message, cadetName));
                    if (!exists) {
                        if (!cadetName) {
                            missing += 1;
                            continue;
                        }
                        await channel.send(`/setrank ${cadetName} [SO] Police Cadet`);
                        messages.set(`new-${entry.messageId}`, { content: `/setrank ${cadetName} [SO] Police Cadet` });
                        posted += 1;
                    } else {
                        verified += 1;
                    }
                    if (entry.isSO !== true) {
                        entry.isSO = true;
                        cadetStateChanged = true;
                    }
                    continue;
                }

                if (entry.isSO !== true) continue;
                const exists = cadetName && [...messages.values()]
                    .some(message => isSetRankPost(message, cadetName));
                if (!exists) {
                    entry.isSO = false;
                    cadetStateChanged = true;
                    missing += 1;
                } else {
                    verified += 1;
                }
            }

            if (cadetStateChanged) writeInviteState(state);

            return interaction.editReply([
                `Normalized or created JSON files: **${normalizedFiles.join(', ') || 'none'}**.`,
                `Historical invite events imported: **${performanceSync.imported}**.`,
                `Alt records checked: **${altChecked}**.`,
                `Setrank posts verified: **${verified}**.`,
                `Setrank posts created: **${posted}**.`,
                `Setrank posts missing: **${missing}**.`,
                `Cadets with active CTO dates tracked: **${ctoTracked}**.`
            ].join('\n'));
        } catch (error) {
            console.error('Failed to run /update:', error);
            return interaction.editReply(`Update failed: ${error.message}`);
        }
    },

    normalizeRuntimeJsonFiles
};
