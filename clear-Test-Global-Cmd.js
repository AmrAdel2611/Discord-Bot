const { Client, Events, GatewayIntentBits, REST, Routes } = require('discord.js');
require('dotenv').config();

const clientId = process.env.TEST_CLIENT_ID;
const token = process.env.TEST_TOKEN;

if (!clientId || !token) {
    const missing = [
        !clientId && 'TEST_CLIENT_ID',
        !token && 'TEST_TOKEN'
    ].filter(Boolean);

    console.error(`Missing required environment variable(s): ${missing.join(', ')}`);
    console.error('Add them to .env and run this script again.');
    process.exit(1);
}

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
const rest = new REST({ version: '10' }).setToken(token);

(async () => {
    try {
        await client.login(token);

        if (!client.isReady()) {
            await new Promise(resolve => client.once(Events.ClientReady, resolve));
        }

        const guildIds = [...client.guilds.cache.keys()];
        const failures = [];

        console.log(`Clearing global commands and guild commands in ${guildIds.length} guild(s)...`);

        try {
            await rest.put(Routes.applicationCommands(clientId), { body: [] });
            console.log('Cleared global commands.');
        } catch (error) {
            failures.push('global commands');
            console.error('Failed to clear global commands:', error);
        }

        for (const guildId of guildIds) {
            try {
                await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body: [] });
                console.log(`Cleared guild commands in ${guildId}.`);
            } catch (error) {
                failures.push(`guild ${guildId}`);
                console.error(`Failed to clear guild commands in ${guildId}:`, error);
            }
        }

        if (failures.length > 0) {
            console.error(`Cleanup incomplete. Failed to clear: ${failures.join(', ')}`);
            process.exitCode = 1;
        } else {
            console.log('All global and guild-specific commands were cleared.');
        }
    } catch (error) {
        console.error('Command cleanup failed:', error);
        process.exitCode = 1;
    } finally {
        client.destroy();
    }
})();
