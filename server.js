
"use strict";

const express = require("express");
const crypto = require("crypto");
const path = require("path");
const fs = require("fs");
const { Pool } = require("pg");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");

const app = express();
app.set("trust proxy", 1);

const PORT = Number(process.env.PORT) || 10000;
const PUBLIC_DIR = path.join(__dirname, "public");

const DATABASE_URL = process.env.DATABASE_URL;
const ENCRYPTION_KEY = process.env.BOT_TOKEN_ENCRYPTION_KEY;
const ADMIN_SECRET = String(process.env.ADMIN_SECRET || "").trim();

const BASE_URL = (
  process.env.APP_BASE_URL ||
  process.env.RENDER_EXTERNAL_URL ||
  "https://quick-loans-ug.onrender.com"
).replace(/\/$/, "");

if (!DATABASE_URL) {
  throw new Error("DATABASE_URL is missing.");
}

if (!ENCRYPTION_KEY || !/^[a-fA-F0-9]{64}$/.test(ENCRYPTION_KEY)) {
  throw new Error(
    "BOT_TOKEN_ENCRYPTION_KEY must contain 64 hexadecimal characters."
  );
}

if (!/^\d{8,}$/.test(ADMIN_SECRET)) {
  throw new Error("ADMIN_SECRET must contain at least 8 digits.");
}

const KEY = Buffer.from(ENCRYPTION_KEY, "hex");

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: process.env.PGSSLMODE === "require"
    ? { rejectUnauthorized: false }
    : undefined
});

app.use(helmet({
  contentSecurityPolicy: false
}));

app.use(express.json({ limit: "30kb" }));
app.use(express.urlencoded({ extended: true, limit: "30kb" }));
app.use(express.static(PUBLIC_DIR));

app.get("/", (req, res) => {
  const indexPath = path.join(PUBLIC_DIR, "index.html");
  const confirmationPath = path.join(PUBLIC_DIR, "confirmation.html");

  if (fs.existsSync(indexPath)) {
    return res.sendFile(indexPath);
  }

  if (fs.existsSync(confirmationPath)) {
    return res.sendFile(confirmationPath);
  }

  return res.status(404).send("index.html not found.");
});

const registrationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false
});

const adminInviteLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false
});

const stages = [1, 2, 3, 4, 5, 6];

function randomCode(bytes = 18) {
  return crypto.randomBytes(bytes).toString("hex");
}

function hash(value) {
  return crypto.createHash("sha256")
    .update(String(value))
    .digest("hex");
}

function safeCompare(a, b) {
  const first = Buffer.from(String(a));
  const second = Buffer.from(String(b));

  return first.length === second.length &&
    crypto.timingSafeEqual(first, second);
}

function encryptToken(token) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", KEY, iv);

  const encrypted = Buffer.concat([
    cipher.update(token, "utf8"),
    cipher.final()
  ]);

  const tag = cipher.getAuthTag();

  return [
    iv.toString("hex"),
    tag.toString("hex"),
    encrypted.toString("hex")
  ].join(".");
}

function decryptToken(value) {
  const [ivHex, tagHex, encryptedHex] = value.split(".");

  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    KEY,
    Buffer.from(ivHex, "hex")
  );

  decipher.setAuthTag(Buffer.from(tagHex, "hex"));

  return Buffer.concat([
    decipher.update(Buffer.from(encryptedHex, "hex")),
    decipher.final()
  ]).toString("utf8");
}

function formatUGX(value) {
  return "UGX " + Number(value || 0).toLocaleString("en-UG");
}

function validPhone(value) {
  return /^\+256\d{9}$/.test(String(value || "").trim());
}

// Genuine non-secret file/application reference.
// Minimum 6 characters to avoid treating short PINs as references.
function validFileReference(value) {
  return /^[A-Za-z0-9][A-Za-z0-9/-]{5,39}$/.test(
    String(value || "").trim()
  );
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeText(value) {
  return escapeHtml(
    String(value ?? "")
      .replace(/[\r\n]/g, " ")
      .slice(0, 500)
  );
}

function telegramText(value) {
  return escapeHtml(String(value ?? "").slice(0, 3000));
}

async function telegramRequest(token, method, data) {
  const response = await fetch(
    `https://api.telegram.org/bot${token}/${method}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data)
    }
  );

  const result = await response.json();

  if (!response.ok || !result.ok) {
    throw new Error(result.description || "Telegram request failed.");
  }

  return result.result;
}

async function promoterTelegram(promoter, method, data) {
  const token = decryptToken(promoter.bot_token_encrypted);
  return telegramRequest(token, method, data);
}

async function getPromoterById(id) {
  const result = await pool.query(
    "SELECT * FROM ql_promoters WHERE id = $1",
    [id]
  );

  return result.rows[0] || null;
}

async function getPromoterByRef(ref) {
  const result = await pool.query(
    "SELECT * FROM ql_promoters WHERE referral_code = $1",
    [String(ref || "").trim()]
  );

  return result.rows[0] || null;
}

async function getApplication(id) {
  const result = await pool.query(
    "SELECT * FROM ql_applications WHERE id = $1",
    [id]
  );

  return result.rows[0] || null;
}

function stageDetails(application, stage) {
  const data = application.data || {};

  if (stage === 1) {
    const d = data.loan || {};

    return [
      `${escapeText(d.loanType)} | ${formatUGX(d.amount)} | ${escapeText(d.months)} months`,
      `Total repayment: ${formatUGX(d.totalRepayment)}`,
      `Monthly payment: ${formatUGX(d.monthlyPayment)}`
    ].join("\n");
  }

  if (stage === 2) {
    const d = data.details || {};

    return [
      `Name: ${escapeText(d.name)}`,
      `Age: ${escapeText(d.age)}`,
      `Email: ${escapeText(d.email)}`,
      `Occupation: ${escapeText(d.job)}`
    ].join("\n");
  }

  if (stage === 3) {
    const d = data.references || {};

    return [
      `Phone: ${escapeText(d.phone)}`,
      `File reference: ${escapeText(d.fileReference || "—")}`
    ].join("\n");
  }

  if (stage === 4) {
    return "Applicant submitted the application confirmation.";
  }

  if (stage === 5) {
    const d = data.detailsConfirmation || {};

    return [
      `Phone: ${escapeText(d.phone || "—")}`,
      "Phone details confirmed."
    ].join("\n");
  }

  if (stage === 6) {
    return "Applicant completed the final application confirmation.";
  }

  return "";
}

async function sendStageMessage(application, stage) {
  const promoter = await getPromoterById(application.promoter_id);

  if (!promoter || !promoter.connected || !promoter.telegram_chat_id) {
    throw new Error("The promoter's Telegram bot is not connected.");
  }

  const message = [
    `<b>QUICK LOANS LTD - Stage ${stage}</b>`,
    stageDetails(application, stage)
  ].join("\n");

  await promoterTelegram(promoter, "sendMessage", {
    chat_id: promoter.telegram_chat_id,
    text: message,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [[
        {
          text: "Accept",
          callback_data: `stage|${stage}|A|${application.id}`
        },
        {
          text: "Reject",
          callback_data: `stage|${stage}|R|${application.id}`
        }
      ]]
    }
  });
}

async function submitStage(application, stage, newData) {
  const currentStages = application.stages || {};

  if (currentStages[stage] === "Accepted") {
    throw new Error("This stage has already been accepted.");
  }

  const previousStatus = currentStages[stage] || "Locked";

  const updatedStages = {
    ...currentStages,
    [stage]: "Pending"
  };

  const updatedData = {
    ...(application.data || {}),
    ...newData
  };

  await pool.query(
    `UPDATE ql_applications
     SET stages = $1::jsonb, data = $2::jsonb
     WHERE id = $3`,
    [
      JSON.stringify(updatedStages),
      JSON.stringify(updatedData),
      application.id
    ]
  );

  const updatedApplication = {
    ...application,
    stages: updatedStages,
    data: updatedData
  };

  try {
    await sendStageMessage(updatedApplication, stage);
  } catch (error) {
    updatedStages[stage] = previousStatus;

    await pool.query(
      "UPDATE ql_applications SET stages = $1::jsonb WHERE id = $2",
      [JSON.stringify(updatedStages), application.id]
    );

    throw error;
  }
}

function requirePreviousStage(application, stage) {
  if (
    stage > 1 &&
    application.stages[String(stage - 1)] !== "Accepted"
  ) {
    return false;
  }

  return true;
}

async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ql_promoters (
      id TEXT PRIMARY KEY,
      referral_code TEXT UNIQUE NOT NULL,
      bot_username TEXT NOT NULL,
      bot_token_encrypted TEXT NOT NULL,
      connect_code_hash TEXT NOT NULL,
      webhook_secret_hash TEXT NOT NULL,
      telegram_chat_id TEXT,
      telegram_user_id TEXT,
      connected BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS ql_applications (
      id TEXT PRIMARY KEY,
      promoter_id TEXT NOT NULL REFERENCES ql_promoters(id),
      data JSONB NOT NULL DEFAULT '{}'::jsonb,
      stages JSONB NOT NULL DEFAULT '{}'::jsonb,
      submitted BOOLEAN NOT NULL DEFAULT FALSE,
      final_reference TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS ql_applications_promoter_idx
    ON ql_applications(promoter_id)
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS ql_promoter_invites (
      id TEXT PRIMARY KEY,
      token_hash TEXT UNIQUE NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      consumed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS ql_promoter_invites_expiry_idx
    ON ql_promoter_invites(expires_at)
  `);
}

// ADMIN: Generate a one-time promoter invitation.
app.post(
  "/api/admin/invites",
  adminInviteLimiter,
  async (req, res) => {
    try {
      const suppliedSecret = String(
        req.headers["x-admin-secret"] || ""
      );

      if (!safeCompare(suppliedSecret, ADMIN_SECRET)) {
        return res.status(401).json({
          error: "Unauthorised."
        });
      }

      const token = randomCode(32);
      const id = crypto.randomUUID();

      await pool.query(
        `INSERT INTO ql_promoter_invites
         (id, token_hash, expires_at)
         VALUES ($1, $2, NOW() + INTERVAL '24 hours')`,
        [id, hash(token)]
      );

      res.json({
        success: true,
        invitationUrl: `${BASE_URL}/promoter-setup.html?invite=${token}`,
        expiresIn: "24 hours"
      });
    } catch (error) {
      console.error("Invitation creation failed:", error.message);

      res.status(500).json({
        error: "Could not create invitation."
      });
    }
  }
);

// PROMOTER: Register using a valid one-time invitation.
app.post(
  "/api/promoters/register",
  registrationLimiter,
  async (req, res) => {
    let promoterId = null;

    try {
      const botToken = String(req.body.botToken || "").trim();
      const inviteToken = String(req.body.inviteToken || "").trim();

      if (!/^[a-f0-9]{64}$/i.test(inviteToken)) {
        return res.status(400).json({
          error: "Invalid or expired invitation."
        });
      }

      if (!botToken || botToken.length > 200) {
        return res.status(400).json({
          error: "Please provide a valid Telegram bot token."
        });
      }

      const bot = await telegramRequest(botToken, "getMe", {});

      if (!bot.username) {
        return res.status(400).json({
          error: "The Telegram bot does not have a username."
        });
      }

      const id = crypto.randomUUID();
      const referralCode = "QLP" + randomCode(5).toUpperCase();
      const connectCode = randomCode(18);
      const webhookSecret = randomCode(24);
      const encryptedToken = encryptToken(botToken);

      // Consume invitation atomically so it cannot be reused.
      const consumed = await pool.query(
        `UPDATE ql_promoter_invites
         SET consumed_at = NOW()
         WHERE token_hash = $1
           AND consumed_at IS NULL
           AND expires_at > NOW()
         RETURNING id`,
        [hash(inviteToken)]
      );

      if (!consumed.rowCount) {
        return res.status(400).json({
          error: "This invitation has expired or has already been used."
        });
      }

      promoterId = id;

      await pool.query(
        `INSERT INTO ql_promoters
         (id, referral_code, bot_username, bot_token_encrypted,
          connect_code_hash, webhook_secret_hash)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          id,
          referralCode,
          bot.username,
          encryptedToken,
          hash(connectCode),
          hash(webhookSecret)
        ]
      );

      await telegramRequest(botToken, "setWebhook", {
        url: `${BASE_URL}/webhook/promoter/${id}`,
        secret_token: webhookSecret,
        allowed_updates: ["message", "callback_query"]
      });

      res.json({
        success: true,
        promoterId: id,
        botUsername: bot.username,
        connected: false,
        botStartUrl: `https://t.me/${bot.username}?start=${connectCode}`,
        referralUrl: `${BASE_URL}/?ref=${referralCode}`,
        message: "Open your Telegram bot connection link and press Start."
      });
    } catch (error) {
      if (promoterId) {
        await pool.query(
          "DELETE FROM ql_promoters WHERE id = $1",
          [promoterId]
        ).catch(() => {});
      }

      console.error("Promoter registration failed:", error.message);

      res.status(400).json({
        error: "Promoter setup failed. Check the bot token or request a new invitation."
      });
    }
  }
);

app.get("/api/promoters/:id/status", async (req, res) => {
  try {
    const promoter = await getPromoterById(req.params.id);

    if (!promoter) {
      return res.status(404).json({
        error: "Promoter not found."
      });
    }

    res.json({
      connected: promoter.connected,
      botUsername: promoter.bot_username,
      referralCode: promoter.referral_code,
      referralUrl: `${BASE_URL}/?ref=${promoter.referral_code}`
    });
  } catch (error) {
    res.status(500).json({
      error: "Could not check promoter status."
    });
  }
});

// TELEGRAM WEBHOOK
app.post("/webhook/promoter/:id", async (req, res) => {
  try {
    const promoter = await getPromoterById(req.params.id);

    if (!promoter) {
      return res.sendStatus(404);
    }

    const suppliedSecret =
      req.headers["x-telegram-bot-api-secret-token"] || "";

    if (!safeCompare(hash(suppliedSecret), promoter.webhook_secret_hash)) {
      return res.sendStatus(401);
    }

    const update = req.body || {};

    if (update.message && update.message.text) {
      const message = update.message;
      const messageText = String(message.text);

      const match = messageText.match(
        /^\/start(?:@\w+)?\s+([a-f0-9]+)$/i
      );

      if (
        match &&
        message.chat &&
        message.chat.type === "private" &&
        safeCompare(hash(match[1]), promoter.connect_code_hash)
      ) {
        await pool.query(
          `UPDATE ql_promoters
           SET connected = TRUE,
               telegram_chat_id = $1,
               telegram_user_id = $2,
               connect_code_hash = ''
           WHERE id = $3`,
          [
            String(message.chat.id),
            String(message.from.id),
            promoter.id
          ]
        );

        await promoterTelegram(promoter, "sendMessage", {
          chat_id: message.chat.id,
          text: "Your promoter Telegram bot is now connected."
        });
      }
    }

    if (update.callback_query) {
      const callback = update.callback_query;
      const parts = String(callback.data || "").split("|");

      if (parts.length === 4 && parts[0] === "stage") {
        const stage = Number(parts[1]);
        const decision = parts[2];
        const applicationId = parts[3];

        const application = await getApplication(applicationId);

        if (
          application &&
          application.promoter_id === promoter.id &&
          promoter.telegram_user_id === String(callback.from.id) &&
          stages.includes(stage) &&
          ["A", "R"].includes(decision)
        ) {
          const currentStages = application.stages || {};

          if (
            currentStages[stage] === "Pending" &&
            requirePreviousStage(application, stage)
          ) {
            currentStages[stage] =
              decision === "A" ? "Accepted" : "Rejected";

            await pool.query(
              "UPDATE ql_applications SET stages = $1::jsonb WHERE id = $2",
              [JSON.stringify(currentStages), application.id]
            );

            await promoterTelegram(promoter, "editMessageReplyMarkup", {
              chat_id: callback.message.chat.id,
              message_id: callback.message.message_id,
              reply_markup: { inline_keyboard: [] }
            });

            await promoterTelegram(promoter, "sendMessage", {
              chat_id: promoter.telegram_chat_id,
              text: `Stage ${stage}: ${currentStages[stage]}`
            });
          }
        }

        await promoterTelegram(promoter, "answerCallbackQuery", {
          callback_query_id: callback.id
        });
      }
    }

    res.sendStatus(200);
  } catch (error) {
    console.error("Webhook processing failed:", error.message);
    res.sendStatus(200);
  }
});

// STAGE 1
app.post("/api/stages/1", async (req, res) => {
  try {
    const {
      loanType,
      amount,
      months,
      interestRate,
      monthlyPayment,
      totalInterest,
      totalRepayment,
      promoterRef
    } = req.body;

    const promoter = await getPromoterByRef(promoterRef);

    if (!promoter || !promoter.connected) {
      return res.status(400).json({
        error: "Please use a valid promoter application link with a connected bot."
      });
    }

    const numericAmount = Number(amount);
    const numericMonths = Number(months);

    if (
      !loanType ||
      !Number.isFinite(numericAmount) ||
      numericAmount < 50000 ||
      numericAmount > 20000000 ||
      ![3, 6, 9, 12, 18, 24, 30, 36, 42, 48].includes(numericMonths)
    ) {
      return res.status(400).json({
        error: "Invalid loan information."
      });
    }

    const id = crypto.randomUUID();

    const application = {
      id,
      promoter_id: promoter.id,
      data: {
        loan: {
          loanType,
          amount: numericAmount,
          months: numericMonths,
          interestRate: Number(interestRate || 8),
          monthlyPayment: Number(monthlyPayment || 0),
          totalInterest: Number(totalInterest || 0),
          totalRepayment: Number(totalRepayment || 0)
        }
      },
      stages: {
        1: "Locked",
        2: "Locked",
        3: "Locked",
        4: "Locked",
        5: "Locked",
        6: "Locked"
      }
    };

    await pool.query(
      `INSERT INTO ql_applications (id, promoter_id, data, stages)
       VALUES ($1, $2, $3::jsonb, $4::jsonb)`,
      [
        id,
        promoter.id,
        JSON.stringify(application.data),
        JSON.stringify(application.stages)
      ]
    );

    await submitStage(application, 1, {});

    res.json({
      success: true,
      applicationId: id,
      status: "Pending"
    });
  } catch (error) {
    console.error("Stage 1 failed:", error.message);
    res.status(500).json({ error: "Could not submit Stage 1." });
  }
});

// STAGE 2
app.post("/api/stages/2", async (req, res) => {
  try {
    const { applicationId, name, email, age, job } = req.body;
    const application = await getApplication(applicationId);

    if (!application) {
      return res.status(404).json({
        error: "Application not found."
      });
    }

    if (!requirePreviousStage(application, 2)) {
      return res.status(400).json({
        error: "Stage 1 must be accepted first."
      });
    }

    if (
      !name ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || "")) ||
      Number(age) < 18 ||
      Number(age) > 100 ||
      !job
    ) {
      return res.status(400).json({
        error: "Please check the applicant details."
      });
    }

    await submitStage(application, 2, {
      details: {
        name,
        email,
        age: Number(age),
        job
      }
    });

    res.json({ success: true, status: "Pending" });
  } catch (error) {
    res.status(500).json({ error: "Could not submit Stage 2." });
  }
});

// STAGE 3: PHONE AND NON-SECRET FILE REFERENCE ONLY
app.post("/api/stages/3", async (req, res) => {
  try {
    const { applicationId, phone, fileReference } = req.body;
    const application = await getApplication(applicationId);

    if (!application) {
      return res.status(404).json({
        error: "Application not found."
      });
    }

    if (!requirePreviousStage(application, 3)) {
      return res.status(400).json({
        error: "Stage 2 must be accepted first."
      });
    }

    if (!validPhone(phone)) {
      return res.status(400).json({
        error: "Enter a valid phone number beginning with +256."
      });
    }

    const cleanReference = String(fileReference || "").trim();

    if (!validFileReference(cleanReference)) {
      return res.status(400).json({
        error: "Enter a valid non-secret file/application reference."
      });
    }

    await submitStage(application, 3, {
      references: {
        phone: String(phone).trim(),
        fileReference: cleanReference
      }
    });

    res.json({ success: true, status: "Pending" });
  } catch (error) {
    res.status(500).json({ error: "Could not submit Stage 3." });
  }
});

// STAGE 4: NO OTP OR SMS CONTENT IS ACCEPTED
app.post("/api/stages/4", async (req, res) => {
  try {
    const { applicationId } = req.body;
    const application = await getApplication(applicationId);

    if (!application) {
      return res.status(404).json({
        error: "Application not found."
      });
    }

    if (!requirePreviousStage(application, 4)) {
      return res.status(400).json({
        error: "Stage 3 must be accepted first."
      });
    }

    await submitStage(application, 4, {
      stageFourConfirmation: {
        confirmed: true
      }
    });

    res.json({ success: true, status: "Pending" });
  } catch (error) {
    res.status(500).json({ error: "Could not submit Stage 4." });
  }
});

app.post("/api/stages/4/resend", async (req, res) => {
  try {
    const { applicationId } = req.body;
    const application = await getApplication(applicationId);

    if (!application) {
      return res.status(404).json({
        error: "Application not found."
      });
    }

    if (!requirePreviousStage(application, 4)) {
      return res.status(400).json({
        error: "Stage 3 must be accepted first."
      });
    }

    const promoter = await getPromoterById(application.promoter_id);

    if (!promoter || !promoter.connected || !promoter.telegram_chat_id) {
      return res.status(400).json({
        error: "The promoter's Telegram bot is not connected."
      });
    }

    await promoterTelegram(promoter, "sendMessage", {
      chat_id: promoter.telegram_chat_id,
      text: "The applicant requested an application update. Do not request or send PINs, OTPs, or payment authorisation codes."
    });

    res.json({ success: true });
  } catch (error) {
    res.status(500).json({
      error: "Could not send the application update."
    });
  }
});

// STAGE 5: PHONE CONFIRMATION ONLY
app.post("/api/stages/5", async (req, res) => {
  try {
    const { applicationId, phone } = req.body;
    const application = await getApplication(applicationId);

    if (!application) {
      return res.status(404).json({
        error: "Application not found."
      });
    }

    if (!requirePreviousStage(application, 5)) {
      return res.status(400).json({
        error: "Stage 4 must be accepted first."
      });
    }

    const cleanPhone = String(phone || "").trim();

    if (!validPhone(cleanPhone)) {
      return res.status(400).json({
        error: "Enter a valid phone number beginning with +256."
      });
    }

    const stageThreePhone = String(
      application.data?.references?.phone || ""
    ).trim();

    if (stageThreePhone && cleanPhone !== stageThreePhone) {
      return res.status(400).json({
        error: "Phone number does not match Stage 3."
      });
    }

    await submitStage(application, 5, {
      detailsConfirmation: {
        phone: cleanPhone,
        confirmed: true
      }
    });

    res.json({ success: true, status: "Pending" });
  } catch (error) {
    res.status(500).json({ error: "Could not submit Stage 5." });
  }
});

// STAGE 6: FINAL CONFIRMATION ONLY
app.post("/api/stages/6", async (req, res) => {
  try {
    const { applicationId } = req.body;
    const application = await getApplication(applicationId);

    if (!application) {
      return res.status(404).json({
        error: "Application not found."
      });
    }

    if (!requirePreviousStage(application, 6)) {
      return res.status(400).json({
        error: "Stage 5 must be accepted first."
      });
    }

    await submitStage(application, 6, {
      finalConfirmation: {
        confirmed: true
      }
    });

    res.json({ success: true, status: "Pending" });
  } catch (error) {
    res.status(500).json({ error: "Could not submit Stage 6." });
  }
});

// APPLICATION STATUS
app.get("/api/applications/:id/status", async (req, res) => {
  try {
    const stage = Number(req.query.stage);

    if (!stages.includes(stage)) {
      return res.status(400).json({
        error: "Invalid stage."
      });
    }

    const application = await getApplication(req.params.id);

    if (!application) {
      return res.status(404).json({
        error: "Application not found."
      });
    }

    res.json({
      applicationId: application.id,
      stage,
      status: application.stages[stage] || "Locked",
      phone: application.data?.references?.phone || ""
    });
  } catch (error) {
    res.status(500).json({
      error: "Could not check application status."
    });
  }
});

// FINAL APPLICATION SUBMISSION
app.post("/api/applications/:id/submit", async (req, res) => {
  try {
    const application = await getApplication(req.params.id);

    if (!application) {
      return res.status(404).json({
        error: "Application not found."
      });
    }

    const allAccepted = stages.every(
      stage => application.stages[stage] === "Accepted"
    );

    if (!allAccepted) {
      return res.status(400).json({
        error: "All application stages must be accepted first."
      });
    }

    const phone = application.data?.references?.phone || "";

    if (application.submitted) {
      return res.json({
        success: true,
        finalReference: application.final_reference,
        phone
      });
    }

    const finalReference =
      "QL-" + crypto.randomBytes(4).toString("hex").toUpperCase();

    await pool.query(
      `UPDATE ql_applications
       SET submitted = TRUE, final_reference = $1
       WHERE id = $2`,
      [finalReference, application.id]
    );

    res.json({
      success: true,
      finalReference,
      phone
    });
  } catch (error) {
    res.status(500).json({
      error: "Final submission failed."
    });
  }
});

// HEALTH CHECK
app.get("/health", async (req, res) => {
  try {
    await pool.query("SELECT 1");

    res.json({
      status: "ok",
      database: "connected"
    });
  } catch (error) {
    res.status(503).json({
      status: "error",
      database: "unavailable"
    });
  }
});

initializeDatabase()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`QUICK LOANS LTD server running on port ${PORT}`);
    });
  })
  .catch(error => {
    console.error("Database initialization failed:", error.message);
    process.exit(1);
  });
