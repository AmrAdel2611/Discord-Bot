const { SlashCommandBuilder, ComponentType, MessageFlags } = require('discord.js');
const { getCommandRole } = require('../utils/guildConfig');
const {
  loadCadets,
  fetchFactionMembersMap,
  buildCadetEntries,
  buildCadetContainer,
  buildCadetDetailContainer
} = require('../utils/cadetAutoListManagement'); // adjust path if needed

module.exports = {
  data: new SlashCommandBuilder()
    .setName('listcadets')
    .setDescription('View interactive cadet activity status (Components V2)'),

  async execute(interaction) {
    // 0. Role check
    const roleId = getCommandRole(interaction.guildId, 'training_officer');
    if (!roleId) {
      return interaction.reply({
        content: 'The `/listcadets` command has not been configured for this server.',
        ephemeral: true
      });
    }

    if (!interaction.member.roles.cache.has(roleId)) {
      return interaction.reply({
        content: 'You do not have the role required to use `/listcadets`.',
        ephemeral: true
      });
    }

    await interaction.deferReply();

    try {
      // 1. Load cadets + live faction API data
      const cadets = loadCadets('./invite_logs.json');
      const memberMap = await fetchFactionMembersMap(process.env.IMRP_ACCESS_TOKEN);
      const entries = buildCadetEntries(cadets, memberMap);

      const entryLookup = new Map(
        entries.map((entry) => [entry.cadet.messageId || entry.key, entry])
      );

      // 2. Send initial Components V2 container
      let currentPage = 0;
      const initial = buildCadetContainer(entries, currentPage);

      const message = await interaction.editReply({
        components: initial.components,
        flags: MessageFlags.IsComponentsV2
      });

      // 3. Button interaction collector (5 min)
      const collector = message.createMessageComponentCollector({
        componentType: ComponentType.Button,
        time: 5 * 60 * 1000
      });

      collector.on('collect', async (btnInteraction) => {
        const { customId } = btnInteraction;

        if (customId.startsWith('cadet_page:')) {
          currentPage = Number(customId.split(':')[1]);
          const updated = buildCadetContainer(entries, currentPage);
          return btnInteraction.update({
            components: updated.components,
            flags: MessageFlags.IsComponentsV2
          });
        }

        if (customId.startsWith('cadet_view:')) {
          const lookupId = customId.slice('cadet_view:'.length);
          const entry = entryLookup.get(lookupId);

          if (!entry) {
            return btnInteraction.reply({
              content: 'Could not find details for that cadet.',
              ephemeral: true
            });
          }

          return btnInteraction.reply({
            components: [buildCadetDetailContainer(entry)],
            flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral
          });
        }
      });

      collector.on('end', async () => {
        try {
          const expired = buildCadetContainer(entries, currentPage, { disabled: true });
          await interaction.editReply({
            components: expired.components,
            flags: MessageFlags.IsComponentsV2
          });
        } catch {
          // Message may have been deleted
        }
      });
    } catch (err) {
      console.error('listcadets command error:', err);
      await interaction.editReply({ content: `❌ ${err.message}` });
    }
  }
};
