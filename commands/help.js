const { EmbedBuilder, SlashCommandBuilder } = require('discord.js');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('help')
        .setDescription('Learn how to use the San Andreas Police Academy bot'),

    async execute(interaction) {
        const helpEmbed = new EmbedBuilder()
            .setTitle('San Andreas Police Academy Bot')
            .setDescription('Use these commands to manage trainee records and training logs.')
            .addFields(
                {
                    name: 'Training Modules',
                    value: [
                        '`/training` - Post a training completion review.',
                        '`/training-remove` - Undo a training completion and stop CTO notifications.',
                        '`/cto` - Post a CTO exam result and close passed records.',
                    ].join('\n')
                },
                {
                    name: 'Training Officer Commands',
                    value: [
                        '`/cadets edit` - Update a cadet record, name, PR, MAIN/ALT, or UCP.',
                        '`/fire` - Post a disciplinary firing note in a cadet thread.',
                        '`/resign` - Post a resignation notice and close the cadet thread.',
                        '`/reenlist` - Post a reenlistment note in a cadet thread.',
                        '`/strike add/list/roster/search/remove/clear` - Manage cadet strikes. New strikes need three Training Officer votes in the cadet thread; each denial vote requires a reason, and votes can be changed while pending.'
                    ].join('\n')
                },
                {
                    name: 'SAPA Command Role Commands',
                    value: [
                        '`/instructor add/remove/alias` - Manage instructor names and aliases used for performance tracking.',
                        '`/performance` - View invite and CTO pass totals by instructor.',
                        '`/blacklist add/remove/search` - Manage the blacklist and view logs for blacklisted users.',
                        '`/update` - Normalize bot JSON files, re-sync invite records, and verify setrank requests.',
                        '`/refreshlogs` - Manually import recent invite logs into the cadet forum. Please don\'t use this command unless you are sure there are OLD logs to import.'

                    ].join('\n')
                },
                {
                    name: 'How It Works',
                    value: 'Select a trainee by exact name when prompted, then provide the requested officer, rank, and result information. Results are posted to the trainee forum thread.'
                },
                {
                    name: 'Need Access?',
                    value: [
                        'The **Training Officer** or **Command** role can use `/cadets`, `/cto`, `/fire`, `/resign`, `/reenlist`, `/training`, `/training-remove`, `/performance`, `/blacklist`, and `/strike`.',
                        'The **Command** role is required for `/refreshlogs`, `/update`, and `/instructor`.',
                        'If you need access to either role, please contact a bot administrator.'
                    ].join('\n')
                }
            )
            .setColor(0x2f855a)
            .setFooter({ text: 'San Andreas Police Academy' });

        return interaction.reply({ embeds: [helpEmbed], ephemeral: true });
    }
};