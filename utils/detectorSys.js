const fs = require('fs');
const path = require('path');
const {
    EmbedBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle
} = require('discord.js');

const {
    readState,
    writeState,
    isCadetClosed,
    ensureThreadActive
} = require('./cadetRecords');

const configPath = path.join(__dirname, '..', 'detector_config.json');

function readDetectorConfig() {
    if (!fs.existsSync(configPath)) return {};
    try {
        return JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch {
        return {};
    }
}

function writeDetectorConfig(config) {
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
}

function getGuildDetectorConfig(guildId) {
    const config = readDetectorConfig();
    return config[guildId] || { enabled: false, pollIntervalMinutes: 10, logChannelId: null };
}

function setGuildDetectorConfig(guildId, partial) {
    const config = readDetectorConfig();
    config[guildId] = {
        ...getGuildDetectorConfig(guildId),
        ...partial
    };
    writeDetectorConfig(config);
    return config[guildId];
}

function normalizeName(name) {
    return String(name || '').toLowerCase().replace(/\s+/g, '_').trim();
}

function extractPlayerId(obj) {
    const id =
        obj?.id ??
        obj?.player_id ??
        obj?.playerId ??
        obj?.user_id ??
        obj?.target_id ??
        obj?.account_id ??
        null;
    return id !== null && id !== undefined ? String(id) : null;
}

function formatDate() {
    const now = new Date();
    return `${String(now.getUTCDate()).padStart(2, '0')}.${String(now.getUTCMonth() + 1).padStart(2, '0')}.${now.getUTCFullYear()}`;
}

function buildRecordNotice({ coName, rank, personalNote }) {
    const now = new Date();
    const formattedDate = `${now.getUTCDate()}.${now.getUTCMonth() + 1}.${now.getUTCFullYear()}`;

    return [
        '```ansi',
        '\u001b[0;33mRecord Notice\u001b[0m',
        `\u001b[1mCO name:\u001b[0m ${coName}`,
        `\u001b[1mRank:\u001b[0m ${rank}`,
        `\u001b[1mDate:\u001b[0m ${formattedDate}`,
        '',
        '\u001b[1mPERSONAL:\u001b[0m',
        personalNote,
        '```'
    ].join('\n');
}

function buildFireNotice({ toName, reason }) {
    return [
        '```ansi',
        '\u001b[1;31mDisciplinary note\u001b[0m',
        `\u001b[1mCO name:\u001b[0m ${toName}`,
        '\u001b[1mRank:\u001b[0m Training Officer',
        `\u001b[1mDate:\u001b[0m ${formatDate()}`,
        '',
        '\u001b[1mStatement:\u001b[0m',
        'AUTOMATED: This employee has been removed from the ranks of the S.A. Police Department.',
        'The employee was \u001b[1;31mFired\u001b[0m and is no longer within the ranks of the S.A. Police Department.',
        '',
        '\u001b[1mPERSONAL:\u001b[0m',
        reason,
        '```'
    ].join('\n');
}

function buildResignNotice({ toName }) {
    return [
        '```ansi',
        '\u001b[1;31mDisciplinary note\u001b[0m',
        `\u001b[1mCO name:\u001b[0m ${toName}`,
        '\u001b[1mRank:\u001b[0m Training Officer',
        `\u001b[1mDate:\u001b[0m ${formatDate()}`,
        '',
        '\u001b[1mStatement:\u001b[0m',
        'AUTOMATED: This employee has been removed from the ranks of the S.A. Police Department.',
        'The employee has \u001b[1;31mResigned\u001b[0m and is no longer within the ranks of the S.A. Police Department.',
        '',
        '\u001b[1mPERSONAL:\u001b[0m',
        'The employee has chosen to resign from their position within the S.A. Police Department.',
        '```'
    ].join('\n');
}

/**
 * Fetches live faction members and returns:
 *  - byName: Map<normalizedName, memberObj>
 *  - byId:   Map<stringId, memberObj>
 */
async function fetchFactionMaps() {
    const token = process.env.IMRP_ACCESS_TOKEN;
    if (!token) throw new Error('IMRP_ACCESS_TOKEN is missing from .env');

    const response = await fetch('https://api.sa-mp.im/v2/faction/members', {
        method: 'GET',
        headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json'
        }
    });

    if (!response.ok) {
        throw new Error(`IMRP Members API error: ${response.status} ${response.statusText}`);
    }

    const rawJson = await response.json();
    const byName = new Map();
    const byId = new Map();

    function findMembers(obj) {
        if (!obj || typeof obj !== 'object') return;

        if (
            typeof obj.name === 'string' &&
            (obj.rank !== undefined || obj.last_seen_at !== undefined || obj.online !== undefined)
        ) {
            byName.set(normalizeName(obj.name), obj);
            const id = extractPlayerId(obj);
            if (id) byId.set(id, obj);
            return;
        }

        const values = Array.isArray(obj) ? obj : Object.values(obj);
        for (const val of values) {
            if (val && typeof val === 'object') findMembers(val);
        }
    }

    findMembers(rawJson);
    return { byName, byId };
}

/**
 * Queries /v2/faction/logs and handles nested rawJson.data shapes.
 */
async function fetchFactionLogs(type) {
    const token = process.env.IMRP_ACCESS_TOKEN;
    if (!token) return [];

    try {
        const url = type
            ? `https://api.sa-mp.im/v2/faction/logs?type=${encodeURIComponent(type)}&limit=100`
            : 'https://api.sa-mp.im/v2/faction/logs?limit=100';

        const response = await fetch(url, {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${token}`,
                Accept: 'application/json'
            }
        });

        if (!response.ok) {
            console.error(`[detector] Logs API (${type || 'ALL'}) error: ${response.status} ${response.statusText}`);
            return [];
        }

        const rawJson = await response.json();

        let logs = [];
        if (Array.isArray(rawJson)) logs = rawJson;
        else if (Array.isArray(rawJson?.data)) logs = rawJson.data;
        else if (Array.isArray(rawJson?.data?.logs)) logs = rawJson.data.logs;
        else if (Array.isArray(rawJson?.data?.items)) logs = rawJson.data.items;
        else if (Array.isArray(rawJson?.data?.data)) logs = rawJson.data.data;
        else if (Array.isArray(rawJson?.logs)) logs = rawJson.logs;
        else if (rawJson?.data && typeof rawJson.data === 'object') {
            const firstArray = Object.values(rawJson.data).find((v) => Array.isArray(v));
            if (firstArray) {
                logs = firstArray;
            } else {
                console.warn('[detector] Unknown rawJson.data shape. Keys:', Object.keys(rawJson.data));
            }
        }

        console.log(`[detector] Fetched ${logs.length} log(s) from /v2/faction/logs`);
        return logs;
    } catch (err) {
        console.error(`[detector] Failed to fetch faction logs (${type || 'ALL'}):`, err.message);
        return [];
    }
}

/**
 * Searches TYPE_UNINVITE logs using the IMRP API shape:
 * { id, type, created_at, message, details: { action, player_name, target_player_name } }
 */
async function findUninviterFromLogs(cadet) {
    const targetKey = normalizeName(cadet.name);
    const logs = await fetchFactionLogs('TYPE_UNINVITE');

    for (const log of logs) {
        const logType = String(log?.type || '').toUpperCase();
        const isUninvite =
            logType === 'TYPE_UNINVITE' ||
            logType === 'UNINVITE' ||
            String(log?.details?.action || '').toLowerCase() === 'member_uninvite';

        if (!isUninvite) continue;

        const targetName = log?.details?.target_player_name || '';
        const message = String(log?.message || '');
        const matchesDetails = targetName && normalizeName(targetName) === targetKey;
        const matchesMessage =
            message.toLowerCase().includes(targetKey.replace(/_/g, ' ')) ||
            message.toLowerCase().includes(targetKey);

        if (!matchesDetails && !matchesMessage) continue;

        return {
            by: log?.details?.player_name ? String(log.details.player_name) : null,
            at: log?.created_at || null,
            logId: log?.id !== undefined && log?.id !== null ? String(log.id) : null,
            message: message || `${targetName} has been uninvited by ${log?.details?.player_name || 'Unknown'}.`
        };
    }

    console.warn(`[detector] No TYPE_UNINVITE log matched "${cadet.name}" out of ${logs.length} log(s).`);
    return null;
}

/**
 * Builds the Missing Cadet embed + [Resigned] / [Fired] buttons.
 * Hides [Add PlayerID / Name] when a TYPE_UNINVITE log is already found.
 */
function buildMissingCadetPayload(cadet, { dryRun = false } = {}) {
    const displayName = cadet.name.replace(/_/g, ' ');
    const hasUninviteLog = Boolean(cadet.uninvitedBy || cadet.uninviteLogId);

    const lines = [
        `**${displayName}** was not found in the live faction roster API.`
    ];

    if (hasUninviteLog) {
        const logMsg = cadet.uninviteMessage || `${cadet.name} has been uninvited by ${cadet.uninvitedBy}.`;
        lines.push(`• **Found Log${cadet.uninviteLogId ? ` (#${cadet.uninviteLogId})` : ''}:** ${logMsg}`);
        if (cadet.uninviteDate) {
            const unix = Math.floor(new Date(cadet.uninviteDate).getTime() / 1000);
            if (!Number.isNaN(unix)) {
                lines.push(`• **Log Date:** <t:${unix}:F> (<t:${unix}:R>)`);
            }
        }
    } else {
        lines.push(
            cadet.playerId
                ? `• Stored Player ID: \`${cadet.playerId}\` *(no matching name change or uninvite log found)*`
                : '• Stored Player ID: `None` *(use the button below to link ID or Name)*'
        );
    }

    lines.push(
        `• Invited By: \`${cadet.invitedBy || 'Unknown'}\` on \`${cadet.date || 'N/A'}\``,
        '',
        'Please select the reason below to post the disciplinary note and archive the thread:'
    );

    const embed = new EmbedBuilder()
        .setTitle(
            dryRun
                ? `⚠️ [TEST] Missing Cadet Detected: ${displayName}`
                : `⚠️ Missing Cadet Detected: ${displayName}`
        )
        .setDescription(lines.join('\n'))
        .setColor(dryRun ? 0xf1c40f : 0xe74c3c)
        .setTimestamp();

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`detector_action:resigned:${cadet.messageId}${dryRun ? ':dry' : ''}`)
            .setLabel('Resigned')
            .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
            .setCustomId(`detector_action:fired:${cadet.messageId}${dryRun ? ':dry' : ''}`)
            .setLabel('Fired')
            .setStyle(ButtonStyle.Danger)
    );

    // Only show "Add PlayerID / Name" if no uninvite log was found AND no playerId is stored
    if (!hasUninviteLog && !cadet.playerId) {
        row.addComponents(
            new ButtonBuilder()
                .setCustomId(`detector_add_pid:${cadet.messageId}${dryRun ? ':dry' : ''}`)
                .setLabel('Add PlayerID / Name')
                .setStyle(ButtonStyle.Primary)
        );
    }

    return { embeds: [embed], components: [row] };
}

/**
 * One-time initial scan of all open cadets:
 * - Backfills missing playerIds for cadets currently in the faction
 * - For missing cadets: checks TYPE_UNINVITE logs and posts the alert embed + buttons to their forum thread
 */
async function runInitialLog(client) {
    const state = readState();
    const openCadets = Object.values(state.processed || {}).filter(
        (c) => c && typeof c.name === 'string' && !isCadetClosed(c)
    );

    if (openCadets.length === 0) {
        return { total: 0, matched: 0, backfilled: [], missing: [], alerted: 0 };
    }

    const { byName } = await fetchFactionMaps();
    const backfilled = [];
    const missing = [];
    let matched = 0;
    let alerted = 0;
    let stateChanged = false;

    for (const cadet of openCadets) {
        const key = normalizeName(cadet.name);
        const live = byName.get(key);

        if (!live) {
            missing.push(cadet);

            if (client && !cadet.detectorAlertSent && cadet.threadId) {
                const uninviteInfo = await findUninviterFromLogs(cadet);
                if (uninviteInfo) {
                    cadet.uninvitedBy = uninviteInfo.by;
                    cadet.uninviteDate = uninviteInfo.at;
                    cadet.uninviteLogId = uninviteInfo.logId;
                    cadet.uninviteMessage = uninviteInfo.message;
                    stateChanged = true;
                }

                try {
                    const thread = await client.channels.fetch(cadet.threadId);
                    if (thread?.isThread()) {
                        await ensureThreadActive(thread);
                        await thread.send(buildMissingCadetPayload(cadet));
                        cadet.detectorAlertSent = true;
                        alerted += 1;
                        stateChanged = true;
                    }
                } catch (err) {
                    console.error(`[detector] Failed to alert thread for ${cadet.name} during initiallog:`, err.message);
                }
            }
            continue;
        }

        matched += 1;
        const liveId = extractPlayerId(live);
        if (!cadet.playerId && liveId) {
            cadet.playerId = liveId;
            backfilled.push({ name: cadet.name, playerId: cadet.playerId });
            stateChanged = true;
        }
    }

    if (stateChanged) writeState(state);

    return { total: openCadets.length, matched, backfilled, missing, alerted };
}

/**
 * Runs a single roster diff check for a guild:
 * 1. Matches by name (backfills playerId if missing)
 * 2. If missing by name and playerId exists in live roster -> auto-renames cadet & thread with Record Notice
 * 3. If truly missing -> checks TYPE_UNINVITE logs for CO name, then posts forum embed
 */
async function runDetectorCheck(client, guildId, { onNameChange } = {}) {
    const cfg = getGuildDetectorConfig(guildId);
    if (!cfg.enabled) return;

    const state = readState();
    const openCadets = Object.values(state.processed || {}).filter(
        (c) => c && typeof c.name === 'string' && !isCadetClosed(c)
    );
    if (openCadets.length === 0) return;

    const { byName, byId } = await fetchFactionMaps();
    let stateChanged = false;

    for (const cadet of openCadets) {
        const key = normalizeName(cadet.name);
        const liveByName = byName.get(key);

        // 1. Found by name -> backfill playerId if missing
        if (liveByName) {
            const liveId = extractPlayerId(liveByName);
            if (!cadet.playerId && liveId) {
                cadet.playerId = liveId;
                stateChanged = true;
            }
            if (cadet.detectorAlertSent) {
                delete cadet.detectorAlertSent;
                stateChanged = true;
            }
            continue;
        }

        // 2. Check by playerId in live roster for a name change
        if (cadet.playerId && byId.has(String(cadet.playerId))) {
            const liveById = byId.get(String(cadet.playerId));
            const newName = liveById.name;

            if (newName && normalizeName(newName) !== key) {
                const oldName = cadet.name;
                cadet.name = newName;
                delete cadet.detectorAlertSent;
                stateChanged = true;

                if (typeof onNameChange === 'function') {
                    await onNameChange({ client, guildId, cadet, oldName, newName });
                } else if (cadet.threadId) {
                    try {
                        const thread = await client.channels.fetch(cadet.threadId);
                        if (thread?.isThread()) {
                            await ensureThreadActive(thread);
                            await thread.setName(`CADET | ${newName}`.slice(0, 100));
                            await thread.send({
                                content: buildRecordNotice({
                                    coName: 'Auto-Detector',
                                    rank: 'System',
                                    personalNote: `Cadet name changed from [${oldName}] to [${newName}] (verified via Player ID: ${cadet.playerId})`
                                })
                            });
                        }
                    } catch (err) {
                        console.error('[detector] Failed to rename thread:', err.message);
                    }
                }
                continue;
            }
        }

        // 3. Truly missing & not already alerted -> lookup TYPE_UNINVITE & send forum embed
        if (cadet.detectorAlertSent || !cadet.threadId) continue;

        const uninviteInfo = await findUninviterFromLogs(cadet);
        if (uninviteInfo) {
            cadet.uninvitedBy = uninviteInfo.by;
            cadet.uninviteDate = uninviteInfo.at;
            cadet.uninviteLogId = uninviteInfo.logId;
            cadet.uninviteMessage = uninviteInfo.message;
            stateChanged = true;
        }

        try {
            const thread = await client.channels.fetch(cadet.threadId);
            if (!thread?.isThread()) continue;

            await ensureThreadActive(thread);
            await thread.send(buildMissingCadetPayload(cadet));
            cadet.detectorAlertSent = true;
            stateChanged = true;
        } catch (err) {
            console.error(`[detector] Failed to alert thread for ${cadet.name}:`, err.message);
        }
    }

    if (stateChanged) writeState(state);
}

/**
 * Shared finalizer for Resigned / Fired actions (replaces /resign and /fire).
 */
async function finalizeCadetRemoval({ interaction, messageId, action, toName, reason, isDryRun }) {
    const label = action === 'fired' ? 'Fired' : 'Resigned';
    const notice = action === 'fired'
        ? buildFireNotice({ toName, reason })
        : buildResignNotice({ toName });

    if (isDryRun) {
        const replyFn = interaction.isModalSubmit()
            ? interaction.reply.bind(interaction)
            : interaction.update.bind(interaction);
        await replyFn({
            content: `**[TEST - Dry Run]** Would rename thread, archive it, and post:\n${notice}`,
            embeds: [],
            components: [],
            ephemeral: interaction.isModalSubmit()
        });
        return true;
    }

    const state = readState();
    const cadet = state.processed?.[messageId];
    if (!cadet) {
        await interaction.reply({
            content: 'Cadet record not found in `invite_logs.json`.',
            ephemeral: true
        });
        return true;
    }

    cadet.closed = true;
    cadet.status = label;
    cadet.closedBy = toName;
    cadet.closedAt = new Date().toISOString();
    writeState(state);

    // Log to configured detector log channel
    const cfg = getGuildDetectorConfig(interaction.guildId);
    if (cfg.logChannelId) {
        try {
            const logChannel = await interaction.client.channels.fetch(cfg.logChannelId);
            if (logChannel?.isTextBased()) {
                await logChannel.send({
                    embeds: [
                        new EmbedBuilder()
                            .setTitle(`Cadet ${label}: ${cadet.name.replace(/_/g, ' ')}`)
                            .setDescription(
                                `**CO Name (API/Log):** ${toName}\n**Clicked by:** <@${interaction.user.id}>${action === 'fired' ? `\n**Reason:** ${reason}` : ''}`
                            )
                            .setColor(action === 'fired' ? 0xe74c3c : 0x95a5a6)
                            .setTimestamp()
                    ]
                });
            }
        } catch (err) {
            console.error('[detector] Failed to write log channel:', err.message);
        }
    }

    // Replace detector embed with exact ANSI disciplinary note
    if (interaction.isModalSubmit() && interaction.message) {
        await interaction.message.edit({
            content: notice,
            embeds: [],
            components: []
        });
        await interaction.reply({
            content: `Successfully posted a firing notice for **${cadet.name}**.`,
            ephemeral: true
        });
    } else {
        await interaction.update({
            content: notice,
            embeds: [],
            components: []
        });
    }

    // Rename & archive thread
    if (interaction.channel?.isThread()) {
        await ensureThreadActive(interaction.channel);
        const prefix = action === 'fired' ? 'FIRED' : 'RESIGNED';
        await interaction.channel.setName(`${prefix} | ${cadet.name}`.slice(0, 100));
        await interaction.channel.setArchived(true, `Cadet ${label} (${toName})`);
    }

    return true;
}

/**
 * Handles [Resigned] / [Fired] button clicks and the [Fired] reason modal.
 */
async function handleDetectorButton(interaction) {
    if (interaction.isButton() && interaction.customId.startsWith('detector_action:')) {
        const [, action, messageId, mode] = interaction.customId.split(':');
        const isDryRun = mode === 'dry';

        const state = readState();
        const cadet = state.processed?.[messageId];

        // Prefer verified CO name from TYPE_UNINVITE log, else live check, else clicker's display name
        let coName = cadet?.uninvitedBy || null;
        if (!coName && cadet && !isDryRun) {
            const uninviteInfo = await findUninviterFromLogs(cadet);
            if (uninviteInfo?.by) coName = uninviteInfo.by;
        }
        const fallbackCoName = coName || interaction.member?.displayName || interaction.user.username;

        // Resigned: finalize immediately
        if (action === 'resigned') {
            return finalizeCadetRemoval({
                interaction,
                messageId,
                action: 'resigned',
                toName: fallbackCoName,
                isDryRun
            });
        }

        // Fired: open modal pre-filled with CO name from API log + required reason
        const modal = new ModalBuilder()
            .setCustomId(`detector_fire_modal:${messageId}${isDryRun ? ':dry' : ''}`)
            .setTitle('Fire Cadet — Disciplinary Note');

        const coInput = new TextInputBuilder()
            .setCustomId('co_name_input')
            .setLabel('CO Name (from API Log if found)')
            .setStyle(TextInputStyle.Short)
            .setValue(fallbackCoName.slice(0, 100))
            .setRequired(true);

        const reasonInput = new TextInputBuilder()
            .setCustomId('fire_reason_input')
            .setLabel('Reason for firing')
            .setStyle(TextInputStyle.Paragraph)
            .setPlaceholder('Enter the personal reason for the firing...')
            .setRequired(true);

        modal.addComponents(
            new ActionRowBuilder().addComponents(coInput),
            new ActionRowBuilder().addComponents(reasonInput)
        );
        await interaction.showModal(modal);
        return true;
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith('detector_fire_modal:')) {
        const [, messageId, mode] = interaction.customId.split(':');
        const isDryRun = mode === 'dry';
        const toName = interaction.fields.getTextInputValue('co_name_input').trim();
        const reason = interaction.fields.getTextInputValue('fire_reason_input').trim();

        return finalizeCadetRemoval({
            interaction,
            messageId,
            action: 'fired',
            toName,
            reason,
            isDryRun
        });
    }

    return false;
}

/**
 * Handles [Add PlayerID / Name] fallback button clicks and modal submissions.
 */
async function handleDetectorPlayerIdInteraction(interaction, { onNameChange } = {}) {
    if (interaction.isButton() && interaction.customId.startsWith('detector_add_pid:')) {
        const [, messageId, mode] = interaction.customId.split(':');

        const modal = new ModalBuilder()
            .setCustomId(`detector_pid_modal:${messageId}${mode === 'dry' ? ':dry' : ''}`)
            .setTitle('Link Player ID or Name');

        const input = new TextInputBuilder()
            .setCustomId('player_lookup_input')
            .setLabel('IMRP Player ID or Current Name')
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('e.g. 12345 or Niko_Gotti')
            .setRequired(true);

        modal.addComponents(new ActionRowBuilder().addComponents(input));
        await interaction.showModal(modal);
        return true;
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith('detector_pid_modal:')) {
        const [, messageId, mode] = interaction.customId.split(':');
        const isDryRun = mode === 'dry';
        const rawInput = interaction.fields.getTextInputValue('player_lookup_input').trim();
        const isNumericId = /^\d+$/.test(rawInput);

        await interaction.deferReply({ ephemeral: true });

        try {
            const { byName, byId } = await fetchFactionMaps();
            const live = isNumericId ? byId.get(rawInput) : byName.get(normalizeName(rawInput));

            if (isDryRun) {
                if (live) {
                    const resolvedId = extractPlayerId(live);
                    return interaction.editReply({
                        content: `✅ **[TEST]** API matched \`${rawInput}\` → **${live.name}** (ID: \`${resolvedId || 'Unknown'}\`). Dry run — no changes saved.`
                    });
                }
                return interaction.editReply({
                    content: `⚠️ **[TEST]** No live faction member matched \`${rawInput}\`.`
                });
            }

            const state = readState();
            const cadet = state.processed?.[messageId];
            if (!cadet) {
                return interaction.editReply({ content: 'Cadet record not found in `invite_logs.json`.' });
            }

            if (live) {
                const resolvedId = extractPlayerId(live);
                const oldName = cadet.name;
                const newName = live.name;

                if (resolvedId) cadet.playerId = resolvedId;
                delete cadet.detectorAlertSent;

                let nameChanged = false;
                if (newName && normalizeName(newName) !== normalizeName(oldName)) {
                    cadet.name = newName;
                    nameChanged = true;
                }

                writeState(state);

                if (nameChanged) {
                    if (typeof onNameChange === 'function') {
                        await onNameChange({
                            client: interaction.client,
                            guildId: interaction.guildId,
                            cadet,
                            oldName,
                            newName
                        });
                    } else if (cadet.threadId) {
                        try {
                            const thread = await interaction.client.channels.fetch(cadet.threadId);
                            if (thread?.isThread()) {
                                await ensureThreadActive(thread);
                                await thread.setName(`CADET | ${newName}`.slice(0, 100));
                                await thread.send({
                                    content: buildRecordNotice({
                                        coName: interaction.member?.displayName || interaction.user.username,
                                        rank: 'Training Officer',
                                        personalNote: `Cadet name changed from [${oldName}] to [${newName}] (verified via Player ID: ${cadet.playerId || 'N/A'})`
                                    })
                                });
                            }
                        } catch (err) {
                            console.error('[detector] Failed to rename thread:', err.message);
                        }
                    }
                }

                if (interaction.message) {
                    await interaction.message.edit({
                        content: nameChanged
                            ? `✅ Linked via API: **${oldName}** → **${newName}** (Player ID: \`${cadet.playerId || 'N/A'}\`). Alert resolved.`
                            : `✅ Linked via API: **${cadet.name.replace(/_/g, ' ')}** (Player ID: \`${cadet.playerId || 'N/A'}\`). Alert resolved.`,
                        embeds: [],
                        components: []
                    });
                }

                return interaction.editReply({
                    content: nameChanged
                        ? `✅ Matched **${oldName}** → **${newName}** (ID: \`${cadet.playerId || 'N/A'}\`) and saved to \`invite_logs.json\`.`
                        : `✅ Matched **${cadet.name}** (ID: \`${cadet.playerId || 'N/A'}\`) and saved to \`invite_logs.json\`.`
                });
            }

            if (isNumericId) {
                cadet.playerId = rawInput;
                writeState(state);

                if (interaction.message) {
                    await interaction.message.edit(buildMissingCadetPayload(cadet));
                }

                return interaction.editReply({
                    content: `⚠️ Player ID \`${rawInput}\` was not found in the live faction API, but it has been saved to **${cadet.name.replace(/_/g, ' ')}** for future polls.`
                });
            }

            return interaction.editReply({
                content: `❌ Could not find a faction member matching **${rawInput}** in the live API.`
            });
        } catch (err) {
            console.error('[detector] Player lookup modal error:', err);
            return interaction.editReply({ content: `❌ API lookup failed: ${err.message}` });
        }
    }

    return false;
}

const activeTimers = new Map();

/**
 * Returns milliseconds until the next clock-aligned boundary for `intervalMinutes`.
 * e.g. 60 -> next :00 | 30 -> next :00 or :30 | 15 -> next :00, :15, :30, :45
 */
function getMsUntilNextBoundary(intervalMinutes) {
    const intervalMs = Math.max(1, Number(intervalMinutes) || 10) * 60 * 1000;
    const now = Date.now();
    const nextBoundary = Math.ceil(now / intervalMs) * intervalMs;
    const delay = nextBoundary - now;
    // Avoid firing twice in the same millisecond
    return delay < 1000 ? intervalMs : delay;
}

function startGuildPoller(client, guildId, options = {}) {
    stopGuildPoller(guildId);
    const cfg = getGuildDetectorConfig(guildId);
    if (!cfg.enabled) return;

    const intervalMinutes = Math.max(1, Number(cfg.pollIntervalMinutes) || 10);

    const scheduleNext = () => {
        const delayMs = getMsUntilNextBoundary(intervalMinutes);
        const timer = setTimeout(async () => {
            try {
                await runDetectorCheck(client, guildId, options);
            } catch (err) {
                console.error(`[detector] Poll error for guild ${guildId}:`, err.message);
            } finally {
                // Only reschedule if still enabled
                if (getGuildDetectorConfig(guildId).enabled) {
                    scheduleNext();
                }
            }
        }, delayMs);

        activeTimers.set(guildId, timer);
    };

    scheduleNext();
}

function stopGuildPoller(guildId) {
    const existing = activeTimers.get(guildId);
    if (existing) {
        clearTimeout(existing);
        activeTimers.delete(guildId);
    }
}


module.exports = {
    getGuildDetectorConfig,
    setGuildDetectorConfig,
    buildMissingCadetPayload,
    runDetectorCheck,
    runInitialLog,
    handleDetectorButton,
    handleDetectorPlayerIdInteraction,
    startGuildPoller,
    stopGuildPoller
};
