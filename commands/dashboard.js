const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const fs = require('fs');
const path = require('path');
const {
    getCommandConfig,
    getGroups,
    isBlacklistSyncEnabled,
    isBlacklistStartupEnabled
} = require('../utils/commandPerms');
const { getGuildDetectorConfig } = require('../utils/detectorSys');

const GUILDS_PATH = path.join(__dirname, '../guilds.json');
const CHANNEL_LABELS = {
    blacklist: 'Blacklist Logs',
    forum: 'Forum',
    setrank: 'Set Rank Logs',
    inviteLogs: 'Invite Logs',
    blacklistAudit: 'Blacklist Audit'
};

function loadGuilds() {
    if (!fs.existsSync(GUILDS_PATH)) return {};
    try {
        return JSON.parse(fs.readFileSync(GUILDS_PATH, 'utf8'));
    } catch {
        return {};
    }
}

function getGuildChannels(guildId) {
    return loadGuilds()[guildId]?.channels || {};
}

function getDetectorStatus(guildId) {
    const cfg = getGuildDetectorConfig(guildId);
    return {
        enabled: cfg?.enabled === true,
        interval: cfg?.pollIntervalMinutes || null,
        channelId: cfg?.logChannelId || null
    };
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('dashboard')
        .setDescription('View configured channels, automated systems, groups, and enabled commands'),

    async execute(interaction) {
        if (interaction.user.id !== process.env.BOT_OWNER_ID) {
            return interaction.reply({ content: '❌ Only the bot owner can run this command.', ephemeral: true });
        }

        const guildId = interaction.guildId;
        const channels = getGuildChannels(guildId);
        const groups = getGroups(guildId);
        const allCommands = [...interaction.client.commands.keys()].sort();

        // 1. Setup Channels
        const channelLines = Object.entries(CHANNEL_LABELS).map(([key, label]) => {
            const id = channels[key];
            return id ? `🟢 **${label}:** <#${id}>` : `🔴 **${label}:** Not set`;
        });

        // 2. Automated Systems (Blacklist API + Cadet Detector)
        const blacklistEnabled = isBlacklistSyncEnabled(guildId);
        const blacklistStartup = isBlacklistStartupEnabled(guildId);
        const detector = getDetectorStatus(guildId);
        const detectorDetails = [
            detector.interval ? `every ${detector.interval}m` : null,
            detector.channelId ? `<#${detector.channelId}>` : null
        ].filter(Boolean).join(' • ');

        const systemsLines = [
            `${blacklistEnabled ? '🟢' : '🔴'} **Blacklist Daily Sync:** ${blacklistEnabled ? 'Enabled' : 'Disabled'}`,
            `${blacklistStartup ? '🟢' : '🔴'} **Blacklist Startup Sync:** ${blacklistStartup ? 'Enabled' : 'Disabled'}`,
            `${detector.enabled ? '🟢' : '🔴'} **Cadet Tracker (Detector):** ${detector.enabled ? 'Enabled' : 'Disabled'}${detectorDetails ? ` (${detectorDetails})` : ''}`
        ];

        // 3. Command Groups & their permissions
        const groupNames = Object.keys(groups).sort();
        const groupLines = groupNames.length
            ? groupNames.map(name => {
                const cmds = groups[name] || [];
                if (cmds.length === 0) return `📁 **${name}** — *No commands*`;

                const configs = cmds.map(c => getCommandConfig(guildId, c));
                const enabledCount = configs.filter(cfg => cfg.enabled === true).length;
                const statusIcon = enabledCount === cmds.length ? '🟢' : enabledCount === 0 ? '🔴' : '🟡';

                const allowed = [...new Set(configs.flatMap(cfg => cfg.allowedRoles || []))];
                const denied = [...new Set(configs.flatMap(cfg => cfg.deniedRoles || []))];

                const allowedStr = allowed.length ? allowed.map(id => `<@&${id}>`).join(', ') : 'Everyone';
                const deniedStr = denied.length ? `\n> Denied: ${denied.map(id => `<@&${id}>`).join(', ')}` : '';

                return `${statusIcon} **${name}** (${cmds.length} cmds) — Allowed: ${allowedStr}${deniedStr}\n> ${cmds.map(c => `\`/${c}\``).join(', ')}`;
            })
            : ['No groups created yet'];

        // 4. Overall Command Summary
        const enabledCmds = allCommands.filter(name => getCommandConfig(guildId, name).enabled === true);
        const disabledCmds = allCommands.filter(name => getCommandConfig(guildId, name).enabled !== true);

        const embed = new EmbedBuilder()
            .setTitle(`📊 Server Dashboard — ${interaction.guild.name}`)
            .setColor(0x5865F2)
            .addFields(
                { name: '📡 Setup Channels', value: channelLines.join('\n') },
                { name: '🤖 Automated Systems', value: systemsLines.join('\n'), inline: false },
                { name: '📁 Command Groups', value: groupLines.join('\n\n').slice(0, 1024) },
                {
                    name: `⚙️ Commands (${enabledCmds.length} Enabled / ${disabledCmds.length} Disabled)`,
                    value:
                        `🟢 **Enabled:** ${enabledCmds.length ? enabledCmds.map(c => `\`/${c}\``).join(', ') : 'None'}\n` +
                        `🔴 **Disabled:** ${disabledCmds.length ? disabledCmds.map(c => `\`/${c}\``).join(', ') : 'None'}`
                }
            )
            .setFooter({ text: `Total loaded commands: ${allCommands.length} • Bot Owner Only` })
            .setTimestamp();

        return interaction.reply({ embeds: [embed], ephemeral: true });
    }
};
