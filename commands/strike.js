const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ContainerBuilder,
    EmbedBuilder,
    MessageFlags,
    ModalBuilder,
    SeparatorBuilder,
    SlashCommandBuilder,
    TextDisplayBuilder,
    TextInputBuilder,
    TextInputStyle
} = require('discord.js');
const {
    getCommandRoles,
    getTrainingOfficerRoleIds
} = require('../utils/guildConfig');
const {
    ensureThreadActive,
    findCadetEntry,
    isCadetClosed,
    readState
} = require('../utils/cadetRecords');
const {
    REQUIRED_STRIKE_APPROVALS,
    STRIKE_TYPES,
    addStrike,
    clearStrikes,
    findStrike,
    getStrikeSummary,
    getStrikeTypeName,
    getStrikes,
    isStrikeActive,
    recordStrikeDenial,
    recordStrikeApproval,
    removeStrike,
    readStrikeData,
    setStrikeApprovalRequestStatus
} = require('../utils/strikeSys');

const commandRolesType = 'training_officer';
const visibleStrikeLimit = 5;
const strikeRosterPageSize = 10;

function hasStrikeAccess(interaction) {
    return getCommandRoles(interaction.guildId, commandRolesType)
        .some(roleId => interaction.member?.roles?.cache?.has(roleId));
}

function hasTrainingOfficerRole(interaction, roleIds) {
    return roleIds.some(roleId => interaction.member?.roles?.cache?.has(roleId));
}

function getCommandRunnerName(interaction) {
    const name = interaction.member?.displayName
        || interaction.user.globalName
        || interaction.user.username;
    return String(name).replace(/[\r\n]+/g, ' ').trim() || interaction.user.username;
}

function formatDate() {
    const now = new Date();
    return `${String(now.getUTCDate()).padStart(2, '0')}.${String(now.getUTCMonth() + 1).padStart(2, '0')}.${now.getUTCFullYear()}`;
}

function createClearButtons(guildId, requesterId, threadId) {
    const buttonId = `strike:c:${guildId}:${requesterId}:${threadId}`;
    return [
        new ButtonBuilder()
            .setCustomId(`${buttonId}:y`)
            .setLabel('Clear strikes')
            .setStyle(ButtonStyle.Danger),
        new ButtonBuilder()
            .setCustomId(`${buttonId}:n`)
            .setLabel('Cancel')
            .setStyle(ButtonStyle.Secondary)
    ];
}

function createShareButton(requesterId) {
    return new ButtonBuilder()
        .setCustomId(`strike:share:${requesterId}`)
        .setLabel('Share')
        .setStyle(ButtonStyle.Secondary);
}

async function getCadetThread(client, guildId, cadetName) {
    const entry = findCadetEntry(readState(), cadetName.trim());
    if (!entry?.threadId) {
        throw new Error(`No cadet thread was found for "${cadetName}".`);
    }

    const thread = await client.channels.fetch(entry.threadId);
    if (!thread?.isThread() || thread.guildId !== guildId) {
        throw new Error(`The cadet record for "${cadetName}" does not point to a valid thread in this server.`);
    }

    return { entry, thread };
}

async function getThreadById(client, guildId, threadId) {
    const thread = await client.channels.fetch(threadId);
    if (!thread?.isThread() || thread.guildId !== guildId) {
        throw new Error('The cadet thread is no longer available in this server.');
    }

    return thread;
}

function createApprovalButton(guildId, strikeId) {
    return new ButtonBuilder()
        .setCustomId(`strike:approve:${guildId}:${strikeId}`)
        .setLabel('Approve')
        .setStyle(ButtonStyle.Success);
}

function createDenialButton(guildId, strikeId) {
    return new ButtonBuilder()
        .setCustomId(`strike:deny:${guildId}:${strikeId}`)
        .setLabel('Deny')
        .setStyle(ButtonStyle.Danger);
}

function createApprovalModal(guildId, strikeId, messageId) {
    return new ModalBuilder()
        .setCustomId(`strike:approve-modal:${guildId}:${strikeId}:${messageId}`)
        .setTitle('Approve Strike')
        .addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('approval_reason')
                    .setLabel('Reason (optional)')
                    .setStyle(TextInputStyle.Paragraph)
                    .setRequired(false)
                    .setMaxLength(900)
            )
        );
}

function createDenialModal(guildId, strikeId, messageId) {
    return new ModalBuilder()
        .setCustomId(`strike:deny-modal:${guildId}:${strikeId}:${messageId}`)
        .setTitle('Deny Strike')
        .addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('denial_reason')
                    .setLabel('Reason for denial')
                    .setStyle(TextInputStyle.Paragraph)
                    .setRequired(true)
                    .setMaxLength(900)
            )
        );
}

function createApprovalActionRow(guildId, strikeId) {
    return new ActionRowBuilder().addComponents(
        createApprovalButton(guildId, strikeId),
        createDenialButton(guildId, strikeId)
    );
}

function formatDiscordTimestamp(value) {
    const timestamp = new Date(value).getTime();
    return Number.isNaN(timestamp)
        ? 'Unknown date'
        : `<t:${Math.floor(timestamp / 1000)}:F>`;
}

async function postCadetNotice(thread, content, replyToMessageId) {
    const wasArchived = thread.archived === true;
    if (wasArchived) {
        await ensureThreadActive(thread);
    }

    let sendError = null;
    try {
        const messageOptions = {
            content,
            allowedMentions: { parse: [] }
        };
        if (replyToMessageId) {
            messageOptions.reply = { messageReference: replyToMessageId };
        }
        await thread.send(messageOptions);
    } catch (error) {
        sendError = error;
    }

    let archiveError = null;
    if (wasArchived) {
        try {
            await thread.setArchived(true);
        } catch (error) {
            archiveError = error;
        }
    }

    if (sendError) {
        const archiveMessage = archiveError
            ? ` The thread also could not be re-archived: ${archiveError.message}`
            : '';
        throw new Error(`Could not post the record notice: ${sendError.message}.${archiveMessage}`);
    }
    if (archiveError) {
        const error = new Error(`The notice was posted, but the thread could not be re-archived: ${archiveError.message}`);
        error.noticePosted = true;
        throw error;
    }
}

async function postNoticeWithWarning(thread, content, action, replyToMessageId) {
    try {
        await postCadetNotice(thread, content, replyToMessageId);
        return '';
    } catch (error) {
        console.error(`[Strike] ${action} notice failed:`, error);
        if (error.noticePosted) {
            return `\n\nWarning: ${error.message}`;
        }
        return `\n\nWarning: ${action} was saved, but its cadet-thread notice failed: ${error.message}`;
    }
}

async function postDecisionNotice(
    client,
    guildId,
    cadetName,
    content,
    action,
    requestThreadId,
    requestMessageId
) {
    try {
        const thread = requestThreadId
            ? await getThreadById(client, guildId, requestThreadId)
            : (await getCadetThread(client, guildId, cadetName)).thread;
        return await postNoticeWithWarning(thread, content, action, requestMessageId);
    } catch (error) {
        console.error(`[Strike] ${action} notice failed:`, error);
        return `\n\nWarning: the decision was saved, but its cadet-thread notice failed: ${error.message}`;
    }
}

async function updateApprovalRequestMessage(client, guildId, channelId, messageId, cadetName, strike) {
    const channel = await client.channels.fetch(channelId);
    if (!channel
        || channel.guildId !== guildId
        || typeof channel.messages?.fetch !== 'function') {
        throw new Error('The approval request message is no longer available.');
    }

    const message = await channel.messages.fetch(messageId);
    const pending = strike.approval?.status === 'pending';
    const outcome = strike.approval?.status === 'approved'
        ? 'approved'
        : strike.approval?.status === 'denied'
            ? 'rejected'
            : null;
    const currentContent = message.content || '';
    const resultLineStart = '\n\nStrike voting has successfully ended (';
    const previousResultIndex = currentContent.indexOf(resultLineStart);
    const baseContent = previousResultIndex === -1
        ? currentContent
        : currentContent.slice(0, previousResultIndex);
    await message.edit({
        content: outcome
            ? `${baseContent}\n\nStrike voting has successfully ended (${outcome}).`
            : currentContent,
        embeds: [buildStrikeDetailsEmbed(cadetName, strike)],
        components: pending
            ? [createApprovalActionRow(guildId, strike.id)]
            : [],
        allowedMentions: { parse: [] }
    });
}

async function postApprovedStrikeNotices(
    client,
    guildId,
    cadetName,
    strike,
    requestThreadId,
    requestMessageId
) {
    try {
        const thread = requestThreadId
            ? await getThreadById(client, guildId, requestThreadId)
            : (await getCadetThread(client, guildId, cadetName)).thread;
        let warning = await postNoticeWithWarning(
            thread,
            buildStrikeNotice({
                action: `Issued ${getStrikeTypeName(strike.type)} strike`,
                coName: strike.issuedByName || `<@${strike.issuedById}>`,
                strikes: [strike]
            }),
            'Strike approval',
            requestMessageId
        );
        const displayCadetName = findCadetEntry(readState(), cadetName)?.name || cadetName;
        const summary = getStrikeSummary(guildId, displayCadetName);
        if (summary.weightedTotal >= 5) {
            warning += await postNoticeWithWarning(
                thread,
                `Warning! Cadet ${displayCadetName} has reached 5 weighted strikes!\n` +
                `Current weighted total: ${summary.weightedTotal}. Please advise on further action.`,
                'Threshold'
            );
        }
        return warning;
    } catch (error) {
        console.error('[Strike] Failed to post approved strike notice:', error);
        return `\n\nWarning: the strike was approved, but its cadet-thread notice failed: ${error.message}`;
    }
}

function buildStrikeNotice({ action, coName, strikes, additionalLines = [] }) {
    let statement;
    if (action.startsWith('Issued')) {
        statement = [
            'AUTOMATED: This employee has been performing below what is expected.',
            'The employee has been noted negatively and must devote more time on training and maintaining their skills.',
            '',
            'The employee is considered below average!',
            'Continuous bad conduct ratings will result in a dishonorable discharge from the force!'
        ];
    } else if (action.startsWith('Denied')) {
        statement = [
            `This proposed strike was denied by ${REQUIRED_STRIKE_APPROVALS} Training Officers.`,
            'It will not count toward the cadet\'s active strike total.'
        ];
    } else {
        statement = [
            'AUTOMATED: This employee\'s strike record has been updated.',
            'The action taken is recorded below.'
        ];
    }
    const personal = [action];

    if (strikes.length === 1) {
        personal.push(
            `Strike type: ${getStrikeTypeName(strikes[0].type)} (${strikes[0].type})`,
            `Reason: ${strikes[0].reason}`,
            `Strike ID: ${strikes[0].id}`
        );
    } else {
        personal.push(`Strikes affected: ${strikes.length}`);
        personal.push(...strikes.slice(-10).reverse().map(strike =>
            `- ${getStrikeTypeName(strike.type)} strike (${strike.id})`
        ));
        if (strikes.length > 10) {
            personal.push(`- ${strikes.length - 10} older strike(s) not shown`);
        }
    }
    personal.push(...additionalLines);

    const lines = [
        '```ansi',
        '\u001b[38;2;222;64;64mDisciplinary note\u001b[0m',
        `\u001b[7;2mCO name:\u001b[0m ${coName}`,
        '\u001b[1mRank:\u001b[0m Training Officer',
        `\u001b[1mDate:\u001b[0m ${formatDate()}`,
        '',
        '\u001b[1mStatement:\u001b[0m',
        ...statement,
        '',
        '\u001b[1mPERSONAL:\u001b[0m',
        ...personal,
        '```'
    ];

    return lines.join('\n');
}

function buildStrikeEmbed(cadetName, strikes, summary) {
    const activeStrikes = strikes.filter(isStrikeActive);
    const embed = new EmbedBuilder()
        .setColor(0xde4040)
        .setTitle(`Strike record: ${cadetName}`)
        .setDescription([
            `**Normal:** ${summary.normal}  |  **Major:** ${summary.major}  |  **Critical:** ${summary.critical}`,
            `**Total strikes:** ${summary.total}  |  **Weighted total:** ${summary.weightedTotal}`
        ].join('\n'));

    if (activeStrikes.length === 0) {
        return embed.setDescription(`No active strikes recorded for **${cadetName}**.`);
    }

    const latestStrikes = activeStrikes.slice(-visibleStrikeLimit).reverse();
    const remaining = activeStrikes.length - latestStrikes.length;
    for (const strike of latestStrikes) {
        const timestamp = new Date(strike.createdAt).getTime();
        const date = Number.isNaN(timestamp)
            ? 'Unknown date'
            : `<t:${Math.floor(timestamp / 1000)}:d>`;
        embed.addFields({
            name: `${getStrikeTypeName(strike.type)} strike (${strike.type}) | ${date}`,
            value: [
                `**Reason:** ${strike.reason.slice(0, 800)}`,
                `**Issued by:** <@${strike.issuedById}>`,
                `**Strike ID:** \`${strike.id}\``
            ].join('\n')
        });
    }

    if (remaining > 0) {
        embed.setFooter({ text: `Showing ${latestStrikes.length} most recent; ${remaining} older strike(s) not shown.` });
    }

    return embed;
}

function buildStrikeDetailsEmbed(cadetName, strike) {
    const approval = strike.approval;
    const approvers = Array.isArray(approval?.approvers) ? approval.approvers : [];
    const denialVotes = Array.isArray(approval?.denialVotes) ? approval.denialVotes : [];
    const approvalStatus = !approval
        ? 'Legacy strike; approval tracking was not enabled when it was issued.'
        : approval.status === 'denied'
            ? `Denied (${denialVotes.length || 1}/${approval.required})`
            : approval.status === 'approved'
                ? `Approved (${approvers.length}/${approval.required})`
                : `Pending — approvals: ${approvers.length}/${approval.required}; denials: ${denialVotes.length}/${approval.required}`;
    const approvalRequestStatus = approval?.requestStatus === 'sent'
        ? 'Request posted'
        : approval?.requestStatus === 'failed'
            ? 'Request failed to post'
            : approval
                ? 'Not confirmed'
                : 'Not tracked';
    const fields = [
        { name: 'Type', value: `${getStrikeTypeName(strike.type)} (${strike.type})`, inline: true },
        { name: 'Issued', value: formatDiscordTimestamp(strike.createdAt), inline: true },
        { name: 'Issued by', value: `<@${strike.issuedById}>`, inline: true },
        { name: 'Reason', value: strike.reason },
        { name: 'Approval status', value: approvalStatus, inline: true },
        { name: 'Request status', value: approvalRequestStatus, inline: true }
    ];

    if (approval?.status === 'approved' || approval?.status === 'denied') {
        const outcome = approval.status === 'approved' ? 'approved' : 'rejected';
        fields.push({
            name: 'Voting result',
            value: `Strike voting has successfully ended (${outcome}).`
        });
    }

    if (approvers.length === 0) {
        fields.push({ name: 'Approvals', value: 'No approvals recorded.' });
    } else {
        approvers.forEach((approver, index) => {
            fields.push({
                name: `Approval ${index + 1}`,
                value: [
                    `<@${approver.userId}> — ${formatDiscordTimestamp(approver.approvedAt)}`,
                    approver.reason ? `Reason: ${approver.reason}` : 'No reason provided.'
                ].join('\n')
            });
        });
    }

    if (denialVotes.length > 0) {
        denialVotes.forEach((vote, index) => {
            fields.push({
                name: `Denial ${index + 1}`,
                value: [
                    `<@${vote.userId}> — ${formatDiscordTimestamp(vote.deniedAt)}`,
                    `Reason: ${vote.reason}`
                ].join('\n')
            });
        });
    } else if (approval?.status === 'denied') {
        fields.push({
            name: 'Denied by',
            value: `<@${approval.deniedById}> — ${formatDiscordTimestamp(approval.deniedAt)}`
        });
        fields.push({ name: 'Denial reason', value: approval.denialReason });
    }

    return new EmbedBuilder()
        .setColor(0xde4040)
        .setTitle(`Strike details: ${cadetName}`)
        .setDescription(`**Strike ID:** \`${strike.id}\``)
        .addFields(fields);
}

function getStrikeRoster(guildId) {
    const cadets = readStrikeData().guilds[guildId] || {};
    const state = readState();

    return Object.entries(cadets)
        .map(([cadetKey, strikes]) => {
            const activeStrikes = strikes.filter(isStrikeActive);
            if (activeStrikes.length === 0) {
                return null;
            }

            const summary = {
                normal: 0,
                major: 0,
                critical: 0,
                total: 0,
                weightedTotal: 0
            };
            for (const strike of activeStrikes) {
                summary[getStrikeTypeName(strike.type)] += 1;
                summary.total += 1;
                summary.weightedTotal += strike.type;
            }

            const cadetEntry = findCadetEntry(state, cadetKey);
            return {
                name: cadetEntry?.name || cadetKey,
                summary,
                representativeStrikeId: activeStrikes[0].id
            };
        })
        .filter(Boolean)
        .sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }));
}

function buildStrikeRosterContainer(guildId, requesterId, requestedPage = 0) {
    const roster = getStrikeRoster(guildId);
    const pageCount = Math.max(1, Math.ceil(roster.length / strikeRosterPageSize));
    const page = Math.max(0, Math.min(requestedPage, pageCount - 1));
    const pageEntries = roster.slice(
        page * strikeRosterPageSize,
        (page + 1) * strikeRosterPageSize
    );
    const activeStrikeCount = roster.reduce((count, cadet) => count + cadet.summary.total, 0);
    const container = new ContainerBuilder()
        .setAccentColor(0xde4040)
        .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
                `# Cadets With Active Strikes\nCadets: **${roster.length}** | Active strikes: **${activeStrikeCount}**` +
                (pageCount > 1 ? ` | Page **${page + 1}/${pageCount}**` : '')
            )
        )
        .addSeparatorComponents(new SeparatorBuilder().setDivider(true));

    if (pageEntries.length === 0) {
        container.addTextDisplayComponents(
            new TextDisplayBuilder().setContent('No cadets currently have active strikes.')
        );
    } else {
        for (let index = 0; index < pageEntries.length; index += 5) {
            const row = new ActionRowBuilder();
            for (const cadet of pageEntries.slice(index, index + 5)) {
                row.addComponents(
                    new ButtonBuilder()
                        .setCustomId(`strike:history:${requesterId}:${cadet.representativeStrikeId}`)
                        .setLabel(`${cadet.name} | Weight ${cadet.summary.weightedTotal}`.slice(0, 80))
                        .setStyle(ButtonStyle.Secondary)
                );
            }
            container.addActionRowComponents(row);
        }
    }

    if (pageCount > 1) {
        container.addActionRowComponents(
            new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId(`strike:roster-page:${requesterId}:${page - 1}`)
                    .setLabel('Previous')
                    .setStyle(ButtonStyle.Secondary)
                    .setDisabled(page === 0),
                new ButtonBuilder()
                    .setCustomId(`strike:roster-page:${requesterId}:${page + 1}`)
                    .setLabel('Next')
                    .setStyle(ButtonStyle.Secondary)
                    .setDisabled(page === pageCount - 1)
            )
        );
    }

    return { container, page };
}

async function postApprovalRequest(thread, roleIds, guildId, cadetName, strike) {
    const content = [
        roleIds[0] ? `<@&${roleIds[0]}>` : '',
        `A strike for **${cadetName}** needs ${REQUIRED_STRIKE_APPROVALS} different Training Officer votes to approve or deny it.`,
        'Each denial vote requires its own reason.',
        'Training Officers may change their vote while this request is pending.'
    ].join('\n');

    const wasArchived = thread.archived === true;
    let message;
    let warning = '';
    try {
        if (wasArchived) {
            await ensureThreadActive(thread);
        }
        message = await thread.send({
            content,
            embeds: [buildStrikeDetailsEmbed(cadetName, strike)],
            components: [createApprovalActionRow(guildId, strike.id)],
            allowedMentions: { roles: roleIds.slice(0, 1) }
        });
    } catch (error) {
        console.error('[Strike] Failed to post approval request:', error);
        try {
            setStrikeApprovalRequestStatus(guildId, strike.id, 'failed');
        } catch (statusError) {
            console.error('[Strike] Failed to save approval request failure status:', statusError);
        }
        warning = `\n\nWarning: the strike was saved, but its approval request could not be posted: ${error.message}`;
    }

    if (message) {
        try {
            if (!setStrikeApprovalRequestStatus(guildId, strike.id, 'sent')) {
                throw new Error('The strike record was not found while updating its approval request status.');
            }
            const latestStrike = findStrike(guildId, strike.id)?.strike;
            if (!latestStrike) {
                throw new Error('The strike record was not found while refreshing its approval request.');
            }
            await message.edit({
                embeds: [buildStrikeDetailsEmbed(cadetName, latestStrike)],
                allowedMentions: { parse: [] }
            });
        } catch (error) {
            console.error('[Strike] Failed to save or refresh approval request status:', error);
            warning += `\n\nWarning: the approval request was posted, but its status could not be refreshed: ${error.message}`;
        }
    }

    if (wasArchived) {
        try {
            await thread.setArchived(true);
        } catch (error) {
            console.error('[Strike] Failed to restore cadet thread archive state:', error);
            warning += `\n\nWarning: the request was posted, but the cadet thread could not be re-archived: ${error.message}`;
        }
    }

    return warning;
}

function replyWithPanel(interaction, content, buttons) {
    const response = {
        content,
        components: buttons?.length
            ? [new ActionRowBuilder().addComponents(buttons)]
            : []
    };

    return interaction.deferred || interaction.replied
        ? interaction.editReply(response)
        : interaction.reply({ ...response, ephemeral: true });
}

function replyWithEmbed(interaction, embed, buttons = []) {
    const response = {
        embeds: [embed],
        components: buttons.length
            ? [new ActionRowBuilder().addComponents(buttons)]
            : []
    };
    return interaction.deferred || interaction.replied
        ? interaction.editReply(response)
        : interaction.reply({ ...response, ephemeral: true });
}

async function handleShareButton(interaction, requesterId) {
    if (interaction.user.id !== requesterId) {
        return interaction.reply({
            content: 'Only the staff member who requested this strike record can share it.',
            ephemeral: true
        });
    }

    if (!hasStrikeAccess(interaction)) {
        return interaction.reply({
            content: 'You no longer have permission to share strike records.',
            ephemeral: true
        });
    }

    const embed = interaction.message?.embeds?.[0];
    if (!embed) {
        return interaction.reply({
            content: 'This strike list is no longer available. Run `/strike list` again.',
            ephemeral: true
        });
    }

    const channel = interaction.channel;
    if (typeof channel?.isTextBased !== 'function'
        || !channel.isTextBased()
        || typeof channel.send !== 'function') {
        return interaction.reply({
            content: 'This channel cannot receive a shared strike list.',
            ephemeral: true
        });
    }

    try {
        await interaction.deferUpdate();
    } catch (error) {
        console.error('[Strike] Failed to acknowledge share button:', error);
        return;
    }

    let shared = false;
    try {
        await channel.send({
            embeds: [embed.toJSON()],
            allowedMentions: { parse: [] }
        });
        shared = true;
        await interaction.editReply({
            content: `Strike list shared in <#${channel.id}>.`,
            components: []
        });
    } catch (error) {
        console.error('[Strike] Failed to share strike list:', error);
        const content = shared
            ? `The strike list was shared, but the private Share button could not be updated: ${error.message}`
            : `Could not share the strike list: ${error.message}`;
        try {
            await interaction.followUp({ content, ephemeral: true });
        } catch (followUpError) {
            console.error('[Strike] Failed to report share result:', followUpError);
        }
    }
}

async function handleStrikeRosterPageButton(interaction, requesterId, requestedPage) {
    if (interaction.user.id !== requesterId || !hasStrikeAccess(interaction)) {
        return interaction.reply({
            content: 'You do not have permission to change this strike roster.',
            ephemeral: true
        });
    }

    const page = Number(requestedPage);
    if (!Number.isInteger(page) || page < 0) {
        return interaction.reply({
            content: 'This strike roster page is invalid. Run `/strike roster` again.',
            ephemeral: true
        });
    }

    try {
        await interaction.deferUpdate();
    } catch (error) {
        console.error('[Strike] Failed to acknowledge roster page button:', error);
        return;
    }

    try {
        const { container } = buildStrikeRosterContainer(interaction.guildId, requesterId, page);
        return interaction.editReply({
            components: [container],
            flags: MessageFlags.IsComponentsV2
        });
    } catch (error) {
        console.error('[Strike] Failed to update strike roster page:', error);
        return interaction.editReply({
            components: [
                new ContainerBuilder()
                    .setAccentColor(0xe74c3c)
                    .addTextDisplayComponents(
                        new TextDisplayBuilder().setContent(
                            `Could not update the strike roster: ${error.message}`
                        )
                    )
            ],
            flags: MessageFlags.IsComponentsV2
        });
    }
}

async function handleStrikeRosterHistoryButton(interaction, requesterId, strikeId) {
    if (interaction.user.id !== requesterId || !hasStrikeAccess(interaction)) {
        return interaction.reply({
            content: 'You do not have permission to view this strike history.',
            ephemeral: true
        });
    }

    try {
        await interaction.deferReply({ ephemeral: true });
    } catch (error) {
        console.error('[Strike] Failed to acknowledge roster history button:', error);
        return;
    }

    try {
        const selectedStrike = findStrike(interaction.guildId, strikeId);
        if (!selectedStrike) {
            return interaction.editReply({
                content: 'This strike history is no longer available. Run `/strike roster` again.'
            });
        }

        const strikes = getStrikes(interaction.guildId, selectedStrike.cadetName);
        const summary = getStrikeSummary(interaction.guildId, selectedStrike.cadetName);
        if (summary.total === 0) {
            return interaction.editReply({
                content: 'This cadet no longer has active strikes. Run `/strike roster` again.'
            });
        }

        const cadetEntry = findCadetEntry(readState(), selectedStrike.cadetName);
        return interaction.editReply({
            embeds: [
                buildStrikeEmbed(
                    cadetEntry?.name || selectedStrike.cadetName,
                    strikes,
                    summary
                )
            ]
        });
    } catch (error) {
        console.error('[Strike] Failed to load strike history from roster:', error);
        return interaction.editReply({
            content: `Could not load the strike history: ${error.message}`
        });
    }
}

async function handleApprovalButton(interaction, guildId, strikeId) {
    if (interaction.guildId !== guildId) {
        return interaction.reply({
            content: 'This approval request belongs to a different server.',
            ephemeral: true
        });
    }

    const roleIds = getTrainingOfficerRoleIds(guildId);
    if (roleIds.length === 0 || !hasTrainingOfficerRole(interaction, roleIds)) {
        return interaction.reply({
            content: 'Only a configured Training Officer can approve this strike.',
            ephemeral: true
        });
    }

    const messageId = interaction.message?.id;
    if (!messageId) {
        return interaction.reply({
            content: 'The approval request message could not be identified.',
            ephemeral: true
        });
    }

    try {
        return await interaction.showModal(createApprovalModal(guildId, strikeId, messageId));
    } catch (error) {
        console.error('[Strike] Failed to open approval reason modal:', error);
        try {
            return await interaction.reply({
                content: `Could not open the approval form: ${error.message}`,
                ephemeral: true
            });
        } catch (responseError) {
            console.error('[Strike] Failed to report approval modal error:', responseError);
        }
    }
}

async function handleDenialButton(interaction, guildId, strikeId) {
    if (interaction.guildId !== guildId) {
        return interaction.reply({
            content: 'This approval request belongs to a different server.',
            ephemeral: true
        });
    }

    const roleIds = getTrainingOfficerRoleIds(guildId);
    if (roleIds.length === 0 || !hasTrainingOfficerRole(interaction, roleIds)) {
        return interaction.reply({
            content: 'Only a configured Training Officer can deny this strike.',
            ephemeral: true
        });
    }

    const messageId = interaction.message?.id;
    if (!messageId) {
        return interaction.reply({
            content: 'The approval request message could not be identified.',
            ephemeral: true
        });
    }

    try {
        return await interaction.showModal(createDenialModal(guildId, strikeId, messageId));
    } catch (error) {
        console.error('[Strike] Failed to open denial reason modal:', error);
        try {
            return await interaction.reply({
                content: `Could not open the denial reason form: ${error.message}`,
                ephemeral: true
            });
        } catch (responseError) {
            console.error('[Strike] Failed to report modal error:', responseError);
        }
    }
}

async function handleApprovalModal(interaction, guildId, strikeId, messageId) {
    if (interaction.guildId !== guildId) {
        return interaction.reply({
            content: 'This approval request belongs to a different server.',
            ephemeral: true
        });
    }

    const roleIds = getTrainingOfficerRoleIds(guildId);
    if (roleIds.length === 0 || !hasTrainingOfficerRole(interaction, roleIds)) {
        return interaction.reply({
            content: 'Only a configured Training Officer can approve this strike.',
            ephemeral: true
        });
    }

    const reason = interaction.fields.getTextInputValue('approval_reason').trim();
    try {
        await interaction.deferReply({ ephemeral: true });
    } catch (error) {
        console.error('[Strike] Failed to acknowledge approval modal:', error);
        return;
    }

    try {
        const result = recordStrikeApproval(guildId, strikeId, interaction.user.id, reason);
        if (!result || !result.accepted) {
            if (result && result.strike.approval?.status !== 'pending') {
                try {
                    await updateApprovalRequestMessage(
                        interaction.client,
                        guildId,
                        interaction.channelId,
                        messageId,
                        result.cadetName,
                        result.strike
                    );
                } catch (error) {
                    console.error('[Strike] Failed to refresh a closed approval request:', error);
                }
            }
            const content = !result
                ? 'This strike record no longer exists.'
                : result.reason === 'already_approved'
                    ? 'You have already approved this strike.'
                    : result.reason === 'already_decided'
                        ? 'You have already submitted a decision for this strike.'
                        : `Strike \`${strikeId}\` is no longer awaiting a decision.`;
            return interaction.editReply({ content });
        }

        const approval = result.strike.approval;
        const approved = approval.status === 'approved';
        const noticeWarning = approved
            ? await postApprovedStrikeNotices(
                interaction.client,
                guildId,
                result.cadetName,
                result.strike,
                interaction.channelId,
                messageId
            )
            : '';

        let requestWarning = '';
        try {
            await updateApprovalRequestMessage(
                interaction.client,
                guildId,
                interaction.channelId,
                messageId,
                result.cadetName,
                result.strike
            );
        } catch (error) {
            console.error('[Strike] Failed to update approval request:', error);
            requestWarning = `\n\nWarning: the approval was recorded, but the request embed could not be updated: ${error.message}`;
        }

        return interaction.editReply({
            content: approved
                ? `${result.changedVote ? 'Your vote was changed to approval. ' : ''}` +
                    `Strike \`${strikeId}\` received ${REQUIRED_STRIKE_APPROVALS} approvals and was issued.${noticeWarning}${requestWarning}`
                : `${result.changedVote ? 'Your vote was changed to approval' : 'Approval recorded'} ` +
                    `for strike \`${strikeId}\` (${approval.approvers.length}/${approval.required}).${requestWarning}`,
            allowedMentions: { parse: [] }
        });
    } catch (error) {
        console.error('[Strike] Failed to record strike approval:', error);
        try {
            return await interaction.editReply({
                content: `Could not record this approval: ${error.message}`
            });
        } catch (responseError) {
            console.error('[Strike] Failed to report approval error:', responseError);
        }
    }
}

async function handleDenialModal(interaction, guildId, strikeId, messageId) {
    if (interaction.guildId !== guildId) {
        return interaction.reply({
            content: 'This approval request belongs to a different server.',
            ephemeral: true
        });
    }

    const roleIds = getTrainingOfficerRoleIds(guildId);
    if (roleIds.length === 0 || !hasTrainingOfficerRole(interaction, roleIds)) {
        return interaction.reply({
            content: 'Only a configured Training Officer can deny this strike.',
            ephemeral: true
        });
    }

    const reason = interaction.fields.getTextInputValue('denial_reason').trim();
    if (!reason) {
        return interaction.reply({
            content: 'A denial reason is required.',
            ephemeral: true
        });
    }

    try {
        await interaction.deferReply({ ephemeral: true });
    } catch (error) {
        console.error('[Strike] Failed to acknowledge denial modal:', error);
        return;
    }

    try {
        const result = recordStrikeDenial(guildId, strikeId, interaction.user.id, reason);
        if (!result || !result.accepted) {
            if (result && result.strike.approval?.status !== 'pending') {
                try {
                    await updateApprovalRequestMessage(
                        interaction.client,
                        guildId,
                        interaction.channelId,
                        messageId,
                        result.cadetName,
                        result.strike
                    );
                } catch (error) {
                    console.error('[Strike] Failed to refresh a closed denial request:', error);
                }
            }
            const content = !result
                ? 'This strike record no longer exists.'
                : result.reason === 'already_denied'
                    ? 'You have already submitted a denial for this strike.'
                    : result.reason === 'already_decided'
                        ? 'You have already submitted a decision for this strike.'
                        : `Strike \`${strikeId}\` is no longer awaiting a decision.`;
            return interaction.editReply({ content });
        }

        const approval = result.strike.approval;
        const denied = approval.status === 'denied';
        let noticeWarning = '';
        if (denied) {
            const deniers = approval.denialVotes
                .map(vote => `<@${vote.userId}>`)
                .join(', ');
            noticeWarning = await postDecisionNotice(
                interaction.client,
                guildId,
                result.cadetName,
                buildStrikeNotice({
                    action: `Denied ${getStrikeTypeName(result.strike.type)} strike`,
                    coName: result.strike.issuedByName || `<@${result.strike.issuedById}>`,
                    strikes: [result.strike],
                    additionalLines: [
                        `Denied by Training Officers: ${deniers}`,
                        'Individual denial reasons are listed on the strike request above.'
                    ]
                }),
                'Strike denial',
                interaction.channelId,
                messageId
            );
        }

        let requestWarning = '';
        try {
            await updateApprovalRequestMessage(
                interaction.client,
                guildId,
                interaction.channelId,
                messageId,
                result.cadetName,
                result.strike
            );
        } catch (error) {
            console.error('[Strike] Failed to update approval request:', error);
            requestWarning = `\n\nWarning: the denial vote was recorded, but the request embed could not be updated: ${error.message}`;
        }

        return interaction.editReply({
            content: denied
                ? `${result.changedVote ? 'Your vote was changed to denial. ' : ''}` +
                    `Strike \`${strikeId}\` received ${REQUIRED_STRIKE_APPROVALS} denial votes and was denied.${noticeWarning}${requestWarning}`
                : `${result.changedVote ? 'Your vote was changed to denial' : 'Denial recorded'} ` +
                    `for strike \`${strikeId}\` (${approval.denialVotes.length}/${approval.required}).${requestWarning}`,
            allowedMentions: { parse: [] }
        });
    } catch (error) {
        console.error('[Strike] Failed to record strike denial:', error);
        try {
            return await interaction.editReply({
                content: `Could not record this denial: ${error.message}`
            });
        } catch (responseError) {
            console.error('[Strike] Failed to report denial error:', responseError);
        }
    }
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('strike')
        .setDescription('Manage a cadet\'s strikes')
        .addSubcommand(subcommand => subcommand
            .setName('add')
            .setDescription('Issue a strike to a cadet')
            .addStringOption(option => option
                .setName('cadet_name')
                .setDescription('Cadet name from the cadet records')
                .setAutocomplete(true)
                .setRequired(true))
            .addIntegerOption(option => option
                .setName('type')
                .setDescription('Strike tier')
                .setRequired(true)
                .addChoices(
                    { name: 'Normal (1)', value: STRIKE_TYPES.NORMAL },
                    { name: 'Major (2)', value: STRIKE_TYPES.MAJOR },
                    { name: 'Critical (3)', value: STRIKE_TYPES.CRITICAL }
                ))
            .addStringOption(option => option
                .setName('reason')
                .setDescription('Reason for the strike')
                .setRequired(true)
                .setMaxLength(1000)))
        .addSubcommand(subcommand => subcommand
            .setName('list')
            .setDescription('View a cadet\'s strikes')
            .addStringOption(option => option
                .setName('cadet_name')
                .setDescription('Cadet name from the cadet records')
                .setAutocomplete(true)
                .setRequired(true)))
        .addSubcommand(subcommand => subcommand
            .setName('roster')
            .setDescription('View all cadets with active strikes'))
        .addSubcommand(subcommand => subcommand
            .setName('search')
            .setDescription('View full details for a strike ID')
            .addStringOption(option => option
                .setName('strike_id')
                .setDescription('Strike ID from the approval request')
                .setRequired(true)))
        .addSubcommand(subcommand => subcommand
            .setName('remove')
            .setDescription('Remove one of a cadet\'s strikes')
            .addStringOption(option => option
                .setName('cadet_name')
                .setDescription('Cadet name from the cadet records')
                .setAutocomplete(true)
                .setRequired(true))
            .addStringOption(option => option
                .setName('strike_id')
                .setDescription('Strike ID shown by /strike list')
                .setRequired(true)))
        .addSubcommand(subcommand => subcommand
            .setName('clear')
            .setDescription('Clear all of a cadet\'s strikes')
            .addStringOption(option => option
                .setName('cadet_name')
                .setDescription('Cadet name from the cadet records')
                .setAutocomplete(true)
                .setRequired(true))),

    async execute(interaction) {
        const roleIds = getCommandRoles(interaction.guildId, commandRolesType);
        if (roleIds.length === 0) {
            return interaction.reply({
                content: 'The `/strike` command is not configured for this server. Configure a Training Officer or Command role with `/setup`.',
                ephemeral: true
            });
        }

        if (!hasStrikeAccess(interaction)) {
            return interaction.reply({
                content: 'You need the Training Officer or Command role to use `/strike`.',
                ephemeral: true
            });
        }

        const subcommand = interaction.options.getSubcommand();
        try {
            await interaction.deferReply(subcommand === 'roster'
                ? { flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2 }
                : { ephemeral: true });
        } catch (error) {
            console.error('[Strike] Failed to acknowledge command:', error);
            return;
        }

        try {
            if (subcommand === 'roster') {
                const { container } = buildStrikeRosterContainer(interaction.guildId, interaction.user.id);
                return interaction.editReply({
                    components: [container],
                    flags: MessageFlags.IsComponentsV2
                });
            }

            if (subcommand === 'add') {
                const trainingOfficerRoleIds = getTrainingOfficerRoleIds(interaction.guildId)
                    .filter(roleId => interaction.guild?.roles?.cache?.has(roleId));
                if (trainingOfficerRoleIds.length === 0) {
                    return replyWithPanel(
                        interaction,
                        'No valid Training Officer roles are configured. A bot owner must configure them with `/setup` before issuing strikes.'
                    );
                }

                const cadetName = interaction.options.getString('cadet_name').trim();
                const { entry, thread } = await getCadetThread(
                    interaction.client,
                    interaction.guildId,
                    cadetName
                );
                const strike = addStrike({
                    guildId: interaction.guildId,
                    cadetName: entry.name,
                    type: interaction.options.getInteger('type'),
                    reason: interaction.options.getString('reason'),
                    issuedById: interaction.user.id,
                    issuedByName: getCommandRunnerName(interaction)
                });
                const approvalWarning = await postApprovalRequest(
                    thread,
                    trainingOfficerRoleIds,
                    interaction.guildId,
                    entry.name,
                    strike
                );

                return replyWithPanel(
                    interaction,
                    `Submitted a **${getStrikeTypeName(strike.type)} strike** for **${entry.name}**; it is pending ${REQUIRED_STRIKE_APPROVALS} different Training Officer approvals.\n` +
                    `Reason: ${strike.reason}\nStrike ID: \`${strike.id}\`${approvalWarning}`
                );
            }

            if (subcommand === 'search') {
                const strikeId = interaction.options.getString('strike_id').trim();
                const result = findStrike(interaction.guildId, strikeId);
                if (!result) {
                    return replyWithPanel(interaction, `No strike with ID \`${strikeId}\` was found.`);
                }

                const cadetEntry = Object.values(readState().processed)
                    .find(entry => entry.name?.toLowerCase() === result.cadetName);
                return replyWithEmbed(
                    interaction,
                    buildStrikeDetailsEmbed(cadetEntry?.name || result.cadetName, result.strike),
                    [createShareButton(interaction.user.id)]
                );
            }

            if (subcommand === 'list') {
                const cadetName = interaction.options.getString('cadet_name').trim();
                const strikes = getStrikes(interaction.guildId, cadetName);
                const summary = getStrikeSummary(interaction.guildId, cadetName);
                return replyWithEmbed(
                    interaction,
                    buildStrikeEmbed(cadetName, strikes, summary),
                    [createShareButton(interaction.user.id)]
                );
            }

            if (subcommand === 'remove') {
                const cadetName = interaction.options.getString('cadet_name').trim();
                const strikeId = interaction.options.getString('strike_id').trim();
                const strike = getStrikes(interaction.guildId, cadetName)
                    .find(existingStrike => existingStrike.id === strikeId);
                if (!strike) {
                    return replyWithPanel(
                        interaction,
                        `No strike with ID \`${strikeId}\` was found for **${cadetName}**.`
                    );
                }

                const { entry, thread } = await getCadetThread(
                    interaction.client,
                    interaction.guildId,
                    cadetName
                );
                if (!removeStrike(interaction.guildId, entry.name, strikeId)) {
                    return replyWithPanel(interaction, `Strike \`${strikeId}\` was already removed.`);
                }

                const warning = await postNoticeWithWarning(
                    thread,
                    buildStrikeNotice({
                        action: `Removed ${getStrikeTypeName(strike.type)} strike`,
                        coName: getCommandRunnerName(interaction),
                        strikes: [strike]
                    }),
                    'Strike removal'
                );

                return replyWithPanel(
                    interaction,
                    `Removed strike \`${strikeId}\` from **${entry.name}**.${warning}`
                );
            }

            if (subcommand === 'clear') {
                const cadetName = interaction.options.getString('cadet_name').trim();
                const strikes = getStrikes(interaction.guildId, cadetName);
                if (strikes.length === 0) {
                    return replyWithPanel(interaction, `**${cadetName}** has no strikes to clear.`);
                }

                const { entry, thread } = await getCadetThread(
                    interaction.client,
                    interaction.guildId,
                    cadetName
                );
                return replyWithPanel(
                    interaction,
                    `Confirm clearing all **${strikes.length}** strike${strikes.length === 1 ? '' : 's'} from **${entry.name}** and recording the change on their cadet thread.`,
                    createClearButtons(interaction.guildId, interaction.user.id, thread.id)
                );
            }

            return replyWithPanel(interaction, 'Unknown strike action.');
        } catch (error) {
            console.error('[Strike] Command failed:', error);
            try {
                if (subcommand === 'roster') {
                    return await interaction.editReply({
                        components: [
                            new ContainerBuilder()
                                .setAccentColor(0xe74c3c)
                                .addTextDisplayComponents(
                                    new TextDisplayBuilder().setContent(
                                        `Could not build the strike roster: ${error.message}`
                                    )
                                )
                        ],
                        flags: MessageFlags.IsComponentsV2
                    });
                }
                return await interaction.editReply({
                    content: `Could not complete the strike command: ${error.message}`,
                    components: []
                });
            } catch (responseError) {
                console.error('[Strike] Failed to send command error response:', responseError);
            }
        }
    },

    async handleButton(interaction) {
        const [commandName, action, ...buttonData] =
            interaction.customId.split(':');
        if (commandName !== 'strike') {
            return;
        }

        if (action === 'share') {
            return handleShareButton(interaction, buttonData[0]);
        }

        if (action === 'roster-page') {
            return handleStrikeRosterPageButton(interaction, buttonData[0], buttonData[1]);
        }

        if (action === 'history') {
            return handleStrikeRosterHistoryButton(interaction, buttonData[0], buttonData[1]);
        }

        if (action === 'roster-page') {
            return handleStrikeRosterPageButton(interaction, buttonData[0], buttonData[1]);
        }

        if (action === 'history') {
            return handleStrikeRosterHistoryButton(interaction, buttonData[0], buttonData[1]);
        }

        if (action === 'approve') {
            const [guildId, strikeId] = buttonData;
            return handleApprovalButton(interaction, guildId, strikeId);
        }

        if (action === 'deny') {
            const [guildId, strikeId] = buttonData;
            return handleDenialButton(interaction, guildId, strikeId);
        }

        const [guildId, requesterId, threadId, decision] = buttonData;
        if (action !== 'c') {
            return;
        }

        if (interaction.user.id !== requesterId || interaction.guildId !== guildId) {
            return interaction.reply({
                content: 'Only the staff member who started this confirmation can use these buttons.',
                ephemeral: true
            });
        }

        if (!hasStrikeAccess(interaction)) {
            return interaction.reply({
                content: 'You no longer have permission to manage strikes.',
                ephemeral: true
            });
        }

        if (decision === 'n') {
            return interaction.update({
                content: 'Strike clearing was cancelled.',
                components: []
            });
        }

        if (decision !== 'y') {
            return interaction.reply({
                content: 'This strike confirmation is invalid.',
                ephemeral: true
            });
        }

        try {
            await interaction.deferUpdate();
        } catch (error) {
            console.error('[Strike] Failed to acknowledge clear confirmation:', error);
            return;
        }

        try {
            const thread = await getThreadById(interaction.client, guildId, threadId);
            const cadetEntry = Object.values(readState().processed)
                .find(entry => entry.threadId === threadId);
            if (!cadetEntry?.name) {
                throw new Error('The cadet record for this thread could not be found.');
            }

            const strikes = getStrikes(guildId, cadetEntry.name);
            const removedCount = clearStrikes(guildId, cadetEntry.name);
            let warning = '';
            if (removedCount > 0) {
                warning = await postNoticeWithWarning(
                    thread,
                    buildStrikeNotice({
                        action: 'Cleared strikes',
                        coName: getCommandRunnerName(interaction),
                        strikes
                    }),
                    'Strike clearing'
                );
            }

            return interaction.editReply({
                content: removedCount > 0
                    ? `Cleared **${removedCount}** strike${removedCount === 1 ? '' : 's'}.${warning}`
                    : 'No strikes remained to clear.',
                components: []
            });
        } catch (error) {
            console.error('[Strike] Failed to clear strikes:', error);
            try {
                return await interaction.editReply({
                    content: `Could not clear strikes: ${error.message}`,
                    components: []
                });
            } catch (responseError) {
                console.error('[Strike] Failed to send clear error response:', responseError);
            }
        }
    },

    async handleModal(interaction) {
        const [commandName, action, guildId, strikeId, messageId] =
            interaction.customId.split(':');
        if (commandName !== 'strike') {
            return;
        }

        if (action === 'approve-modal') {
            return handleApprovalModal(interaction, guildId, strikeId, messageId);
        }

        if (action === 'deny-modal') {
            return handleDenialModal(interaction, guildId, strikeId, messageId);
        }
    },

    async autocomplete(interaction) {
        if (!hasStrikeAccess(interaction)) {
            return interaction.respond([]);
        }

        const focusedOption = interaction.options.getFocused(true);
        if (focusedOption.name !== 'cadet_name') {
            return interaction.respond([]);
        }

        const focusedValue = String(focusedOption.value || '').trim().toLowerCase();
        const seenNames = new Set();
        const choices = Object.values(readState().processed)
            .filter(entry => entry.threadId && typeof entry.name === 'string')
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

        return interaction.respond(choices);
    }
};
