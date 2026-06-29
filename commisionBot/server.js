import "dotenv/config";
import express from "express";
import multer from "multer";
import fs from "fs";
import {
  Client,
  GatewayIntentBits,
  Partials,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  REST,
  Routes,
  SlashCommandBuilder
} from "discord.js";
import db from "./db.js";

const app = express();
app.use(express.json());
app.use(express.static("public"));

const MAX_QUEUE_SLOTS = 5;

const upload = multer({
  dest: "uploads/",
  limits: {
    files: 10,
    fileSize: 100 * 1024 * 1024
  }
});

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.DirectMessages,
    GatewayIntentBits.MessageContent
  ],
  partials: [Partials.Channel]
});

const activeInquiryByAdmin = new Map();
const activeInquiryByCustomer = new Map();
const pendingFinalDeliveryByAdmin = new Map();

function isAdmin(interaction) {
  return interaction.member?.roles?.cache?.has(process.env.ADMIN_ROLE_ID);
}

function getOrder(id) {
  return db.prepare("SELECT * FROM orders WHERE id = ?").get(id);
}

function updateStatus(id, status) {
  db.prepare("UPDATE orders SET status = ? WHERE id = ?").run(status, id);
  return getOrder(id);
}

function getActiveQueueCount() {
  return db.prepare(`
    SELECT COUNT(*) as count FROM orders
    WHERE status IN ('pending', 'accepted', 'changes_needed')
  `).get().count;
}

async function findMemberByUsername(username) {
  const channel = await client.channels.fetch(process.env.ORDER_CHANNEL_ID);
  const guild = channel.guild;
  const clean = username.replace("@", "").trim().toLowerCase();

  const members = await guild.members.fetch({
    query: clean,
    limit: 10
  });

  return members.find(member => {
    const user = member.user;
    return (
      user.username.toLowerCase() === clean ||
      user.tag.toLowerCase() === clean ||
      member.displayName.toLowerCase() === clean
    );
  });
}

function statusColor(status) {
  if (status === "pending") return 0xffd966;
  if (status === "accepted") return 0x7aa2ff;
  if (status === "declined") return 0xff5c5c;
  if (status === "completed") return 0x57f287;
  if (status === "changes_needed") return 0xffb347;
  if (status === "cancelled") return 0x777777;
  return 0xffffff;
}

function statusText(status) {
  if (status === "pending") return "🟡 Pending Review";
  if (status === "accepted") return "🔵 In Progress";
  if (status === "declined") return "🔴 Declined";
  if (status === "completed") return "🟢 Completed";
  if (status === "changes_needed") return "🟠 Changes Needed";
  if (status === "cancelled") return "⚫ Cancelled";
  return status;
}

function orderEmbed(order) {
  return new EmbedBuilder()
    .setTitle("🌙 Dylan's Commissions")
    .setDescription(`**Order #${order.id}**`)
    .setColor(statusColor(order.status))
    .addFields(
      { name: "Status", value: statusText(order.status), inline: false },
      { name: "Queue", value: `${getActiveQueueCount()} / ${MAX_QUEUE_SLOTS} slots`, inline: true },
      { name: "Discord", value: `${order.discordUsername || "Unknown"}\n${order.discordId}`, inline: true },
      { name: "Roblox Username", value: order.robloxUsername || "Not provided", inline: true },
      { name: "Category", value: order.category, inline: true },
      { name: "Budget", value: order.budget || "Not provided", inline: true },
      { name: "Deadline", value: order.deadline || "Not provided", inline: true },
      { name: "Description", value: order.description.slice(0, 1000), inline: false },
      { name: "References", value: order.referencesText || "None", inline: false }
    )
    .setTimestamp();
}

function reviewButtons(orderId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`admin_accept_${orderId}`)
      .setLabel("Accept")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`admin_decline_${orderId}`)
      .setLabel("Decline")
      .setStyle(ButtonStyle.Danger)
  );
}

function progressButtons(orderId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`admin_complete_${orderId}`)
      .setLabel("Complete")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`admin_cancel_${orderId}`)
      .setLabel("Cancel")
      .setStyle(ButtonStyle.Secondary)
  );
}

function customerButtons(orderId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`customer_satisfied_${orderId}`)
      .setLabel("Satisfied")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`customer_changes_${orderId}`)
      .setLabel("Needs Changes")
      .setStyle(ButtonStyle.Secondary)
  );
}

async function sendFinalDelivery(adminId, finalMessage = "") {
  const delivery = pendingFinalDeliveryByAdmin.get(adminId);

  if (!delivery) {
    return { ok: false, message: "❌ You do not have a pending final delivery. Click Complete on an order first." };
  }

  const order = getOrder(delivery.orderId);

  if (!order) {
    return { ok: false, message: "❌ Order not found." };
  }

  if (!delivery.files.length) {
    return { ok: false, message: "❌ Upload at least one final file before finalizing." };
  }

  const customer = await client.users.fetch(order.discordId);

  await customer.send({
    content:
      `🌙 Your commission **Order #${order.id}** is finished!\n\n` +
      `${finalMessage ? `**Message from Dylan:**\n${finalMessage}\n\n` : ""}` +
      `Please download the file(s), test them, and choose an option below.`,
    files: delivery.files,
    components: [customerButtons(order.id)]
  });

  pendingFinalDeliveryByAdmin.delete(adminId);

  return { ok: true, message: `✅ Final files sent to customer for Order #${order.id}.` };
}

async function registerCommands() {
  const commands = [
    new SlashCommandBuilder()
      .setName("resetcommissions")
      .setDescription("Reset all commission orders and restart order numbers.")
      .toJSON(),

    new SlashCommandBuilder()
      .setName("queue")
      .setDescription("Check current commission queue.")
      .toJSON(),

    new SlashCommandBuilder()
      .setName("finalize")
      .setDescription("Send final commission files to the customer.")
      .addIntegerOption(option =>
        option
          .setName("orderid")
          .setDescription("The order number.")
          .setRequired(false)
      )
      .addStringOption(option =>
        option
          .setName("message")
          .setDescription("Optional message to send with the final files.")
          .setRequired(false)
      )
      .toJSON(),

    new SlashCommandBuilder()
      .setName("orderinquiry")
      .setDescription("Start or stop a DM inquiry with a commission customer.")
      .addIntegerOption(option =>
        option
          .setName("orderid")
          .setDescription("The order number.")
          .setRequired(true)
      )
      .addStringOption(option =>
        option
          .setName("mode")
          .setDescription("Start or stop the inquiry.")
          .setRequired(true)
          .addChoices(
            { name: "start", value: "start" },
            { name: "stop", value: "stop" }
          )
      )
      .toJSON()
  ];

  const rest = new REST({ version: "10" }).setToken(process.env.DISCORD_TOKEN);

  await rest.put(
    Routes.applicationCommands(client.user.id),
    { body: commands }
  );

  console.log("Slash commands registered.");
}

app.get("/api/queue", (req, res) => {
  const queueCount = getActiveQueueCount();

  res.json({
    current: queueCount,
    max: MAX_QUEUE_SLOTS,
    full: queueCount >= MAX_QUEUE_SLOTS
  });
});

app.post("/api/order", upload.array("referenceFiles", 10), async (req, res) => {
  try {
    const {
      discordUsername,
      robloxUsername,
      category,
      description,
      budget,
      deadline
    } = req.body;

    if (!discordUsername || !category || !description) {
      return res.status(400).json({ error: "Missing required fields." });
    }

    if (getActiveQueueCount() >= MAX_QUEUE_SLOTS) {
      return res.status(409).json({
        error: "Commissions are full right now. Queue is 5/5."
      });
    }

    const member = await findMemberByUsername(discordUsername);

    if (!member) {
      return res.status(404).json({
        error: "I couldn't find that Discord username in your server."
      });
    }

    const discordId = member.user.id;

    const activeOrder = db.prepare(`
      SELECT * FROM orders
      WHERE discordId = ?
      AND status IN ('pending', 'accepted', 'changes_needed')
    `).get(discordId);

    if (activeOrder) {
      return res.status(409).json({
        error: `You already have an active order: #${activeOrder.id}`
      });
    }

    const uploadedText = req.files?.length
      ? `${req.files.length} reference file(s) uploaded.`
      : "No reference files uploaded.";

    const result = db.prepare(`
      INSERT INTO orders
      (discordId, discordUsername, robloxUsername, category, description, referencesText, budget, deadline)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      discordId,
      member.user.tag,
      robloxUsername || "",
      category,
      description,
      uploadedText,
      budget || "",
      deadline || ""
    );

    const order = getOrder(result.lastInsertRowid);
    const channel = await client.channels.fetch(process.env.ORDER_CHANNEL_ID);

    const files = (req.files || []).map(file => ({
      attachment: file.path,
      name: file.originalname
    }));

    const message = await channel.send({
      embeds: [orderEmbed(order)],
      components: [reviewButtons(order.id)],
      files
    });

    for (const file of req.files || []) {
      fs.unlinkSync(file.path);
    }

    db.prepare("UPDATE orders SET messageId = ?, channelId = ? WHERE id = ?")
      .run(message.id, channel.id, order.id);

    res.json({ success: true, orderId: order.id });
  } catch (err) {
    console.error(err);

    for (const file of req.files || []) {
      if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
    }

    res.status(500).json({ error: "Server error." });
  }
});

client.on("interactionCreate", async interaction => {
  if (interaction.isChatInputCommand()) {
    if (interaction.commandName === "resetcommissions") {
      if (!isAdmin(interaction)) {
        return interaction.reply({
          content: "❌ You do not have permission to use this command.",
          ephemeral: true
        });
      }

      db.prepare("DELETE FROM orders").run();
      db.prepare("DELETE FROM sqlite_sequence WHERE name = 'orders'").run();

      return interaction.reply({
        content: "✅ All commissions have been reset. Order numbers now restart at #1.",
        ephemeral: true
      });
    }

    if (interaction.commandName === "queue") {
      return interaction.reply({
        content: `🌙 Current queue: **${getActiveQueueCount()}/${MAX_QUEUE_SLOTS}** slots filled.`,
        ephemeral: true
      });
    }

    if (interaction.commandName === "finalize") {
      const typedOrderId = interaction.options.getInteger("orderid");
      const finalMessage = interaction.options.getString("message") || "";
      const delivery = pendingFinalDeliveryByAdmin.get(interaction.user.id);

      if (typedOrderId && (!delivery || delivery.orderId !== typedOrderId)) {
        return interaction.reply({
          content: `❌ You have not uploaded files for Order #${typedOrderId}. Click Complete first, then upload files in my DM.`,
          ephemeral: true
        });
      }

      try {
        const result = await sendFinalDelivery(interaction.user.id, finalMessage);

        return interaction.reply({
          content: result.message,
          ephemeral: true
        });
      } catch (err) {
        console.error(err);

        return interaction.reply({
          content: "❌ I could not send the final files. The customer may have DMs closed, or a file may be too large.",
          ephemeral: true
        });
      }
    }

    if (interaction.commandName === "orderinquiry") {
      if (!isAdmin(interaction)) {
        return interaction.reply({
          content: "❌ You do not have permission to use this command.",
          ephemeral: true
        });
      }

      const orderId = interaction.options.getInteger("orderid");
      const mode = interaction.options.getString("mode");
      const order = getOrder(orderId);

      if (!order) {
        return interaction.reply({
          content: "❌ Order not found.",
          ephemeral: true
        });
      }

      if (mode === "stop") {
        activeInquiryByAdmin.delete(interaction.user.id);
        activeInquiryByCustomer.delete(order.discordId);

        return interaction.reply({
          content: `✅ Inquiry for Order #${order.id} stopped.`,
          ephemeral: true
        });
      }

      try {
        const customer = await client.users.fetch(order.discordId);
        const admin = interaction.user;

        activeInquiryByAdmin.set(admin.id, {
          orderId: order.id,
          customerId: customer.id
        });

        activeInquiryByCustomer.set(customer.id, {
          orderId: order.id,
          adminId: admin.id
        });

        await admin.send(
          `🌙 Inquiry started for **Order #${order.id}**.\n\nAnything you send here will be forwarded to the customer.\n\nType \`stop\` to end the inquiry.`
        );

        await customer.send(
          `🌙 Dylan has opened an inquiry about your commission **Order #${order.id}**.\n\nYou can reply here and it will be sent back to Dylan.`
        );

        return interaction.reply({
          content: `✅ Inquiry started for Order #${order.id}. Check your DMs with the bot.`,
          ephemeral: true
        });
      } catch (err) {
        console.error(err);

        return interaction.reply({
          content: "❌ I could not start the inquiry. Someone may have DMs closed.",
          ephemeral: true
        });
      }
    }
  }

  if (!interaction.isButton()) return;

  const parts = interaction.customId.split("_");
  const type = parts[0];
  const action = parts[1];
  const orderId = parts[2];

  const order = getOrder(orderId);

  if (!order) {
    return interaction.reply({
      content: "Order not found.",
      ephemeral: true
    });
  }

  if (type === "admin") {
    if (!isAdmin(interaction)) {
      return interaction.reply({
        content: "❌ You do not have permission to use this button.",
        ephemeral: true
      });
    }

    if (action === "accept") {
      const updated = updateStatus(orderId, "accepted");

      return interaction.update({
        embeds: [orderEmbed(updated)],
        components: [progressButtons(orderId)]
      });
    }

    if (action === "decline") {
      const updated = updateStatus(orderId, "declined");

      return interaction.update({
        embeds: [orderEmbed(updated)],
        components: []
      });
    }

    if (action === "cancel") {
      const updated = updateStatus(orderId, "cancelled");

      return interaction.update({
        embeds: [orderEmbed(updated)],
        components: []
      });
    }

    if (action === "complete") {
      try {
        const admin = interaction.user;

        pendingFinalDeliveryByAdmin.set(admin.id, {
          orderId: order.id,
          customerId: order.discordId,
          files: []
        });

        await admin.send(
          `🌙 Final delivery started for **Order #${order.id}**.\n\nUpload the final file(s) here in this DM.\n\nThen either use:\n\`/finalize orderid:${order.id} message:your message\`\n\nOr type in this DM:\n\`finalize hope ur happy with it\`\n\nType \`cancel delivery\` to cancel.`
        );

        return interaction.reply({
          content: "✅ Check your DMs with the bot and upload the final file(s).",
          ephemeral: true
        });
      } catch {
        return interaction.reply({
          content: "❌ I could not DM you. Check your DM privacy settings.",
          ephemeral: true
        });
      }
    }
  }

  if (type === "customer") {
    if (interaction.user.id !== order.discordId) {
      return interaction.reply({
        content: "❌ This is not your commission.",
        ephemeral: true
      });
    }

    if (action === "satisfied") {
      const updated = updateStatus(orderId, "completed");

      const channel = await client.channels.fetch(order.channelId);
      const message = await channel.messages.fetch(order.messageId);

      await message.edit({
        embeds: [orderEmbed(updated)],
        components: []
      });

      return interaction.update({
        content: `✅ Thank you! Order #${order.id} has been marked completed.`,
        components: []
      });
    }

    if (action === "changes") {
      const updated = updateStatus(orderId, "changes_needed");

      const channel = await client.channels.fetch(order.channelId);
      const message = await channel.messages.fetch(order.messageId);

      await message.edit({
        embeds: [orderEmbed(updated)],
        components: [progressButtons(order.id)]
      });

      return interaction.update({
        content: `🟠 Got it. Order #${order.id} has been marked as needing changes.`,
        components: []
      });
    }
  }
});

client.on("messageCreate", async message => {
  if (message.author.bot) return;
  if (message.guild) return;

  const pendingDelivery = pendingFinalDeliveryByAdmin.get(message.author.id);

  if (pendingDelivery) {
    if (message.content.toLowerCase() === "cancel delivery") {
      pendingFinalDeliveryByAdmin.delete(message.author.id);
      await message.reply("✅ Final delivery cancelled.");
      return;
    }

    if (message.content.toLowerCase().startsWith("finalize")) {
      const finalMessage = message.content.replace(/^finalize/i, "").trim();

      try {
        const result = await sendFinalDelivery(message.author.id, finalMessage);
        await message.reply(result.message);
      } catch (err) {
        console.error(err);
        await message.reply("❌ I could not send the final files.");
      }

      return;
    }

    if (message.attachments.size > 0) {
      for (const attachment of message.attachments.values()) {
        pendingDelivery.files.push({
          attachment: attachment.url,
          name: attachment.name || "final-file"
        });
      }

      pendingFinalDeliveryByAdmin.set(message.author.id, pendingDelivery);

      await message.reply(
        `✅ Saved ${message.attachments.size} file(s). Total saved: ${pendingDelivery.files.length}.\nWhen finished, type \`finalize your message here\` or use \`/finalize\`.`
      );

      return;
    }

    await message.reply(
      "📎 Upload your final file(s), then type `finalize your message here`. Type `cancel delivery` to cancel."
    );

    return;
  }

  const adminSession = activeInquiryByAdmin.get(message.author.id);
  const customerSession = activeInquiryByCustomer.get(message.author.id);

  if (adminSession) {
    if (message.content.toLowerCase() === "stop") {
      activeInquiryByAdmin.delete(message.author.id);
      activeInquiryByCustomer.delete(adminSession.customerId);

      await message.reply("✅ Inquiry stopped.");

      const customer = await client.users.fetch(adminSession.customerId);
      await customer.send(
        `🌙 Dylan has closed the inquiry for **Order #${adminSession.orderId}**.`
      );

      return;
    }

    const customer = await client.users.fetch(adminSession.customerId);

    await customer.send(
      `🌙 **Dylan's Commissions**\n\n**Dylan said:**\n${message.content}`
    );

    await message.reply("✅ Sent to customer.");
    return;
  }

  if (customerSession) {
    const admin = await client.users.fetch(customerSession.adminId);

    await admin.send(
      `🌙 **Order #${customerSession.orderId}**\n\n**User said:**\n${message.content}`
    );

    await message.reply("✅ Sent to Dylan.");
    return;
  }

  await message.reply("🌙 No active commission inquiry is open right now.");
});

client.once("clientReady", async () => {
  console.log(`Bot logged in as ${client.user.tag}`);
  await registerCommands();
});

client.login(process.env.DISCORD_TOKEN);

app.listen(process.env.PORT || 3000, () => {
  console.log(`Website running on http://localhost:${process.env.PORT || 3000}`);
});