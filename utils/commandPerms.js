const { PermissionFlagsBits } = require('discord.js');
const fs = require('fs');
const path = require('path');

const GUILDS_PATH = path.join(__dirname, '../guilds.json');

function loadGuilds() {
    if (!fs.existsSync(GUILDS_PATH)) return {};
    return JSON.parse(fs.readFileSync(GUILDS_PATH, 'utf8'));
}

function saveGuilds(data) {
    fs.writeFileSync(GUILDS_PATH, JSON.stringify(data, null, 2), 'utf8');
}

function ensureGuild(guilds, guildId) {
    if (!guilds[guildId]) {
        guilds[guildId] = { roles: {}, channels: {}, commands: {}, groups: {} };
    }
    if (!guilds[guildId].commands) guilds[guildId].commands = {};
    if (!guilds[guildId].groups) guilds[guildId].groups = {};
    return guilds[guildId];
}

function ensureCommand(guild, commandName) {
    if (!guild.commands[commandName]) {
        guild.commands[commandName] = {
            enabled: false, // Default disabled
            allowedRoles: [],
            deniedRoles: [],
            requiredPerms: []
        };
    }
    return guild.commands[commandName];
}

function getCommandConfig(guildId, commandName) {
    const guilds = loadGuilds();
    return guilds[guildId]?.commands?.[commandName] || {
        enabled: false,
        allowedRoles: [],
        deniedRoles: [],
        requiredPerms: []
    };
}

function updateCommandConfig(guildId, commandName, updater) {
    const guilds = loadGuilds();
    const guild = ensureGuild(guilds, guildId);
    const cfg = ensureCommand(guild, commandName);
    updater(cfg);
    saveGuilds(guilds);
    return cfg;
}

// --- Group Helpers ---
function getGroups(guildId) {
    const guilds = loadGuilds();
    return guilds[guildId]?.groups || {};
}

function getGroup(guildId, groupName) {
    const guilds = loadGuilds();
    return guilds[guildId]?.groups?.[groupName] || null;
}

function createGroup(guildId, groupName) {
    const guilds = loadGuilds();
    const guild = ensureGuild(guilds, guildId);
    const key = groupName.trim();
    if (!guild.groups[key]) {
        guild.groups[key] = [];
        saveGuilds(guilds);
    }
    return key;
}

function setGroupCommands(guildId, groupName, commandNames) {
    const guilds = loadGuilds();
    const guild = ensureGuild(guilds, guildId);

    const prevCmds = guild.groups[groupName] || [];
    const nextCmds = [...new Set(commandNames)];
    const addedCmds = nextCmds.filter(cmd => !prevCmds.includes(cmd));

    // Inherit permissions & enabled state from existing commands in the group
    if (prevCmds.length > 0 && addedCmds.length > 0) {
        const existingConfigs = prevCmds
            .map(cmd => guild.commands[cmd])
            .filter(Boolean);

        if (existingConfigs.length > 0) {
            const allowedRoles = [...new Set(existingConfigs.flatMap(c => c.allowedRoles || []))];
            const deniedRoles = [...new Set(existingConfigs.flatMap(c => c.deniedRoles || []))];
            const requiredPerms = [...new Set(existingConfigs.flatMap(c => c.requiredPerms || []))];
            const isGroupEnabled = existingConfigs.some(c => c.enabled === true);

            for (const cmd of addedCmds) {
                const cfg = ensureCommand(guild, cmd);
                cfg.allowedRoles = [...allowedRoles];
                cfg.deniedRoles = [...deniedRoles];
                cfg.requiredPerms = [...requiredPerms];
                cfg.enabled = isGroupEnabled;
            }
        }
    }

    guild.groups[groupName] = nextCmds;
    saveGuilds(guilds);
    return guild.groups[groupName];
}

function deleteGroup(guildId, groupName) {
    const guilds = loadGuilds();
    const guild = ensureGuild(guilds, guildId);
    delete guild.groups[groupName];
    saveGuilds(guilds);
}

function applyToGroup(guildId, groupName, updater) {
    const guilds = loadGuilds();
    const guild = ensureGuild(guilds, guildId);
    const cmds = guild.groups[groupName] || [];
    for (const cmd of cmds) {
        updater(ensureCommand(guild, cmd));
    }
    saveGuilds(guilds);
}

// --- Global Server Roles ---
function setGuildRole(guildId, roleKey, roleId) {
    const guilds = loadGuilds();
    const guild = ensureGuild(guilds, guildId);
    if (!guild.roles) guild.roles = {};
    guild.roles[roleKey] = roleId;
    saveGuilds(guilds);
    return guild.roles;
}

function getGuildRoles(guildId) {
    const guilds = loadGuilds();
    return guilds[guildId]?.roles || {};
}

function isBlacklistSyncEnabled(guildId) {
    const guilds = loadGuilds();
    // Default to false (disabled) unless explicitly turned on
    return guilds[guildId]?.commands?.blacklist?.syncEnabled === true;
}

function setBlacklistSyncEnabled(guildId, enabled) {
    return updateCommandConfig(guildId, 'blacklist', cfg => {
        cfg.syncEnabled = Boolean(enabled);
    });
}

function isBlacklistStartupEnabled(guildId) {
    const guilds = loadGuilds();
    // Default to false unless explicitly turned on
    return guilds[guildId]?.commands?.blacklist?.startupSync === true;
}

function setBlacklistStartupEnabled(guildId, enabled) {
    return updateCommandConfig(guildId, 'blacklist', cfg => {
        cfg.startupSync = Boolean(enabled);
    });
}

// --- Permission Check (Default Disabled, BOT_OWNER_ID bypasses all) ---
function hasCommandAccess(interaction, commandName) {
    if (interaction.user.id === process.env.BOT_OWNER_ID) {
        return { allowed: true };
    }

    const config = getCommandConfig(interaction.guildId, commandName);

    // Default disabled unless explicitly set to true
    if (config.enabled !== true) {
        return { allowed: false, reason: `\`/${commandName}\` is currently disabled in this server.` };
    }

    const memberRoles = interaction.member.roles.cache;

    if (Array.isArray(config.deniedRoles) && config.deniedRoles.some(id => memberRoles.has(id))) {
        return { allowed: false, reason: 'You have a role that is blocked from using this command.' };
    }

    if (Array.isArray(config.requiredPerms) && config.requiredPerms.length > 0) {
        const missing = config.requiredPerms.filter(
            perm => !interaction.memberPermissions?.has(PermissionFlagsBits[perm])
        );
        if (missing.length > 0) {
            return { allowed: false, reason: `Missing required permissions: ${missing.join(', ')}` };
        }
    }

    if (Array.isArray(config.allowedRoles) && config.allowedRoles.length > 0) {
        const hasRole = config.allowedRoles.some(id => memberRoles.has(id));
        if (!hasRole) {
            return { allowed: false, reason: 'You do not have a required role to use this command.' };
        }
    }

    return { allowed: true };
}

module.exports = {
    getCommandConfig,
    updateCommandConfig,
    getGroups,
    getGroup,
    createGroup,
    setGroupCommands,
    deleteGroup,
    applyToGroup,
    setGuildRole,
    getGuildRoles,
    isBlacklistSyncEnabled,
    setBlacklistSyncEnabled,
    isBlacklistStartupEnabled,
    setBlacklistStartupEnabled,
    hasCommandAccess
};
