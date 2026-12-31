const fs = require('fs');
const path = require('path');

const statePath = path.join(__dirname, '..', 'performance_logs.json');
const inviteStatePath = path.join(__dirname, '..', 'invite_logs.json');

function normalizePerformanceState(state) {
    const source = state && typeof state === 'object' && !Array.isArray(state) ? state : {};
    const aliases = source.aliases && typeof source.aliases === 'object' && !Array.isArray(source.aliases)
        ? source.aliases
        : {};

    return {
        ...source,
        instructors: Array.isArray(source.instructors) ? source.instructors : [],
        events: Array.isArray(source.events) ? source.events : [],
        aliases
    };
}

function readPerformanceState() {
    if (!fs.existsSync(statePath)) {
        return { instructors: [], events: [] };
    }

    try {
        const state = normalizePerformanceState(JSON.parse(fs.readFileSync(statePath, 'utf8')));
        writePerformanceState(state);
        return state;
    } catch (error) {
        console.error('Failed to read performance log state:', error.message);
        return { instructors: [], events: [] };
    }
}

function writePerformanceState(state) {
    fs.writeFileSync(statePath, JSON.stringify(normalizePerformanceState(state), null, 2));
}

function normalizeName(name) {
    return name.trim().toLowerCase();
}

function getInstructor(name, state = readPerformanceState()) {
    const normalizedName = normalizeName(name);
    const canonicalName = state.aliases?.[normalizedName];
    const instructorName = canonicalName || name.trim();
    return state.instructors.find(
        instructor => normalizeName(instructor) === normalizeName(instructorName)
    ) || null;
}

function resolveInstructorName(name, state = readPerformanceState()) {
    const normalizedName = normalizeName(name);
    const canonicalName = state.aliases?.[normalizedName] || name.trim();
    const instructor = state.instructors.find(
        item => normalizeName(item) === normalizeName(canonicalName)
    );
    return instructor || null;
}

function addInstructor(name) {
    const state = readPerformanceState();
    const instructorName = name.trim();

    if (!instructorName) {
        return { added: false, state };
    }

    if (getInstructor(instructorName, state)) {
        return { added: false, state };
    }

    state.instructors.push(instructorName);
    state.instructors.sort((left, right) => left.localeCompare(right));
    writePerformanceState(state);
    const imported = syncInviteRecordsFromDatabase(state);
    state.events = imported.state.events;
    return { added: true, state };
}

function updateInstructor(oldName, newName) {
    const state = readPerformanceState();
    const normalizedOldName = normalizeName(oldName);
    const instructorName = typeof newName === 'string' ? newName.trim() : '';
    const normalizedNewName = normalizeName(instructorName);
    const index = state.instructors.findIndex(instructor => normalizeName(instructor) === normalizedOldName);

    if (index === -1 || !instructorName) {
        return { updated: false, state };
    }

    const duplicateIndex = state.instructors.findIndex(
        instructor => normalizeName(instructor) === normalizedNewName
    );
    if (duplicateIndex !== -1 && duplicateIndex !== index) {
        return { updated: false, duplicate: true, state };
    }

    state.instructors[index] = instructorName;
    const aliasesToRename = new Set([normalizedOldName, normalizedNewName]);
    for (const [alias, canonicalName] of Object.entries(state.aliases)) {
        if (normalizeName(canonicalName) === normalizedOldName) {
            aliasesToRename.add(alias);
            state.aliases[alias] = instructorName;
        }
    }
    state.aliases[normalizedOldName] = instructorName;
    state.aliases[normalizedNewName] = instructorName;
    state.events.forEach(event => {
        if (aliasesToRename.has(normalizeName(event.instructor))) {
            event.instructor = instructorName;
        }
    });
    writePerformanceState(state);
    const imported = syncInviteRecordsFromDatabase(state);
    return { updated: true, state: imported.state };
}

function removeInstructor(name) {
    const state = readPerformanceState();
    const normalizedName = normalizeName(name);
    const index = state.instructors.findIndex(instructor => normalizeName(instructor) === normalizedName);

    if (index === -1) {
        return { removed: false, state };
    }

    state.instructors.splice(index, 1);
    for (const [alias, canonicalName] of Object.entries(state.aliases)) {
        if (normalizeName(canonicalName) === normalizedName) {
            delete state.aliases[alias];
        }
    }
    const remainingInstructors = new Set(state.instructors.map(instructor => normalizeName(instructor)));
    state.events = state.events.filter(
        event => remainingInstructors.has(normalizeName(event.instructor))
    );
    writePerformanceState(state);
    return { removed: true, state };
}

function recordEvent(event) {
    const state = readPerformanceState();
    const instructor = resolveInstructorName(event.instructor, state);
    if (!instructor) {
        return;
    }

    state.events.push({
        ...event,
        instructor,
        recordedAt: new Date().toISOString()
    });
    writePerformanceState(state);
}

function recordInvite(entry) {
    if (!entry?.messageId || !entry?.invitedBy || !entry?.name) {
        return;
    }

    const state = readPerformanceState();
    const instructor = resolveInstructorName(entry.invitedBy, state);
    if (!instructor) {
        return;
    }

    const eventId = `invite:${entry.messageId}`;
    if (state.events.some(event => event.id === eventId)) {
        return;
    }

    recordEvent({
        id: eventId,
        type: 'invite',
        instructor,
        cadet: entry.name,
        date: entry.date
    });
}

function recordCto(entry, instructors, result) {
    const names = [...new Set((Array.isArray(instructors) ? instructors : [instructors])
        .filter(name => typeof name === 'string' && name.trim()))];
    if (!entry?.messageId || names.length === 0 || !result) {
        return;
    }

    const state = readPerformanceState();
    const recordedAt = Date.now();
    names.forEach((name, index) => {
        const resolvedInstructor = resolveInstructorName(name, state);
        if (!resolvedInstructor) return;

        recordEvent({
            id: `cto:${entry.messageId}:${recordedAt}:${index}`,
            type: 'cto',
            instructor: resolvedInstructor,
            cadet: entry.name,
            result,
            date: new Date().toISOString().slice(0, 10)
        });
    });
}

function syncInviteRecords(entries) {
    const state = readPerformanceState();
    const existingIds = new Set(state.events.map(event => event.id));
    let changed = false;

    for (const entry of entries) {
        if (!entry?.messageId || !entry?.invitedBy || !entry?.name) {
            continue;
        }
        const instructor = resolveInstructorName(entry.invitedBy, state);
        if (!instructor) {
            continue;
        }

        const eventId = `invite:${entry.messageId}`;
        if (existingIds.has(eventId)) {
            continue;
        }

        state.events.push({
            id: eventId,
            type: 'invite',
            instructor,
            cadet: entry.name,
            date: entry.date,
            recordedAt: new Date().toISOString()
        });
        existingIds.add(eventId);
        changed = true;
    }

    if (changed) {
        writePerformanceState(state);
    }

    return state;
}

function syncInviteRecordsFromDatabase(currentState = readPerformanceState()) {
    if (!fs.existsSync(inviteStatePath)) {
        return { state: currentState, imported: 0 };
    }

    try {
        const inviteState = JSON.parse(fs.readFileSync(inviteStatePath, 'utf8'));
        const entries = Object.values(inviteState?.processed || {});
        const before = currentState.events.length;
        const state = syncInviteRecords(entries);
        return { state, imported: state.events.length - before };
    } catch (error) {
        console.error('Failed to import invite performance records:', error.message);
        return { state: currentState, imported: 0 };
    }
}

function getInstructorChoices(value = '') {
    const search = value.toLowerCase();
    return readPerformanceState().instructors
        .filter(instructor => instructor.toLowerCase().includes(search))
        .slice(0, 25)
        .map(instructor => ({ name: instructor, value: instructor }));
}

module.exports = {
    addInstructor,
    updateInstructor,
    getInstructor,
    getInstructorChoices,
    normalizePerformanceState,
    readPerformanceState,
    recordCto,
    recordInvite,
    resolveInstructorName,
    removeInstructor,
    syncInviteRecords,
    syncInviteRecordsFromDatabase
};
