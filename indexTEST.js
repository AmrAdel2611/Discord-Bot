const { Client, GatewayIntentBits, Collection } = require('discord.js');
require('dotenv').config();
const fs = require('fs');
const { scheduleDailyBlacklistSync } = require('./utils/blacklistApi');
const { scheduleCtoMonitoring } = require('./utils/ctoMonitor');
const { handleDetectorButton, handleDetectorPlayerIdInteraction } = require('./utils/detectorSys');
const { hasCommandAccess } = require('./utils/commandPerms');

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMessageReactions
    ]
});

// Load slash commands
client.commands = new Collection();
const commandFiles = fs.readdirSync('./commands').filter(file => file.endsWith('.js'));

for (const file of commandFiles) {
    const command = require(`./commands/${file}`);
    client.commands.set(command.data.name, command);
}

console.log("✅ Loaded Commands:", [...client.commands.keys()]);

client.once('ready', async () => {
    console.log(`🟢 Logged in: ${client.user.tag}`);
    scheduleDailyBlacklistSync(client);
    scheduleCtoMonitoring(client);
});

process.on('SIGINT', async () => {
    console.log(`🔴 Logged out: ${client.user.tag}`);
    process.exit(0);
});

// Slash command interaction handler
client.on('interactionCreate', async interaction => {
    try {
        if (await handleDetectorButton(interaction)) return;
        if (await handleDetectorPlayerIdInteraction(interaction)) return;
    } catch (error) {
        console.error('❌ Detector interaction error:', error);
        if (!interaction.replied && !interaction.deferred) {
            await interaction.reply({ content: 'An error occurred handling that button.', ephemeral: true });
        }
        return;
    }

    if (interaction.isButton()) {
        const commandName = interaction.customId.split(':')[0];
        const command = client.commands.get(commandName);
        if (command?.handleButton) {
            await command.handleButton(interaction);
        }
        return;
    }

    if (interaction.isAnySelectMenu()) {
        const commandName = interaction.customId.split(':')[0];
        const command = client.commands.get(commandName);
        if (command?.handleSelectMenu) {
            await command.handleSelectMenu(interaction);
        }
        return;
    }

    if (interaction.isModalSubmit()) {
        const commandName = interaction.customId.split(':')[0];
        const command = client.commands.get(commandName);
        if (command?.handleModal) {
            await command.handleModal(interaction);
        }
        return;
    }

    if (interaction.isAutocomplete()) {
        const command = client.commands.get(interaction.commandName);
        if (command && command.autocomplete) {
            await command.autocomplete(interaction);
        }
        return;
    }
    
    if (!interaction.isCommand()) return;

    if (!interaction.inGuild()) {
        return interaction.reply({content: "❌ This command can only be used within a server."});
    }


    const command = client.commands.get(interaction.commandName);
    if (!command) {
        console.log(`⚠️ Command not found: ${interaction.commandName}`);
        return interaction.reply({ content: "Command not recognized!", ephemeral: true });
    }

    const access = hasCommandAccess(interaction, command.data.name);
    if (!access.allowed) {
        return interaction.reply({ content: `❌ ${access.reason}`, ephemeral: true });
    }

    try {
        await command.execute(interaction);
    } catch (error) {
        console.error("❌ Error executing command:", error);
        await interaction.reply({ content: "An error occurred while executing the command.", ephemeral: true });
    }
});

// Load event listeners
const eventFiles = fs.readdirSync('./handlers').filter(file => file.endsWith('.js'));

for (const file of eventFiles) {
    const event = require(`./handlers/${file}`);
    client.on(event.name, (...args) => event.execute(...args));
}



client.login(process.env.TEST_TOKEN);
