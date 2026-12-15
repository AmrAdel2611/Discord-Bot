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
                        '`/training` - Log SAPA Field Training phases sequentially: 2.1.1 Garage Setup & Radio Discipline (10 min); 2.1.2 Routine Traffic Stop (10-55) & Friction (15 min); 2.1.3 Use of Force Continuum Drill (15 min); 2.1.4 Felony Arrest, Gunfight & Garage Processing (20 min). Phase 4 records the 2.1.5 Instructor Evaluation Scorecard as passed and activates the 12-hour CTO window.',
                        'To log several phases in one session, choose the first incomplete `phase` and set `through_phase` to the final phase. Each phase is saved, and one scorecard notice shows completed phases as PASS and remaining phases as TO BE DONE. Add optional instructor notes if needed.',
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
                        '`/cto-config` - Choose whether CTO exams require all four field training phases.',
                        '`/performance` - View invite and CTO pass totals by instructor.',
                        '`/blacklist add/remove/search` - Manage the blacklist and view logs for blacklisted users.',
                        '`/update` - Normalize bot JSON files, re-sync invite records, and verify setrank requests.',
                        '`/refreshlogs` - Manually import recent invite logs into the cadet forum. Please don\'t use this command unless you are sure there are OLD logs to import.'

                    ].join('\n')
                },
                {
                    name: 'How It Works',
                    value: 'Select a trainee by exact name when prompted, then provide the requested officer, phase, and result information. Training records and progress are posted to the trainee forum thread.'
                },
                {
                    name: 'Need Access?',
                    value: [
                        'The **Training Officer** or **Command** role can use `/cadets`, `/cto`, `/fire`, `/resign`, `/reenlist`, `/training`, `/training-remove`, `/performance`, `/blacklist`, and `/strike`.',
                        'The **Command** role is required for `/refreshlogs`, `/update`, `/instructor`, and `/cto-config`.',
                        'If you need access to either role, please contact a bot administrator.'
                    ].join('\n')
                }
            )
            .setColor(0x2f855a)
            .setFooter({ text: 'San Andreas Police Academy' });

        return interaction.reply({ embeds: [helpEmbed], ephemeral: true });
    }
};