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
const {
    getCommandConfig,
    getGroups,
    hasCommandAccess
} = require('../utils/commandPerms');

function getSubcommandsSummary(command) {
    const json = command?.data?.toJSON?.();
    if (!json?.options) return '';

    const subs = json.options.filter(opt => opt.type === 1); // ApplicationCommandOptionType.Subcommand
    if (subs.length === 0) return '';

    return subs.map(s => `\`${s.name}\``).join(', ');
}

function buildCategories(interaction) {
    const guildId = interaction.guildId;
    const isOwner = interaction.user.id === process.env.BOT_OWNER_ID;
    const groups = getGroups(guildId);
    const allCommands = [...interaction.client.commands.values()]
        .sort((a, b) => a.data.name.localeCompare(b.data.name));

    const visibleCommands = new Map();
    for (const cmd of allCommands) {
        const name = cmd.data.name;
        const access = hasCommandAccess(interaction, name);
        if (isOwner || access.allowed) {
            visibleCommands.set(name, {
                cmd,
                enabled: getCommandConfig(guildId, name).enabled === true
            });
        }
    }

    const categories = [];
    const groupedNames = new Set();

    for (const [groupName, cmdNames] of Object.entries(groups).sort((a, b) => a[0].localeCompare(b[0]))) {
        const items = (cmdNames || [])
            .filter(name => visibleCommands.has(name))
            .map(name => {
                groupedNames.add(name);
                return visibleCommands.get(name);
            });

        if (items.length > 0) {
            categories.push({ id: `grp:${groupName}`.slice(0, 80), label: groupName, items });
        }
    }

    const ungrouped = [...visibleCommands.entries()]
        .filter(([name]) => !groupedNames.has(name))
        .map(([, val]) => val);

    if (ungrouped.length > 0) {
        categories.push({ id: 'grp:other', label: 'Other Commands', items: ungrouped });
    }

    return { categories, totalVisible: visibleCommands.size, isOwner };
}

function buildHelpContainer({ guildName, categories, selectedIndex, totalVisible, isOwner, disabled = false }) {
    const container = new ContainerBuilder()
        .setAccentColor(0x5865F2)
        .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
                `# 📖 SAPA Bot — Command Guide\n` +
                `Server: **${guildName}** • Showing **${totalVisible}** command${totalVisible === 1 ? '' : 's'} you can access` +
                (isOwner ? ' *(Owner View)*' : '')
            )
        )
        .addSeparatorComponents(new SeparatorBuilder().setDivider(true));

    if (categories.length === 0) {
        container.addTextDisplayComponents(
            new TextDisplayBuilder().setContent('You currently do not have access to any enabled commands on this server.')
        );
        return container;
    }

    const active = categories[Math.max(0, Math.min(selectedIndex, categories.length - 1))];
    const lines = active.items.map(({ cmd, enabled }) => {
        const name = cmd.data.name;
        const desc = cmd.data.description || 'No description';
        const subs = getSubcommandsSummary(cmd);
        const statusDot = isOwner ? (enabled ? '🟢 ' : '🔴 ') : '';
        const subText = subs ? `\n  ↳ Subcommands: ${subs}` : '';
        return `${statusDot}**\`/${name}\`** — ${desc}${subText}`;
    });

    container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### 📁 ${active.label}\n${lines.join('\n\n')}`)
    );

    if (categories.length > 1) {
        container.addSeparatorComponents(new SeparatorBuilder().setDivider(true));

        // Discord allows up to 5 buttons per row and 5 rows
        for (let i = 0; i < categories.length && i < 25; i += 5) {
            const row = new ActionRowBuilder();
            for (const [offset, cat] of categories.slice(i, i + 5).entries()) {
                const idx = i + offset;
                row.addComponents(
                    new ButtonBuilder()
                        .setCustomId(`help_tab:${idx}`)
                        .setLabel(cat.label.slice(0, 80))
                        .setStyle(idx === selectedIndex ? ButtonStyle.Primary : ButtonStyle.Secondary)
                        .setDisabled(disabled)
                );
            }
            container.addActionRowComponents(row);
        }
    }

    return container;
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('help')
        .setDescription('View available commands grouped by category'),

    async execute(interaction) {
        const { categories, totalVisible, isOwner } = buildCategories(interaction);
        let selectedIndex = 0;

        const container = buildHelpContainer({
            guildName: interaction.guild?.name || 'Server',
            categories,
            selectedIndex,
            totalVisible,
            isOwner
        });

        await interaction.reply({
            components: [container],
            flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral
        });

        if (categories.length <= 1) return;

        const message = await interaction.fetchReply();
        const collector = message.createMessageComponentCollector({
            componentType: ComponentType.Button,
            time: 5 * 60 * 1000
        });

        collector.on('collect', async (btn) => {
            if (btn.user.id !== interaction.user.id) {
                return btn.reply({ content: 'Run `/help` yourself to browse commands.', ephemeral: true });
            }

            if (btn.customId.startsWith('help_tab:')) {
                selectedIndex = Number(btn.customId.split(':')[1]) || 0;
                const updated = buildHelpContainer({
                    guildName: interaction.guild?.name || 'Server',
                    categories,
                    selectedIndex,
                    totalVisible,
                    isOwner
                });

                return btn.update({
                    components: [updated],
                    flags: MessageFlags.IsComponentsV2
                });
            }
        });

        collector.on('end', async () => {
            try {
                const expired = buildHelpContainer({
                    guildName: interaction.guild?.name || 'Server',
                    categories,
                    selectedIndex,
                    totalVisible,
                    isOwner,
                    disabled: true
                });
                await interaction.editReply({
                    components: [expired],
                    flags: MessageFlags.IsComponentsV2
                });
            } catch {
                // Message may have been deleted or ephemeral expired
            }
        });
    }
};
