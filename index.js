// بوت ذكاء اصطناعي يمزح "Roast لطيف" + أدوات إدارة للأونر • Web Service لـ Render
import 'dotenv/config';
import express from 'express';
import { Client, GatewayIntentBits, Partials, Events, PermissionsBitField } from 'discord.js';
import OpenAI from 'openai';

// ====== .env ======
const {
  DISCORD_TOKEN,
  OPENAI_API_KEY,
  CHANNEL_IDS,      // واحدة أو أكثر مفصولة بفواصل
  OWNER_ID,
  PORT = 10000
} = process.env;

if (!DISCORD_TOKEN || !OPENAI_API_KEY || !CHANNEL_IDS || !OWNER_ID) {
  console.error('❌ تأكد من DISCORD_TOKEN, OPENAI_API_KEY, CHANNEL_IDS, OWNER_ID في .env');
  process.exit(1);
}
const ALLOWED_CHANNELS = CHANNEL_IDS.split(',').map(s => s.trim()).filter(Boolean);

// ====== OpenAI ======
const openai = new OpenAI({ apiKey: OPENAI_API_KEY });

// ====== Health server لـ Render ======
const app = express();
app.get('/', (_, res) => res.status(200).send('OK'));
app.listen(PORT, () => console.log(`🌐 Health server on :${PORT}`));

// ====== Discord client ======
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers
  ],
  partials: [Partials.Channel, Partials.Message]
});

client.once(Events.ClientReady, (c) => {
  console.log(`✅ Logged in as ${c.user.tag}`);
  console.log('📺 Allowed channels:', ALLOWED_CHANNELS.join(', '));
});

// ====== إعدادات ديناميكية (في الذاكرة) ======
const state = {
  roastEnabled: true,          // تشغيل/إيقاف المزح
  greetDaily: true,            // تحية أول رسالة يوميًا
  intensity: 2,                // 0 = مهذب، 1 = خفيف، 2 = متوسط
  cooldownMs: 2500,            // تبريد رسائل لكل مستخدم
  allowedChannels: new Set(ALLOWED_CHANNELS)
};

// تحية يومية
const greetedToday = new Map(); // userId -> YYYY-MM-DD
const todayStr = () => new Date().toISOString().slice(0, 10);
// إعادة ضبط التحايا يوميًا
setInterval(() => { greetedToday.clear(); }, 60 * 60 * 1000);

// تبريد بسيط
const cooldown = new Map();    // userId -> timestamp

// كلمات "Roast" لطيف حسب الشدة
const ROAST_LEX = {
  0: ["لطيف زيادة اليوم", "أمير الذكاء الهادئ"],
  1: ["نوب", "غلبان", "أذكى شوي بس مو كثير"],
  2: ["نوب أسطوري", "ذكاء عطلة نهاية الأسبوع", "بطل اللخبطة"]
};

const SAFETY_BLOCK = /(عنصري|كراهية|سب|لعن|تهديد|إهانة دينية|إباحية)/i;

const SYSTEM_PROMPT = (ownerName = "المولاي") => `
أنت مساعد دردشة عربي ظريف جدًا، تمارس "تنمّر لطيف" بدون إساءة حقيقية.
قواعد صارمة:
- لا ألفاظ بذيئة أو كراهية أو تمييز أو تجريح عميق. لو المستخدم طلب تجاوز الحدود: ارفض بلطافة.
- اجعل المزح خفيفًا باستخدام مفردات من القوائم المقترحة فقط.
- لو المستخدم قال "أوقف المزح" أو "لا تمزح": توقف فورًا وكن رسميًا.
- لو السؤال جدي: أجب باختصار أولاً ثم دعابة رقيقة إن لاقت.
- استعمل لهجة عربية بسيطة مع إيموجي بشكل معقول.
- إن كان المتحدث هو صاحب البوت (${ownerName}) خاطبه بـ "مولاي" باحترام وابتسامة.
`;

function buildUserPrompt({ authorName, content, isOwner, intensity, context, roastEnabled }) {
  const roastGuide = roastEnabled
    ? `استخدم مفردات لطيفة مثل: ${ROAST_LEX[intensity].join("، ")}`
    : `لا تمزح الآن، كن مهذبًا ووديًا فقط.`;
  return `
السياق السابق (مختصر):
${context || "(لا شيء)"}

المتحدث: ${authorName}
الرسالة: """${content}"""

التوجيه:
- ${roastGuide}.
- رد واحد قصير-متوسط، بدون تنسيق كود إلا إذا طُلب.
`;
}

async function fetchRecentContext(channel, limit = 6) {
  try {
    const msgs = await channel.messages.fetch({ limit });
    const arr = [...msgs.values()].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
    return arr
      .map(m => `${m.author.bot ? "[BOT]" : m.author.username}: ${m.content?.slice(0, 300) || ""}`)
      .join("\n");
  } catch { return ""; }
}

async function aiReply(userPrompt, systemPrompt) {
  const completion = await openai.chat.completions.create({
    model: "gpt-4o-mini",
    temperature: 0.9,
    max_tokens: 220,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt }
    ]
  });
  return completion.choices?.[0]?.message?.content?.trim() || null;
}

// ====== رسالة واردة ======
client.on(Events.MessageCreate, async (msg) => {
  try {
    if (msg.author.bot) return;

    // أوامر الإدارة (للأونر فقط) تبدأ بـ !
    if (msg.author.id === OWNER_ID && msg.content.startsWith('!')) {
      return void handleOwnerCommand(msg).catch(console.error);
    }

    // رد فقط في القنوات المسموح بها
    if (!state.allowedChannels.has(msg.channelId)) return;

    // صلاحيات أساسية
    if (!msg.channel.permissionsFor?.(client.user.id)?.has(PermissionsBitField.Flags.SendMessages)) return;

    // فلتر سريع
    if (SAFETY_BLOCK.test(msg.content)) {
      return void msg.reply("✋ خلّينا مزح خفيف فقط، بلا كلمات ثقيلة.");
    }

    // تبريد
    const last = cooldown.get(msg.author.id) || 0;
    if (Date.now() - last < state.cooldownMs) return;
    cooldown.set(msg.author.id, Date.now());

    // تحية أول رسالة اليوم
    if (state.greetDaily) {
      const t = todayStr();
      const lastGreet = greetedToday.get(msg.author.id);
      if (lastGreet !== t) {
        greetedToday.set(msg.author.id, t);
        if (msg.author.id === OWNER_ID) {
          await msg.channel.send(`منوّر يا مولاي 😌`);
        } else {
          await msg.channel.send(`منوّر يا نوب 😂`);
        }
      }
    }

    // وقف المزح لو طلب
    const stopRoast = /أوقف المزح|لا تمزح|خلك جدي/i.test(msg.content);
    const roastEnabledNow = state.roastEnabled && !stopRoast;

    const context = await fetchRecentContext(msg.channel, 6);
    const prompt = buildUserPrompt({
      authorName: msg.author.username,
      content: msg.content,
      isOwner: msg.author.id === OWNER_ID,
      intensity: state.intensity,
      context,
      roastEnabled: roastEnabledNow
    });

    const system = SYSTEM_PROMPT();
    const reply = await aiReply(prompt, system);
    if (!reply) return;

    // فلتر لطيف نهائي
    if (/(حيوان|قذر|انقلع|سخيف جدًا|غبي جدًا)/i.test(reply)) {
      return void msg.reply("😂 لا نبالغ.. نخليها خفيفة أحلى.");
    }

    await msg.reply(reply);

  } catch (err) {
    console.error("Message handler error:", err);
  }
});

// ====== أوامر الأونر ======
async function handleOwnerCommand(msg) {
  const [cmd, ...args] = msg.content.trim().split(/\s+/);
  switch (cmd.toLowerCase()) {
    case '!help':
      return msg.reply([
        "أوامر الأونر:",
        "`!enable` : تشغيل المزح",
        "`!disable` : إيقاف المزح",
        "`!intensity 0|1|2` : شدة المزح (0 مهذب، 1 خفيف، 2 متوسط)",
        "`!addchannel <id>` : إضافة قناة مسموحة",
        "`!rmchannel <id>` : إزالة قناة",
        "`!channels` : عرض القنوات الحالية",
        "`!greet on|off` : تحية أول رسالة يوميًا",
        "`!cooldown <ms>` : تغيير التبريد بالمللي ثانية"
      ].join('\n'));
    case '!enable':
      state.roastEnabled = true;
      return msg.reply("✅ تم تشغيل المزح.");
    case '!disable':
      state.roastEnabled = false;
      return msg.reply("⏸️ تم إيقاف المزح.");
    case '!intensity': {
      const val = Number(args[0]);
      if (![0,1,2].includes(val)) return msg.reply("استخدم: `!intensity 0|1|2`");
      state.intensity = val;
      return msg.reply(`🎚️ الشدة الآن: ${val}`);
    }
    case '!addchannel': {
      const id = args[0];
      if (!/^\d{10,}$/.test(id)) return msg.reply("أعطني ID قناة صحيح.");
      state.allowedChannels.add(id);
      return msg.reply(`➕ أضفت القناة: ${id}`);
    }
    case '!rmchannel': {
      const id = args[0];
      state.allowedChannels.delete(id);
      return msg.reply(`➖ حذفت القناة: ${id}`);
    }
    case '!channels':
      return msg.reply(`القنوات المسموحة:\n${[...state.allowedChannels].join('\n') || '(لا شيء)'}`);
    case '!greet':
      if (!args[0] || !/^(on|off)$/i.test(args[0])) return msg.reply("استخدم: `!greet on|off`");
      state.greetDaily = args[0].toLowerCase() === 'on';
      return msg.reply(`👋 تحية اليوم: ${state.greetDaily ? 'ON' : 'OFF'}`);
    case '!cooldown': {
      const ms = Number(args[0]);
      if (!Number.isFinite(ms) || ms < 0) return msg.reply("استخدم: `!cooldown 2000` مثلًا");
      state.cooldownMs = ms;
      return msg.reply(`⏱️ التبريد الآن: ${ms}ms`);
    }
    default:
      return msg.reply("اكتب `!help` لعرض الأوامر.");
  }
}

// أمان عام
process.on("unhandledRejection", (e) => console.error("unhandledRejection", e));
process.on("uncaughtException", (e) => console.error("uncaughtException", e));

// تشغيل
client.login(DISCORD_TOKEN);
