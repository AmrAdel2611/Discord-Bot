const axios = require('axios');
const {
    buildInvitePost,
    hasPassedCto,
    isAllPhasesCompleted,
    readState,
    writeState
} = require('./cadetRecords');
const { getCommandRole } = require('./guildConfig');

const CTO_NOTIFICATION_CHANNEL_ID = '1548696333878165566';
const MONITOR_INTERVAL_MS = 5 * 60 * 1000;
const PING_COOLDOWN_MS = 3 * 60 * 60 * 1000;
const scheduledChecks = new Map();

function normalizeName(name) {
    return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function buildApiUrl() {
    const configuredUrl = process.env.IMRP_API_BASE_URL;
    const legacyUrl = process.env.IMRP_API_URL;
    const baseUrl = (configuredUrl || (legacyUrl ? `${legacyUrl}/v2/public` : null)
        || 'https://api.sa-mp.im/v2/public').replace(/\/$/, '');
    return `${baseUrl}/factions/7/members`;
}

function cancelCtoCheck(entry) {
    const key = entry.threadId || normalizeName(entry.name);
    if (!key) return;
    const timeout = scheduledChecks.get(key);
    if (timeout) {
        clearTimeout(timeout);
        scheduledChecks.delete(key);
    }
}

function scheduleCtoCheck(client, entry) {
    const key = entry.threadId || normalizeName(entry.name);
    if (!key) return;
    const ctoEligibleAt = entry.ctoEligibleAt || entry.ctoDueAt;
    if (!ctoEligibleAt || !isAllPhasesCompleted(entry) || hasPassedCto(entry)) {
        cancelCtoCheck(entry);
        return;
    }

    const now = Date.now();
    const eligibleAt = new Date(ctoEligibleAt).getTime();
    const lastPingAt = entry.lastCtoPingAt ? new Date(entry.lastCtoPingAt).getTime() : null;

    let targetAt = Number.isNaN(eligibleAt) ? null : eligibleAt;
    if (lastPingAt && !Number.isNaN(lastPingAt)) {
        const nextPingAt = lastPingAt + PING_COOLDOWN_MS;
        if (targetAt !== null && nextPingAt > targetAt) targetAt = nextPingAt;
    }

    if (!targetAt || targetAt <= now) return;

    const existing = scheduledChecks.get(key);
    if (existing) clearTimeout(existing);

    const delay = Math.min(targetAt - now, 2147483647);
    const timeout = setTimeout(async () => {
        scheduledChecks.delete(key);
        try {
            await checkCtoMembers(client);
        } catch (error) {
            console.error(`[CTO Monitor] Scheduled check failed: ${error.message}`);
        }
    }, delay);

    scheduledChecks.set(key, timeout);
}

async function checkCtoMembers(client, now = new Date()) {
    const response = await axios.get(buildApiUrl(), { timeout: 10000 });
    const members = Array.isArray(response.data?.data?.members)
        ? response.data.data.members
        : [];

    const onlineMembers = new Map(
        members
            .filter(member => member.online === true)
            .map(member => [normalizeName(member.name), member])
    );

    const state = readState();
    let changed = false;

    for (const entry of Object.values(state.processed || {})) {
        const ctoEligibleAt = entry.ctoEligibleAt || entry.ctoDueAt;
        if (!entry.name || !ctoEligibleAt
            || !isAllPhasesCompleted(entry) || hasPassedCto(entry)) continue;

        const eligibleAt = new Date(ctoEligibleAt);
        if (Number.isNaN(eligibleAt.getTime()) || eligibleAt.getTime() > now.getTime()) continue;

        const member = onlineMembers.get(normalizeName(entry.name));
        if (!member) continue;

        const lastPingAt = entry.lastCtoPingAt ? new Date(entry.lastCtoPingAt) : null;
        if (lastPingAt && !Number.isNaN(lastPingAt.getTime())
            && now.getTime() - lastPingAt.getTime() < PING_COOLDOWN_MS) continue;

        if (entry.nextCtoPingAt) {
            delete entry.nextCtoPingAt;
            changed = true;
        }

        const guildId = entry.guildId;
        let target;
        try {
            target = entry.threadId
                ? await client.channels.fetch(entry.threadId)
                : await client.channels.fetch(CTO_NOTIFICATION_CHANNEL_ID);
        } catch (error) {
            console.error(`Failed to fetch CTO notification target for ${entry.name}:`, error.message);
            continue;
        }

        if (!target?.isTextBased()) continue;

        let rolePing = '';
        if (guildId) {
            const roleId = getCommandRole(String(guildId), 'training_officer');
            if (roleId) rolePing = `<@&${roleId}> `;
        }
        if (!rolePing) {
            const guild = guildId ? client.guilds.cache.get(String(guildId)) : null;
            const namedRole = guild?.roles.cache.find(role => role.name === 'Training Officer');
            if (namedRole) rolePing = `<@&${namedRole.id}> `;
        }

        await target.send({
            content: `${rolePing}The 12-hour post-training cooldown has ended, and Cadet ${entry.name} is now eligible to attempt their CTO Exam.`
        });
        entry.lastCtoPingAt = now.toISOString();
        entry.nextCtoPingAt = new Date(now.getTime() + PING_COOLDOWN_MS).toISOString();
        changed = true;

        if (entry.threadId) {
            try {
                const starterMessage = await target.fetchStarterMessage();
                await starterMessage.edit({ content: buildInvitePost(entry) });
            } catch (error) {
                console.error(`Failed to update CTO status for ${entry.name}:`, error.message);
            }
        }

        scheduleCtoCheck(client, entry);
    }

    if (changed) writeState(state);
}

let monitoringInterval = null;
let monitoringInProgress = false;

function scheduleCtoMonitoring(client) {
    if (monitoringInterval) return monitoringInterval;

    const run = async () => {
        if (monitoringInProgress) return;
        monitoringInProgress = true;

        try {
            await checkCtoMembers(client);
            const state = readState();
            for (const entry of Object.values(state.processed || {})) {
                scheduleCtoCheck(client, entry);
            }
        } catch (error) {
            console.error(`[CTO Monitor] Failed to check faction members: ${error.message}`);
        } finally {
            monitoringInProgress = false;
        }
    };

    // Run once immediately when the bot starts, so persisted due dates are recovered.
    run();
    monitoringInterval = setInterval(run, MONITOR_INTERVAL_MS);
    return monitoringInterval;
}

module.exports = {
    cancelCtoCheck,
    CTO_NOTIFICATION_CHANNEL_ID,
    MONITOR_INTERVAL_MS,
    buildApiUrl,
    checkCtoMembers,
    normalizeName,
    scheduleCtoCheck,
    scheduleCtoMonitoring
};