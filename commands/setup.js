const { SlashCommandBuilder, PermissionFlagsBits, ChannelType, EmbedBuilder } = require('discord.js');
const fs = require('fs');
const path = require('path');

const GUILDS_PATH = path.join(__dirname, '../guilds.json');
const CHANNEL_KEYS = [
    { name: 'Blacklist Logs', value: 'blacklist' },
    { name: 'Forum', value: 'forum' },
    { name: 'Set Rank Logs', value: 'setrank' },
    { name: 'Invite Logs', value: 'inviteLogs' },
    { name: 'Blacklist Audit', value: 'blacklistAudit' },
    { name: 'Strike Approvals', value: 'strikeApprovals' }
];

function loadGuilds() {
    if (!fs.existsSync(GUILDS_PATH)) return {};
    return JSON.parse(fs.readFileSync(GUILDS_PATH, 'utf8'));
}

function saveGuilds(data) {
    fs.writeFileSync(GUILDS_PATH, JSON.stringify(data, null, 2), 'utf8');
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('setup')
        .setDescription('Configure server channels (no roles)')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .addSubcommand(sub =>
            sub.setName('set-channel')
                .setDescription('Set a channel for a bot feature')
                .addStringOption(opt =>
                    opt.setName('type')
                        .setDescription('Which channel slot to configure')
                        .setRequired(true)
                        .addChoices(...CHANNEL_KEYS)
                )
                .addChannelOption(opt =>
                    opt.setName('channel')
                        .setDescription('The channel to assign')
                        .setRequired(true)
                        .addChannelTypes(
                            ChannelType.GuildText,
                            ChannelType.GuildForum,
                            ChannelType.GuildAnnouncement
                        )
                )
        )
        .addSubcommand(sub =>
            sub.setName('view')
                .setDescription('View all configured channels for this server')
        ),

    async execute(interaction) {
        const sub = interaction.options.getSubcommand();
        const guilds = loadGuilds();
        if (!guilds[interaction.guildId]) {
            guilds[interaction.guildId] = { roles: {}, channels: {}, commands: {} };
        }
        const cfg = guilds[interaction.guildId];
        cfg.channels = cfg.channels || {};

        if (sub === 'set-channel') {
            const type = interaction.options.getString('type');
            const channel = interaction.options.getChannel('channel');

            cfg.channels[type] = channel.id;
            saveGuilds(guilds);

            return interaction.reply({
                content: `✅ Set **${type}** channel to <#${channel.id}>.`,
                ephemeral: true
            });
        }

        if (sub === 'view') {
            const fields = CHANNEL_KEYS.map(item => ({
                name: item.name,
                value: cfg.channels[item.value] ? `<#${cfg.channels[item.value]}>` : 'Not set',
                inline: true
            }));

            const embed = new EmbedBuilder()
                .setTitle('Configured Server Channels')
                .addFields(fields);

            return interaction.reply({ embeds: [embed], ephemeral: true });
        }
    }
};
