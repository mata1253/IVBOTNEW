const express = require("express");
const { Client, Events, GatewayIntentBits, REST, Routes, EmbedBuilder, MessageFlags } = require('discord.js');

const PORT = 5000;
const GUILD_ID = '907661751749857310';
const MIN_ROLE_ID = '907729752712957962';
const ANNOUNCEMENT_ROLE_ID = '908052608479031306';
const MAXWELL_ROLE_ID = '1364701444925689897';
const LOG_CHANNEL_ID = '1456810617565610157';
const THUMBNAIL_URL = 'https://tr.rbxcdn.com/180DAY-22da0f12ef90af963889c5f90af64e11/150/150/Image/Webp/noFilter';
const ANTI_SPAM_EXEMPT_ROLE_ID = '907729752712957962'; // Role that ignores anti-spam (and above)

// In-memory anti-spam storage
const messageHistory = new Map();

// In-memory whitelist (resets if bot restarts)
const whitelist = new Set();

const app = express();
app.use(express.json());

app.get('/', (req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.setHeader('Cache-Control', 'no-cache');
  res.send(`<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8">
    <title>Discord Bot Status</title>
    <style>
      body { font-family: Arial, sans-serif; margin: 40px; }
      .status { padding: 20px; background: #f0f0f0; border-radius: 5px; }
    </style>
  </head>
  <body>
    <h1>Discord Bot Status</h1>
    <div class="status">
      <p>Bot is running!</p>
      <p>Account Age Gate: 30 Days Active</p>
    </div>
  </body>
</html>`);
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on port ${PORT}`);
});

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildBans // Added for banning capabilities
  ]
});

const commands = [
  {
    name: 'whitelist',
    description: 'Bypass the age gate for a specific username.',
    options: [
      {
        name: 'username',
        type: 3,
        description: 'The exact Discord username (not display name).',
        required: true,
      },
    ],
  },
  {
    name: 'trainingpoll',
    description: 'Post a training poll shout.',
    options: [
      { name: 'host', type: 3, description: 'Name of the host.', required: true },
      { name: 'time-of-training', type: 3, description: 'Time when the training will take place', required: true },
      { name: 'notes', type: 3, description: 'Notes.', required: true },
    ],
  },
  {
    name: 'training',
    description: 'Post a training shout.',
    options: [
      { name: 'host', type: 3, description: 'Name of the host.', required: true },
      { name: 'link', type: 3, description: 'Link to the private server.', required: true },
      { name: 'notes', type: 3, description: 'Additional notes.', required: true },
      { name: 'role', type: 8, description: 'The role that will be pinged.', required: true },
    ],
  },
  {
    name: 'raid',
    description: 'Post a raid shout.',
    options: [
      { name: 'clan-being-raided', type: 3, description: 'Clan being raided.', required: true },
      { name: 'time', type: 3, description: 'Time of the raid.', required: true },
      { name: 'link', type: 3, description: 'Link to the private server.', required: true },
      { name: 'role', type: 8, description: 'The role that will be pinged.', required: true },
    ],
  },
];

// --- AUTO BAN LOGIC ---
client.on(Events.GuildMemberAdd, async (member) => {
  const thirtyDaysInMs = 30 * 24 * 60 * 60 * 1000;
  const accountAge = Date.now() - member.user.createdTimestamp;

  // Check if whitelisted
  if (whitelist.has(member.user.username)) {
    console.log(`Whitelisted user ${member.user.username} bypassed age gate.`);
    return;
  }

  if (accountAge < thirtyDaysInMs) {
    try {
      // 1. Ban the member
      await member.ban({ reason: 'IVY Security: Account age under 30 days.' });

      // 2. Log to the specified channel
      const logChannel = member.guild.channels.cache.get(LOG_CHANNEL_ID);
      if (logChannel) {
        const logEmbed = new EmbedBuilder()
          .setTitle('🛡️ Auto-Ban Executed')
          .setDescription(`A user was banned for failing the account age requirement.`)
          .setColor(0xFF0000)
          .addFields(
            { name: 'User', value: `**${member.user.tag}** (${member.id})`, inline: true },
            { name: 'Account Created', value: `<t:${Math.floor(member.user.createdTimestamp / 1000)}:R>`, inline: true }
          )
          .setTimestamp();

        await logChannel.send({ embeds: [logEmbed] });
      }
    } catch (err) {
      console.error('Failed to auto-ban or log:', err);
    }
  }
});

client.once(Events.ClientReady, async (c) => {
  console.log(`Ready! Logged in as ${c.user.tag}`);
  const rest = new REST({ version: '10' }).setToken(process.env.token);
  try {
    const data = await rest.put(
      Routes.applicationGuildCommands(client.user.id, GUILD_ID),
      { body: commands },
    );
    console.log(`Registered ${data.length} commands.`);
  } catch (error) {
    console.error('Error registering commands:', error);
  }
});

client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot || !message.guild) return;

  // --- ANTI-SPAM LOGIC ---
  const member = message.member;
  const exemptRole = message.guild.roles.cache.get(ANTI_SPAM_EXEMPT_ROLE_ID);
  
  const EXCLUDED_ROLES = ['1364696078477164674', '1364714246172311592'];
  
  // Check if member is exempt (has the role or position is higher)
  const isExempt = member.roles.cache.some(role => {
    if (EXCLUDED_ROLES.includes(role.id)) return false;
    return role.id === ANTI_SPAM_EXEMPT_ROLE_ID || (exemptRole && role.position >= exemptRole.position);
  });

  if (!isExempt) {
    const userId = message.author.id;
    const now = Date.now();
    const userLog = messageHistory.get(userId) || { lastContent: '', count: 0, lastTime: 0, hugeCount: 0, timestamps: [] };

    // 1. Huge Message Check (e.g., > 1000 chars)
    if (message.content.length > 500) {
      await message.delete().catch(() => {});
      try {
        const duration = 60 * 60 * 1000; // 60 minutes
        
        if (!member.manageable) {
          console.warn(`Cannot timeout ${member.user.tag}: higher role or missing permissions.`);
          return;
        }

        await member.timeout(duration, 'IVY Security: Sending an excessively large message.');
        await message.channel.send(`⚠️ ${message.author}, you have been muted for 60 minutes for sending a massive message.`);
        
        // Log the action
        const logChannel = message.guild.channels.cache.get(LOG_CHANNEL_ID);
        if (logChannel) {
          const logEmbed = new EmbedBuilder()
            .setTitle('🔇 User Muted (Huge Message)')
            .setColor(0xFFA500)
            .addFields(
              { name: 'User', value: `${message.author.tag} (${message.author.id})`, inline: true },
              { name: 'Duration', value: '60 Minutes', inline: true },
              { name: 'Reason', value: 'Huge Message (>500 chars)', inline: true }
            )
            .setTimestamp();
          await logChannel.send({ embeds: [logEmbed] });
        }
        return;
      } catch (err) { console.error('Spam timeout failed:', err); }
    }

    // 2. Fast Message Spam Check (5 messages regardless of content)
    userLog.timestamps = (userLog.timestamps || []).filter(t => now - t < 5000);
    userLog.timestamps.push(now);
    messageHistory.set(userId, userLog);

    if (userLog.timestamps.length >= 5) {
      await message.delete().catch(() => {});
      try {
        const duration = 60 * 60 * 1000; // 60 minutes
        
        if (!member.manageable) {
          console.warn(`Cannot timeout ${member.user.tag}: higher role or missing permissions.`);
          return;
        }

        await member.timeout(duration, 'IVY Security: Sending messages too quickly.');
        await message.channel.send(`⚠️ ${message.author}, you have been muted for 60 minutes for spamming messages too fast.`);
        messageHistory.delete(userId);

        // Log the action
        const logChannel = message.guild.channels.cache.get(LOG_CHANNEL_ID);
        if (logChannel) {
          const logEmbed = new EmbedBuilder()
            .setTitle('🔇 User Muted (Fast Messaging)')
            .setColor(0xFFA500)
            .addFields(
              { name: 'User', value: `${message.author.tag} (${message.author.id})`, inline: true },
              { name: 'Duration', value: '60 Minutes', inline: true },
              { name: 'Reason', value: '5 Messages in 5 seconds', inline: true }
            )
            .setTimestamp();
          await logChannel.send({ embeds: [logEmbed] });
        }
      } catch (err) { console.error('Spam timeout failed:', err); }
      return;
    }
  }

  if (message.content === "iv") {
    message.channel.send("GLORY");
    return;
  }

  if (message.content === "maxwell") {
    message.channel.send({ content: `<@&${MAXWELL_ROLE_ID}>` });
    return;
  }

  if (message.content === "!links") {
    const embed = new EmbedBuilder()
      .setTitle("**IVY Clan Bulletin**")
      .setDescription("Links to everything currently in use by the IVY Clan.")
      .setColor("Purple")
      .setFooter({ text: "Property Of The IVY Clan" })
      .addFields(
        { name: "**IVY Clan Group Link**", value: "https://www.roblox.com/communities/10123672/Ivy-Republic#!/about", inline: false },
        { name: "**IVY Uniform**", value: "https://www.roblox.com/communities/10123672/Ivy-Republic#!/store", inline: false },
        { name: "**Mortem Metallum**", value: "https://www.roblox.com/games/8986335348/Mortem-Metallum", inline: false },
        { name: "**Mortem Clanning Hub**", value: "https://discord.gg/DUV4qtM6dn", inline: false },
      )
      .setThumbnail(THUMBNAIL_URL);

    message.channel.send({ embeds: [embed] });
  }
});

function hasRequiredRole(member, guild) {
  const minRoleObj = guild.roles.cache.get(MIN_ROLE_ID);
  return member.roles.cache.some((role) => {
    return role.id === MIN_ROLE_ID || (minRoleObj && role.position >= minRoleObj.position);
  });
}

client.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  if (!hasRequiredRole(interaction.member, interaction.guild)) {
    await interaction.reply({ content: 'You do not have permission to use this command.', ephemeral: true });
    return;
  }

  // Handle Whitelist Command
  if (interaction.commandName === 'whitelist') {
    const userToWhitelist = interaction.options.getString('username');
    whitelist.add(userToWhitelist);
    await interaction.reply({ content: `✅ Whitelisted **${userToWhitelist}**. They can join regardless of account age.` });
  }

  if (interaction.commandName === 'trainingpoll') {
    await handleTrainingPoll(interaction);
  } else if (interaction.commandName === 'training') {
    await handleTraining(interaction);
  } else if (interaction.commandName === 'raid') {
    await handleRaid(interaction);
  }
});

// --- COMMAND HANDLERS ---

async function handleTrainingPoll(interaction) {
  const host = interaction.options.getString('host');
  const timeOfTraining = interaction.options.getString('time-of-training');
  const notes = interaction.options.getString('notes');

  const eventEmbed = new EmbedBuilder()
    .setAuthor({ name: 'IVY CLAN', iconURL: THUMBNAIL_URL })
    .setTitle('TRAINING POLL')
    .setDescription('A new training session is being proposed! React below to vote.')
    .setThumbnail(THUMBNAIL_URL)
    .setColor(0x9B59B6)
    .addFields(
      { name: '\u200B', value: '───────────────────────', inline: false },
      { name: 'HOST', value: `\`\`\`${host}\`\`\``, inline: true },
      { name: 'TIME', value: `\`\`\`${timeOfTraining}\`\`\``, inline: true },
      { name: 'NOTES', value: `\`\`\`${notes}\`\`\``, inline: false },
      { name: '\u200B', value: '───────────────────────', inline: false },
    )
    .setFooter({ text: 'IVY Clan Official', iconURL: THUMBNAIL_URL })
    .setTimestamp();

  try {
    const reply = await interaction.reply({ embeds: [eventEmbed], fetchReply: true });
    await reply.react('✅');
    await reply.react('❌');
    await interaction.channel.send({ content: `<@&${ANNOUNCEMENT_ROLE_ID}>` });
  } catch (error) {
    console.error('Error in trainingpoll:', error);
  }
}

async function handleTraining(interaction) {
  const host = interaction.options.getString('host');
  const link = interaction.options.getString('link');
  const notes = interaction.options.getString('notes');
  const roleToPing = interaction.options.getRole('role');

  const trainingEmbed = new EmbedBuilder()
    .setAuthor({ name: 'IVY CLAN', iconURL: THUMBNAIL_URL })
    .setTitle('TRAINING SESSION')
    .setDescription('A training session is now active!')
    .setThumbnail(THUMBNAIL_URL)
    .setColor(0x9B59B6)
    .addFields(
      { name: 'HOST', value: `\`\`\`${host}\`\`\``, inline: true },
      { name: 'LINK', value: `[Click to Join](${link})`, inline: true },
      { name: 'NOTES', value: `\`\`\`${notes}\`\`\``, inline: false },
    )
    .setFooter({ text: 'IVY Clan Official', iconURL: THUMBNAIL_URL })
    .setTimestamp();

  await interaction.reply({ embeds: [trainingEmbed] });
  await interaction.channel.send({ content: `<@&${roleToPing.id}>` });
}

async function handleRaid(interaction) {
  const clanBeingRaided = interaction.options.getString('clan-being-raided');
  const time = interaction.options.getString('time');
  const link = interaction.options.getString('link');
  const roleToPing = interaction.options.getRole('role');

  const raidEmbed = new EmbedBuilder()
    .setAuthor({ name: 'IVY CLAN', iconURL: THUMBNAIL_URL })
    .setTitle('RAID ANNOUNCEMENT')
    .setThumbnail(THUMBNAIL_URL)
    .setColor(0xFF0000)
    .addFields(
      { name: 'TARGET', value: `\`\`\`${clanBeingRaided}\`\`\``, inline: true },
      { name: 'TIME', value: `\`\`\`${time}\`\`\``, inline: true },
      { name: 'LINK', value: `[Click to Join](${link})`, inline: false },
    )
    .setFooter({ text: 'IVY Clan Official', iconURL: THUMBNAIL_URL })
    .setTimestamp();

  await interaction.reply({ embeds: [raidEmbed] });
  await interaction.channel.send({ content: `<@&${roleToPing.id}>` });
}

client.login(process.env.token);
