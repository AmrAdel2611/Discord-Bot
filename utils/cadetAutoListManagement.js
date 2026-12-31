const fs = require('fs');
const {
  ContainerBuilder,
  SectionBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle
} = require('discord.js');

const CADETS_PER_PAGE = 8; // Keeps total components safely under Discord's 40-component V2 limit

/**
 * Formats "YYYY-MM-DD HH:MM:SS" -> "`DD.MM.YYYY at HH:MM`"
 */
function formatImrpDate(rawDateString) {
  if (!rawDateString || typeof rawDateString !== 'string') return '`Unknown`';

  const [datePart, timePart] = rawDateString.trim().split(' ');
  if (!datePart) return `\`${rawDateString}\``;

  const [year, month, day] = datePart.split('-');
  const [hour, minute] = (timePart || '00:00').split(':');

  if (!year || !month || !day) return `\`${rawDateString}\``;

  return `\`${day}.${month}.${year} at ${hour}:${minute}\``;
}

/**
 * Formats an ISO timestamp ("2026-12-16T17:40:12.248Z") -> Discord relative/short timestamp
 */
function formatIsoToDiscord(isoString) {
  if (!isoString) return '`N/A`';
  const unix = Math.floor(new Date(isoString).getTime() / 1000);
  if (Number.isNaN(unix)) return `\`${isoString}\``;
  return `<t:${unix}:d> (<t:${unix}:R>)`;
}

/**
 * Returns a short inline badge for the main /listcadets roster.
 */
function getCtoBadge(cadet) {
  if (!cadet?.ctoDueAt) return '';
  const dueMs = new Date(cadet.ctoDueAt).getTime();
  if (Number.isNaN(dueMs)) return '';

  const unix = Math.floor(dueMs / 1000);
  if (Date.now() >= dueMs) {
    return ' • 📋 **CTO Ready**';
  }
  return ` • ⏳ CTO <t:${unix}:R>`;
}

/**
 * Normalizes a player name for reliable map lookups.
 */
function normalizeName(name) {
  return String(name || '').toLowerCase().replace(/\s+/g, '_').trim();
}

/**
 * Reads and parses invite_logs.json into an array of cadet objects.
 */
function loadCadets(filePath = './invite_logs.json') {
  if (!fs.existsSync(filePath)) {
    throw new Error('Could not find `invite_logs.json` in the bot directory.');
  }

  let inviteLogs;
  try {
    inviteLogs = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    throw new Error('Failed to read or parse `invite_logs.json`.');
  }

  const logSource = inviteLogs.processed || inviteLogs;
  const cadets = Object.values(logSource).filter(
    (cadet) => cadet && 
    cadet.closed !== true &&
    typeof cadet.name === 'string' && 
    cadet.name.trim().length > 0 
  );

  if (cadets.length === 0) {
    throw new Error('No open cadet records found in `invite_logs.json`.');
  }

  return cadets;
}

/**
 * Queries the IMRP faction members API and returns a normalized Map<string, member>.
 */
async function fetchFactionMembersMap(token) {
  if (!token) {
    throw new Error('`IMRP_ACCESS_TOKEN` is missing from your `.env` file.');
  }

  const response = await fetch('https://api.sa-mp.im/v2/faction/members', {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json'
    }
  });

  if (response.status === 401 || response.status === 403) {
    throw new Error('API error: Token expired, invalid, or lacking faction permissions.');
  }

  if (!response.ok) {
    throw new Error(`API returned error status: ${response.status} (${response.statusText})`);
  }

  const rawJson = await response.json();

  if (rawJson.error || rawJson.message) {
    throw new Error(`IMRP Error: ${rawJson.error || rawJson.message}`);
  }

  const memberMap = new Map();

  function findMembers(obj) {
    if (!obj || typeof obj !== 'object') return;

    if (
      typeof obj.name === 'string' &&
      (obj.rank !== undefined || obj.last_seen_at !== undefined || obj.online !== undefined)
    ) {
      memberMap.set(normalizeName(obj.name), obj);
      return;
    }

    const values = Array.isArray(obj) ? obj : Object.values(obj);
    for (const val of values) {
      if (val && typeof val === 'object') {
        findMembers(val);
      }
    }
  }

  findMembers(rawJson);
  return memberMap;
}

/**
 * Combines invite_logs cadet entries with live API data and sorts online -> offline -> missing.
 */
function buildCadetEntries(cadets, memberMap) {
  const entries = cadets.map((cadet) => {
    const key = normalizeName(cadet.name);
    const live = memberMap.get(key) || null;

    let status = 'missing';
    let emoji = '🔴';
    let style = ButtonStyle.Secondary;

    if (live) {
      if (live.online) {
        status = 'online';
        emoji = '🟢';
        style = ButtonStyle.Secondary;
      } else {
        status = 'offline';
        emoji = '⚪';
        style = ButtonStyle.Secondary;
      }
    }

    return { key, cadet, live, status, emoji, style };
  });

  const order = { online: 0, offline: 1, missing: 2 };
  return entries.sort((a, b) => {
    if (order[a.status] !== order[b.status]) return order[a.status] - order[b.status];
    return a.cadet.name.localeCompare(b.cadet.name);
  });
}

/**
 * Builds a Components V2 Container with each cadet as a Section + Button accessory inside it.
 */
function buildCadetContainer(entries, page = 0, { disabled = false } = {}) {
  const totalPages = Math.max(1, Math.ceil(entries.length / CADETS_PER_PAGE));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const start = safePage * CADETS_PER_PAGE;
  const slice = entries.slice(start, start + CADETS_PER_PAGE);

  const onlineCount = entries.filter((e) => e.status === 'online').length;
  const offlineCount = entries.filter((e) => e.status === 'offline').length;
  const missingCount = entries.filter((e) => e.status === 'missing').length;

  const container = new ContainerBuilder()
    .setAccentColor(onlineCount > 0 ? 0x2ecc71 : 0x3498db)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        [
          '## Cadet Activity Roster',
          `🟢 **Online:** \`${onlineCount}\`  •  ⚪ **Offline:** \`${offlineCount}\`  •  🔴 **Not in Faction:** \`${missingCount}\``
        ].join('\n')
      )
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    );

  // Add each cadet inside the container as a Section with a Button accessory
   // Add each cadet inside the container as a Section with a "View" button accessory
  for (const entry of slice) {
    const { cadet, live, status, emoji, style } = entry;
    const displayName = cadet.name.replace(/_/g, ' ');
    const ctoBadge = getCtoBadge(cadet);

    const subText =
      status === 'online'
        ? `Online now • 2w: \`${live?.hours_played_last_2_weeks ?? 0}h\``
        : status === 'offline'
          ? `Offline • Last seen: ${formatImrpDate(live?.last_seen_at)}`
          : 'Not in faction *(Kicked / Left)*';

    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(`${emoji} **${displayName}** ${ctoBadge}\n${subText}`)
        )
        .setButtonAccessory(
          new ButtonBuilder()
            .setCustomId(`cadet_view:${cadet.messageId || entry.key}`)
            .setLabel('View')
            .setStyle(style)
            .setDisabled(disabled)
        )
    );
  }


  // Footer & Pagination inside the container
  container.addSeparatorComponents(
    new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
  );

  if (totalPages > 1) {
    container.addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`cadet_page:${safePage - 1}`)
          .setLabel('◀ Prev')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(disabled || safePage === 0),
        new ButtonBuilder()
          .setCustomId('cadet_page_indicator')
          .setLabel(`Page ${safePage + 1} / ${totalPages} (${entries.length} cadets)`)
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(true),
        new ButtonBuilder()
          .setCustomId(`cadet_page:${safePage + 1}`)
          .setLabel('Next ▶')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(disabled || safePage >= totalPages - 1)
      )
    );
  } else {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# Total Cadets: ${entries.length} • Click a cadet button for full details`)
    );
  }

  return { components: [container], page: safePage };
}

/**
 * Builds a Components V2 Container for an individual cadet's ephemeral detail card.
 */
function buildCadetDetailContainer(entry) {
  const { cadet, live, status, emoji } = entry;

  let statusText = '🔴 **Not in faction** *(Kicked / Left)*';
  let accentColor = 0xe74c3c;

  if (status === 'online') {
    statusText = '🟢 **Online in-game**';
    accentColor = 0x2ecc71;
  } else if (status === 'offline') {
    statusText = `⚪ **Offline** (Last seen: ${formatImrpDate(live.last_seen_at)})`;
    accentColor = 0x95a5a6;
  }

  const ctoDueDisplay = cadet.ctoDueAt
    ? formatIsoToDiscord(cadet.ctoDueAt)
    : '`Not scheduled`';
  const hours2w = live?.hours_played_last_2_weeks ?? 'N/A';
  const phases = cadet.trainingPhases || {};
  const phaseKeys = Object.keys(phases).sort((a, b) => Number(a) - Number(b));
  const completedCount = phaseKeys.filter((k) => phases[k]?.completed).length;

  const phaseLines =
    phaseKeys.length > 0
      ? phaseKeys
          .map((pKey) => {
            const p = phases[pKey];
            if (!p?.completed) return `⬜ **Phase ${pKey}:** Pending`;

            const instructors =
              Array.isArray(p.instructorNames) && p.instructorNames.length > 0
                ? p.instructorNames.join(', ')
                : p.instructorName || 'Unknown';

            const notes = p.notes?.trim() ? `\n  └ Note: *${p.notes.trim()}*` : '';
            return `✅ **Phase ${pKey}:** Completed ${formatIsoToDiscord(p.completedAt)}\n  └ Instructor(s): \`${instructors}\`${notes}`;
          })
          .join('\n')
      : '*No training phases recorded.*';

  return new ContainerBuilder()
    .setAccentColor(accentColor)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `## ${emoji} ${cadet.name.replace(/_/g, ' ')}\n${statusText} • **Played (2w):** \`${hours2w}h\``
      )
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        [
          '**Record Info**',
          `• **Invited By:** \`${cadet.invitedBy || 'Unknown'}\``,
          `• **Date Invited:** \`${cadet.date || 'N/A'}\``,
          `• **Account Type:** \`${cadet.accountType || 'N/A'}\` • **SO:** ${cadet.isSO ? '`Yes`' : '`No`'}`,
          `• **Trainings:** \`${cadet.trainings || 'TBD'}\` • **CTO Exam:** ${ctoDueDisplay} • **Phases:** \`${completedCount}/${phaseKeys.length || 4}\``
        ].join('\n')
      )
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**Training Phases**\n${phaseLines}`)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# Message ID: ${cadet.messageId || 'N/A'}`)
    );
}

module.exports = {
  formatImrpDate,
  loadCadets,
  fetchFactionMembersMap,
  buildCadetEntries,
  buildCadetContainer,
  buildCadetDetailContainer
};
