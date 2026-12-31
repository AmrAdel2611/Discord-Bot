const {
    SlashCommandBuilder,
    EmbedBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    StringSelectMenuBuilder,
    RoleSelectMenuBuilder,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle
} = require('discord.js');
const {
    getCommandConfig,
    updateCommandConfig,
    getGroups,
    getGroup,
    createGroup,
    setGroupCommands,
    deleteGroup,
    applyToGroup
} = require('../utils/commandPerms');

const PAGE_SIZE = 25;
const isOwner = (userId) => userId === process.env.BOT_OWNER_ID;

function buildOverview(client, guildId, page = 0) {
    const commandNames = [...client.commands.keys()].sort();
    const totalPages = Math.max(1, Math.ceil(commandNames.length / PAGE_SIZE));
    const safePage = Math.max(0, Math.min(page, totalPages - 1));

    const start = safePage * PAGE_SIZE;
    const pageCommands = commandNames.slice(start, start + PAGE_SIZE);

    const lines = pageCommands.map(name => {
        const cfg = getCommandConfig(guildId, name);
        const status = cfg.enabled === true ? '🟢' : '🔴';
        const roleCount = cfg.allowedRoles?.length || 0;
        const badge = roleCount > 0 ? `(${roleCount} role${roleCount > 1 ? 's' : ''})` : '(Everyone)';
        return `${status} \`/${name}\` — ${badge}`;
    });

    const embed = new EmbedBuilder()
        .setTitle('⚙️ Command Permissions Dashboard')
        .setDescription(lines.join('\n') || 'No commands loaded.')
        .setFooter({ text: `Page ${safePage + 1} of ${totalPages} • ${commandNames.length} total • Default: Disabled` });

    const selectMenu = new StringSelectMenuBuilder()
        .setCustomId(`perms:select_cmd:${safePage}`)
        .setPlaceholder('Choose a command to manage...')
        .addOptions(
            pageCommands.map(name => {
                const cfg = getCommandConfig(guildId, name);
                return {
                    label: `/${name}`,
                    value: name,
                    description: cfg.enabled === true ? 'Enabled' : 'Disabled',
                    emoji: cfg.enabled === true ? '🟢' : '🔴'
                };
            })
        );

    const components = [new ActionRowBuilder().addComponents(selectMenu)];

    const actionRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('perms:groups')
            .setLabel('📁 Groups (Bulk Edit)')
            .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
            .setCustomId('perms:create_group_modal')
            .setLabel('+ Create Group')
            .setStyle(ButtonStyle.Success)
    );

    if (totalPages > 1) {
        actionRow.addComponents(
            new ButtonBuilder()
                .setCustomId(`perms:page:${safePage - 1}`)
                .setLabel('← Prev')
                .setStyle(ButtonStyle.Secondary)
                .setDisabled(safePage === 0),
            new ButtonBuilder()
                .setCustomId(`perms:page:${safePage + 1}`)
                .setLabel('Next →')
                .setStyle(ButtonStyle.Secondary)
                .setDisabled(safePage >= totalPages - 1)
        );
    }

    components.push(actionRow);
    return { embeds: [embed], components };
}

function buildGroupsOverview(guildId) {
    const groups = getGroups(guildId);
    const groupNames = Object.keys(groups).sort();

    const lines = groupNames.map(name => {
        const count = groups[name].length;
        return `📁 **${name}** — ${count} command${count !== 1 ? 's' : ''}`;
    });

    const embed = new EmbedBuilder()
        .setTitle('📁 Command Groups')
        .setDescription(lines.length ? lines.join('\n') : 'No groups yet. Click **+ Create Group** to make one (e.g., `SAPA`).');

    const components = [];

    if (groupNames.length > 0) {
        const selectMenu = new StringSelectMenuBuilder()
            .setCustomId('perms:select_group')
            .setPlaceholder('Select a group to manage...')
            .addOptions(
                groupNames.slice(0, 25).map(name => ({
                    label: name,
                    value: name,
                    description: `${groups[name].length} command(s)`,
                    emoji: '📁'
                }))
            );
        components.push(new ActionRowBuilder().addComponents(selectMenu));
    }

    components.push(
        new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId('perms:create_group_modal')
                .setLabel('+ Create Group')
                .setStyle(ButtonStyle.Success),
            new ButtonBuilder()
                .setCustomId('perms:back')
                .setLabel('← Back')
                .setStyle(ButtonStyle.Secondary)
        )
    );

    return { embeds: [embed], components };
}

function buildGroupDetail(client, guildId, groupName) {
    const cmds = getGroup(guildId, groupName) || [];
    const cmdList = cmds.length ? cmds.map(c => `\`/${c}\``).join(', ') : 'None assigned yet';

    let statusText = 'No commands in group';
    let allowedText = 'None';
    let deniedText = 'None';

    if (cmds.length > 0) {
        const configs = cmds.map(c => getCommandConfig(guildId, c));

        // Status summary
        const enabledCount = configs.filter(cfg => cfg.enabled === true).length;
        if (enabledCount === cmds.length) {
            statusText = '🟢 All Enabled';
        } else if (enabledCount === 0) {
            statusText = '🔴 All Disabled';
        } else {
            statusText = `🟡 Mixed (${enabledCount}/${cmds.length} enabled)`;
        }

        // Allowed roles (collect all unique allowed role IDs across the group)
        const allAllowed = [...new Set(configs.flatMap(cfg => cfg.allowedRoles || []))];
        allowedText = allAllowed.length
            ? allAllowed.map(id => `<@&${id}>`).join(', ')
            : 'Everyone (no restriction)';

        // Denied roles (collect all unique denied role IDs across the group)
        const allDenied = [...new Set(configs.flatMap(cfg => cfg.deniedRoles || []))];
        deniedText = allDenied.length
            ? allDenied.map(id => `<@&${id}>`).join(', ')
            : 'None';
    }

    const embed = new EmbedBuilder()
        .setTitle(`📁 Group: ${groupName}`)
        .setDescription(`**Commands (${cmds.length}):**\n${cmdList}`)
        .addFields(
            { name: 'Status', value: statusText, inline: true },
            { name: 'Allowed Roles', value: allowedText },
            { name: 'Denied Roles', value: deniedText }
        )
        .setFooter({ text: 'Use the menus below to bulk-edit all commands in this group.' });

    const buttons = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`perms:grp_enable:${groupName}`)
            .setLabel('Enable All')
            .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
            .setCustomId(`perms:grp_disable:${groupName}`)
            .setLabel('Disable All')
            .setStyle(ButtonStyle.Danger),
        new ButtonBuilder()
            .setCustomId(`perms:grp_delete:${groupName}`)
            .setLabel('Delete Group')
            .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
            .setCustomId('perms:groups')
            .setLabel('← Groups')
            .setStyle(ButtonStyle.Secondary)
    );

    const allCmds = [...client.commands.keys()].sort().slice(0, 25);
    const cmdPicker = new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId(`perms:grp_setcmds:${groupName}`)
            .setPlaceholder('Select commands in this group...')
            .setMinValues(0)
            .setMaxValues(Math.max(1, allCmds.length))
            .addOptions(
                allCmds.map(name => ({
                    label: `/${name}`,
                    value: name,
                    default: cmds.includes(name)
                }))
            )
    );

    const addRoleMenu = new ActionRowBuilder().addComponents(
        new RoleSelectMenuBuilder()
            .setCustomId(`perms:grp_addrole:${groupName}`)
            .setPlaceholder('Add allowed role to all commands in group...')
    );

    const removeRoleMenu = new ActionRowBuilder().addComponents(
        new RoleSelectMenuBuilder()
            .setCustomId(`perms:grp_removerole:${groupName}`)
            .setPlaceholder('Remove allowed role from all commands in group...')
    );

    const denyRoleMenu = new ActionRowBuilder().addComponents(
        new RoleSelectMenuBuilder()
            .setCustomId(`perms:grp_denyrole:${groupName}`)
            .setPlaceholder('Deny / block role on all commands in group...')
    );

    return {
        embeds: [embed],
        components: [buttons, cmdPicker, addRoleMenu, removeRoleMenu, denyRoleMenu]
    };
}


function buildCommandDetail(guildId, commandName) {
    const cfg = getCommandConfig(guildId, commandName);
    const enabled = cfg.enabled === true;

    const allowed = cfg.allowedRoles?.length
        ? cfg.allowedRoles.map(id => `<@&${id}>`).join(', ')
        : 'Everyone (no restriction)';
    const denied = cfg.deniedRoles?.length
        ? cfg.deniedRoles.map(id => `<@&${id}>`).join(', ')
        : 'None';

    const embed = new EmbedBuilder()
        .setTitle(`🔧 Managing /${commandName}`)
        .addFields(
            { name: 'Status', value: enabled ? '🟢 Enabled' : '🔴 Disabled', inline: true },
            { name: 'Allowed Roles', value: allowed },
            { name: 'Denied Roles', value: denied }
        );

    const buttons = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`perms:toggle:${commandName}`)
            .setLabel(enabled ? 'Disable' : 'Enable')
            .setStyle(enabled ? ButtonStyle.Danger : ButtonStyle.Success),
        new ButtonBuilder()
            .setCustomId('perms:back')
            .setLabel('← Back')
            .setStyle(ButtonStyle.Secondary)
    );

    const addRoleMenu = new ActionRowBuilder().addComponents(
        new RoleSelectMenuBuilder()
            .setCustomId(`perms:add_role:${commandName}`)
            .setPlaceholder('Add allowed role...')
    );

    const removeRoleMenu = new ActionRowBuilder().addComponents(
        new RoleSelectMenuBuilder()
            .setCustomId(`perms:remove_role:${commandName}`)
            .setPlaceholder('Remove allowed role...')
    );

    const denyRoleMenu = new ActionRowBuilder().addComponents(
        new RoleSelectMenuBuilder()
            .setCustomId(`perms:deny_role:${commandName}`)
            .setPlaceholder('Deny / block role...')
    );

    return {
        embeds: [embed],
        components: [buttons, addRoleMenu, removeRoleMenu, denyRoleMenu]
    };
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('perms')
        .setDescription('Open the interactive command permissions dashboard (Owner only)'),

    async execute(interaction) {
        if (!isOwner(interaction.user.id)) {
            return interaction.reply({ content: '❌ Only the bot owner can use this panel.', ephemeral: true });
        }
        return interaction.reply({ ...buildOverview(interaction.client, interaction.guildId, 0), ephemeral: true });
    },

    async handleButton(interaction) {
        if (!isOwner(interaction.user.id)) {
            return interaction.reply({ content: '❌ Only the bot owner can interact with this panel.', ephemeral: true });
        }

        const [, action, value] = interaction.customId.split(':');

        if (action === 'back') {
            return interaction.update(buildOverview(interaction.client, interaction.guildId, 0));
        }

        if (action === 'page') {
            const page = parseInt(value, 10) || 0;
            return interaction.update(buildOverview(interaction.client, interaction.guildId, page));
        }

        if (action === 'groups') {
            return interaction.update(buildGroupsOverview(interaction.guildId));
        }

        if (action === 'create_group_modal') {
            const modal = new ModalBuilder()
                .setCustomId('perms:modal_create_group')
                .setTitle('Create Command Group');

            const nameInput = new TextInputBuilder()
                .setCustomId('group_name')
                .setLabel('Group Name (e.g., SAPA)')
                .setStyle(TextInputStyle.Short)
                .setRequired(true)
                .setMaxLength(32);

            modal.addComponents(new ActionRowBuilder().addComponents(nameInput));
            return interaction.showModal(modal);
        }

        if (action === 'toggle') {
            updateCommandConfig(interaction.guildId, value, cfg => {
                cfg.enabled = cfg.enabled !== true;
            });
            return interaction.update(buildCommandDetail(interaction.guildId, value));
        }

        if (action === 'grp_enable') {
            applyToGroup(interaction.guildId, value, cfg => { cfg.enabled = true; });
            return interaction.update(buildGroupDetail(interaction.client, interaction.guildId, value));
        }

        if (action === 'grp_disable') {
            applyToGroup(interaction.guildId, value, cfg => { cfg.enabled = false; });
            return interaction.update(buildGroupDetail(interaction.client, interaction.guildId, value));
        }

        if (action === 'grp_delete') {
            deleteGroup(interaction.guildId, value);
            return interaction.update(buildGroupsOverview(interaction.guildId));
        }
    },

    async handleModal(interaction) {
        if (!isOwner(interaction.user.id)) {
            return interaction.reply({ content: '❌ Only the bot owner can interact with this panel.', ephemeral: true });
        }

        const [, action] = interaction.customId.split(':');
        if (action === 'modal_create_group') {
            const rawName = interaction.fields.getTextInputValue('group_name').replace(/:/g, '').trim();
            if (!rawName) {
                return interaction.reply({ content: '❌ Group name cannot be empty.', ephemeral: true });
            }
            createGroup(interaction.guildId, rawName);
            return interaction.update(buildGroupDetail(interaction.client, interaction.guildId, rawName));
        }
    },

    async handleSelectMenu(interaction) {
        if (!isOwner(interaction.user.id)) {
            return interaction.reply({ content: '❌ Only the bot owner can interact with this panel.', ephemeral: true });
        }

        const [, action, target] = interaction.customId.split(':');

        // Single command selection
        if (action === 'select_cmd') {
            return interaction.update(buildCommandDetail(interaction.guildId, interaction.values[0]));
        }

        // Group selection
        if (action === 'select_group') {
            return interaction.update(buildGroupDetail(interaction.client, interaction.guildId, interaction.values[0]));
        }

        // Assign commands to group
        if (action === 'grp_setcmds') {
            setGroupCommands(interaction.guildId, target, interaction.values);
            return interaction.update(buildGroupDetail(interaction.client, interaction.guildId, target));
        }

        // Bulk group role updates
        const roleId = interaction.values[0];
        if (action === 'grp_addrole') {
            applyToGroup(interaction.guildId, target, cfg => {
                cfg.allowedRoles = cfg.allowedRoles || [];
                if (!cfg.allowedRoles.includes(roleId)) cfg.allowedRoles.push(roleId);
                cfg.deniedRoles = (cfg.deniedRoles || []).filter(id => id !== roleId);
            });
            return interaction.update(buildGroupDetail(interaction.client, interaction.guildId, target));
        }

        if (action === 'grp_removerole') {
            applyToGroup(interaction.guildId, target, cfg => {
                cfg.allowedRoles = (cfg.allowedRoles || []).filter(id => id !== roleId);
            });
            return interaction.update(buildGroupDetail(interaction.client, interaction.guildId, target));
        }

        if (action === 'grp_denyrole') {
            applyToGroup(interaction.guildId, target, cfg => {
                cfg.deniedRoles = cfg.deniedRoles || [];
                if (!cfg.deniedRoles.includes(roleId)) cfg.deniedRoles.push(roleId);
                cfg.allowedRoles = (cfg.allowedRoles || []).filter(id => id !== roleId);
            });
            return interaction.update(buildGroupDetail(interaction.client, interaction.guildId, target));
        }

        // Single command role updates
        if (action === 'add_role') {
            updateCommandConfig(interaction.guildId, target, cfg => {
                cfg.allowedRoles = cfg.allowedRoles || [];
                if (!cfg.allowedRoles.includes(roleId)) cfg.allowedRoles.push(roleId);
                cfg.deniedRoles = (cfg.deniedRoles || []).filter(id => id !== roleId);
            });
            return interaction.update(buildCommandDetail(interaction.guildId, target));
        }

        if (action === 'remove_role') {
            updateCommandConfig(interaction.guildId, target, cfg => {
                cfg.allowedRoles = (cfg.allowedRoles || []).filter(id => id !== roleId);
            });
            return interaction.update(buildCommandDetail(interaction.guildId, target));
        }

        if (action === 'deny_role') {
            updateCommandConfig(interaction.guildId, target, cfg => {
                cfg.deniedRoles = cfg.deniedRoles || [];
                if (!cfg.deniedRoles.includes(roleId)) cfg.deniedRoles.push(roleId);
                cfg.allowedRoles = (cfg.allowedRoles || []).filter(id => id !== roleId);
            });
            return interaction.update(buildCommandDetail(interaction.guildId, target));
        }
    }
};
