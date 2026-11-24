const fs = require('fs');
const path = require('path');
require('dotenv').config();

const strikeDataPath = path.join(__dirname, '..', 'strike_system.json');

const STRIKE_TYPES = Object.freeze({
    NORMAL: 1,
    MAJOR: 2,
    CRITICAL: 3
});
const REQUIRED_STRIKE_APPROVALS = 3;

const strikeTypeNames = Object.freeze({
    [STRIKE_TYPES.NORMAL]: 'Normal',
    [STRIKE_TYPES.MAJOR]: 'Major',
    [STRIKE_TYPES.CRITICAL]: 'Critical'
});

const strikeTypeLetters = Object.freeze({
    [STRIKE_TYPES.NORMAL]: 'N',
    [STRIKE_TYPES.MAJOR]: 'M',
    [STRIKE_TYPES.CRITICAL]: 'C'
});

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateId(value, name) {
    if (typeof value !== 'string' || value.trim() === '') {
        throw new TypeError(`${name} must be a non-empty string.`);
    }

    return value.trim();
}

function normalizeStrikeType(type) {
    if (typeof type === 'string') {
        const normalizedType = type.trim().toLowerCase();
        const namedType = Object.entries(strikeTypeNames)
            .find(([, name]) => name === normalizedType);
        if (namedType) {
            return Number(namedType[0]);
        }

        if (/^[1-3]$/.test(normalizedType)) {
            return Number(normalizedType);
        }
    } else if (Number.isInteger(type) && type >= 1 && type <= 3) {
        return type;
    }

    throw new TypeError('Strike type must be normal (1), major (2), or critical (3).');
}

function getStrikeTypeName(type) {
    return strikeTypeNames[normalizeStrikeType(type)];
}

function readStrikeData() {
    if (!fs.existsSync(strikeDataPath)) {
        return { guilds: {} };
    }

    const data = JSON.parse(fs.readFileSync(strikeDataPath, 'utf8'));
    if (!isRecord(data) || !isRecord(data.guilds)) {
        throw new Error('Strike data file has an invalid format.');
    }

    for (const [guildId, cadets] of Object.entries(data.guilds)) {
        if (!isRecord(cadets)) {
            throw new Error(`Strike data for guild ${guildId} has an invalid format.`);
        }

        for (const [cadetName, strikes] of Object.entries(cadets)) {
            if (!Array.isArray(strikes)) {
                throw new Error(`Strike data for cadet ${cadetName} in guild ${guildId} has an invalid format.`);
            }
        }
    }

    return data;
}

function writeStrikeData(data) {
    if (!isRecord(data) || !isRecord(data.guilds)) {
        throw new TypeError('Strike data must contain a guilds object.');
    }

    fs.writeFileSync(strikeDataPath, JSON.stringify(data, null, 2));
}

function normalizeCadetName(cadetName) {
    if (typeof cadetName !== 'string' || cadetName.trim() === '') {
        throw new TypeError('cadetName must be a non-empty string.');
    }

    return cadetName.trim().toLowerCase();
}

function getStrikes(guildId, cadetName) {
    const guildKey = validateId(guildId, 'guildId');
    const cadetKey = normalizeCadetName(cadetName);
    const strikes = readStrikeData().guilds[guildKey]?.[cadetKey] || [];

    return strikes.map(strike => ({ ...strike }));
}

function getNextStrikeId(guildStrikes, type) {
    const typeLetter = strikeTypeLetters[type];
    const idPattern = new RegExp(`^S-${typeLetter}(\\d+)$`, 'i');
    let highestNumber = 0n;

    for (const strikes of Object.values(guildStrikes)) {
        for (const strike of strikes) {
            const match = typeof strike.id === 'string'
                ? strike.id.match(idPattern)
                : null;
            if (match) {
                const number = BigInt(match[1]);
                if (number > highestNumber) {
                    highestNumber = number;
                }
            }
        }
    }

    return `S-${typeLetter}${(highestNumber + 1n).toString().padStart(3, '0')}`;
}

function isStrikeActive(strike) {
    return !strike.approval || strike.approval.status === 'approved';
}

function addStrike({ guildId, cadetName, type, reason, issuedById, issuedByName }) {
    const guildKey = validateId(guildId, 'guildId');
    const cadetKey = normalizeCadetName(cadetName);
    const issuerKey = validateId(issuedById, 'issuedById');
    const issuerName = typeof issuedByName === 'string'
        ? issuedByName.replace(/[\r\n]+/g, ' ').trim()
        : '';
    const normalizedReason = typeof reason === 'string' ? reason.trim() : '';

    if (!normalizedReason) {
        throw new TypeError('reason must be a non-empty string.');
    }

    const normalizedType = normalizeStrikeType(type);
    const data = readStrikeData();
    data.guilds[guildKey] = data.guilds[guildKey] || {};
    data.guilds[guildKey][cadetKey] = data.guilds[guildKey][cadetKey] || [];

    const strike = {
        id: getNextStrikeId(data.guilds[guildKey], normalizedType),
        type: normalizedType,
        reason: normalizedReason,
        issuedById: issuerKey,
        issuedByName: issuerName || issuerKey,
        createdAt: new Date().toISOString(),
        approval: {
            required: REQUIRED_STRIKE_APPROVALS,
            status: 'pending',
            requestStatus: 'not_sent',
            approvers: [],
            denialVotes: []
        }
    };

    data.guilds[guildKey][cadetKey].push(strike);
    writeStrikeData(data);

    return { ...strike };
}

function findStrike(guildId, strikeId) {
    const guildKey = validateId(guildId, 'guildId');
    const strikeKey = validateId(strikeId, 'strikeId');
    const cadets = readStrikeData().guilds[guildKey] || {};

    for (const [cadetName, strikes] of Object.entries(cadets)) {
        const strike = strikes.find(entry => entry.id === strikeKey);
        if (strike) {
            return {
                cadetName,
                strike: {
                    ...strike,
                    approval: strike.approval
                        ? {
                            ...strike.approval,
                            required: strike.approval.status === 'pending'
                                ? REQUIRED_STRIKE_APPROVALS
                                : strike.approval.required,
                            approvers: Array.isArray(strike.approval.approvers)
                                ? strike.approval.approvers.map(approver => ({ ...approver }))
                                : [],
                            denialVotes: Array.isArray(strike.approval.denialVotes)
                                ? strike.approval.denialVotes.map(vote => ({ ...vote }))
                                : []
                        }
                        : null
                }
            };
        }
    }

    return null;
}

function setStrikeApprovalRequestStatus(guildId, strikeId, status) {
    if (status !== 'sent' && status !== 'failed') {
        throw new TypeError('Approval request status must be sent or failed.');
    }

    const guildKey = validateId(guildId, 'guildId');
    const strikeKey = validateId(strikeId, 'strikeId');
    const data = readStrikeData();
    const cadets = data.guilds[guildKey] || {};
    const strike = Object.values(cadets)
        .flat()
        .find(entry => entry.id === strikeKey);

    if (!strike?.approval) {
        return false;
    }

    strike.approval.requestStatus = status;
    writeStrikeData(data);
    return true;
}

function recordStrikeApproval(guildId, strikeId, approverId, reason = '') {
    const guildKey = validateId(guildId, 'guildId');
    const strikeKey = validateId(strikeId, 'strikeId');
    const approverKey = validateId(approverId, 'approverId');
    const approvalReason = typeof reason === 'string' ? reason.trim() : '';
    if (approvalReason.length > 900) {
        throw new TypeError('Approval reason must be no more than 900 characters.');
    }
    const data = readStrikeData();
    const cadets = data.guilds[guildKey] || {};

    for (const [cadetName, strikes] of Object.entries(cadets)) {
        const strike = strikes.find(entry => entry.id === strikeKey);
        if (!strike) {
            continue;
        }

        const approval = strike.approval;
        if (!approval || approval.status !== 'pending') {
            return {
                cadetName,
                strike: { ...strike },
                accepted: false,
                reason: 'not_pending'
            };
        }

        approval.required = REQUIRED_STRIKE_APPROVALS;
        approval.approvers = Array.isArray(approval.approvers) ? approval.approvers : [];
        approval.denialVotes = Array.isArray(approval.denialVotes) ? approval.denialVotes : [];
        if (approval.approvers.some(entry => entry.userId === approverKey)) {
            return {
                cadetName,
                strike: {
                    ...strike,
                    approval: {
                        ...approval,
                        approvers: approval.approvers.map(entry => ({ ...entry })),
                        denialVotes: approval.denialVotes.map(vote => ({ ...vote }))
                    }
                },
                accepted: false,
                reason: 'already_approved'
            };
        }
        const previousDenialIndex = approval.denialVotes
            .findIndex(vote => vote.userId === approverKey);
        if (previousDenialIndex !== -1) {
            approval.denialVotes.splice(previousDenialIndex, 1);
        }

        const approver = {
            userId: approverKey,
            approvedAt: new Date().toISOString()
        };
        if (approvalReason) {
            approver.reason = approvalReason;
        }
        approval.approvers.push(approver);
        if (approval.approvers.length >= approval.required) {
            approval.status = 'approved';
            approval.approvedAt = new Date().toISOString();
        }

        writeStrikeData(data);
        return {
            cadetName,
            strike: {
                ...strike,
                approval: {
                    ...approval,
                    approvers: approval.approvers.map(entry => ({ ...entry })),
                    denialVotes: approval.denialVotes.map(vote => ({ ...vote }))
                }
            },
            accepted: true,
            reason: null,
            changedVote: previousDenialIndex !== -1
        };
    }

    return null;
}

function recordStrikeDenial(guildId, strikeId, denierId, reason) {
    const guildKey = validateId(guildId, 'guildId');
    const strikeKey = validateId(strikeId, 'strikeId');
    const denierKey = validateId(denierId, 'denierId');
    const denialReason = typeof reason === 'string' ? reason.trim() : '';
    if (!denialReason || denialReason.length > 900) {
        throw new TypeError('Denial reason must be between 1 and 900 characters.');
    }

    const data = readStrikeData();
    const cadets = data.guilds[guildKey] || {};

    for (const [cadetName, strikes] of Object.entries(cadets)) {
        const strike = strikes.find(entry => entry.id === strikeKey);
        if (!strike) {
            continue;
        }

        const approval = strike.approval;
        if (!approval || approval.status !== 'pending') {
            return {
                cadetName,
                strike: { ...strike },
                accepted: false,
                reason: 'not_pending'
            };
        }

        approval.required = REQUIRED_STRIKE_APPROVALS;
        approval.approvers = Array.isArray(approval.approvers) ? approval.approvers : [];
        approval.denialVotes = Array.isArray(approval.denialVotes) ? approval.denialVotes : [];
        if (approval.denialVotes.some(vote => vote.userId === denierKey)) {
            return {
                cadetName,
                strike: {
                    ...strike,
                    approval: {
                        ...approval,
                        approvers: approval.approvers.map(entry => ({ ...entry })),
                        denialVotes: approval.denialVotes.map(vote => ({ ...vote }))
                    }
                },
                accepted: false,
                reason: 'already_denied'
            };
        }
        const previousApprovalIndex = approval.approvers
            .findIndex(entry => entry.userId === denierKey);
        if (previousApprovalIndex !== -1) {
            approval.approvers.splice(previousApprovalIndex, 1);
        }

        approval.denialVotes.push({
            userId: denierKey,
            reason: denialReason,
            deniedAt: new Date().toISOString()
        });
        if (approval.denialVotes.length >= approval.required) {
            approval.status = 'denied';
            approval.deniedById = approval.denialVotes[0].userId;
            approval.deniedAt = new Date().toISOString();
            approval.denialReason = approval.denialVotes
                .map(vote => `<@${vote.userId}>: ${vote.reason}`)
                .join('\n');
        }
        writeStrikeData(data);
        return {
            cadetName,
            strike: {
                ...strike,
                approval: {
                    ...approval,
                    approvers: Array.isArray(approval.approvers)
                        ? approval.approvers.map(entry => ({ ...entry }))
                        : [],
                    denialVotes: approval.denialVotes.map(vote => ({ ...vote }))
                }
            },
            accepted: true,
            reason: null,
            changedVote: previousApprovalIndex !== -1
        };
    }

    return null;
}

function removeStrike(guildId, cadetName, strikeId) {
    const guildKey = validateId(guildId, 'guildId');
    const cadetKey = normalizeCadetName(cadetName);
    const strikeKey = validateId(strikeId, 'strikeId');
    const data = readStrikeData();
    const strikes = data.guilds[guildKey]?.[cadetKey];

    if (!strikes) {
        return false;
    }

    const strikeIndex = strikes.findIndex(strike => strike.id === strikeKey);
    if (strikeIndex === -1) {
        return false;
    }

    strikes.splice(strikeIndex, 1);
    if (strikes.length === 0) {
        delete data.guilds[guildKey][cadetKey];
    }
    if (Object.keys(data.guilds[guildKey]).length === 0) {
        delete data.guilds[guildKey];
    }

    writeStrikeData(data);
    return true;
}

function clearStrikes(guildId, cadetName) {
    const guildKey = validateId(guildId, 'guildId');
    const cadetKey = normalizeCadetName(cadetName);
    const data = readStrikeData();
    const strikes = data.guilds[guildKey]?.[cadetKey];

    if (!strikes) {
        return 0;
    }

    delete data.guilds[guildKey][cadetKey];
    if (Object.keys(data.guilds[guildKey]).length === 0) {
        delete data.guilds[guildKey];
    }

    writeStrikeData(data);
    return strikes.length;
}

function getStrikeSummary(guildId, cadetName) {
    const summary = {
        normal: 0,
        major: 0,
        critical: 0,
        total: 0,
        weightedTotal: 0
    };

    for (const strike of getStrikes(guildId, cadetName)) {
        if (!isStrikeActive(strike)) {
            continue;
        }

        const name = getStrikeTypeName(strike.type);
        summary[name] += 1;
        summary.total += 1;
        summary.weightedTotal += strike.type;
    }

    return summary;
}

module.exports = {
    REQUIRED_STRIKE_APPROVALS,
    STRIKE_TYPES,
    addStrike,
    clearStrikes,
    findStrike,
    getStrikeSummary,
    getStrikeTypeName,
    getStrikes,
    isStrikeActive,
    normalizeStrikeType,
    recordStrikeDenial,
    recordStrikeApproval,
    readStrikeData,
    removeStrike,
    setStrikeApprovalRequestStatus,
    writeStrikeData
};

