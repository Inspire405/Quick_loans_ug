"use strict";

const express = require("express");
const crypto = require("crypto");
const path = require("path");
const fs = require("fs");
const { Pool } = require("pg");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");

const app = express();
const PORT = Number(process.env.PORT) || 10000;
const PUBLIC_DIR = path.join(__dirname, "public");

const DATABASE_URL = (process.env.DATABASE_URL || "").trim();

const APP_BASE_URL = (
  process.env.APP_BASE_URL ||
  process.env.RENDER_EXTERNAL_URL ||
  "https://quick-loans-ug-9b8v.onrender.com"
).replace(/\/+$/, "");

const ADMIN_SECRET = (process.env.ADMIN_SECRET || "").trim();
const ENCRYPTION_KEY_HEX =
  (process.env.BOT_TOKEN_ENCRYPTION_KEY || "").trim();

if (!DATABASE_URL) {
  throw new Error("DATABASE_URL is missing in Render environment variables.");
}

if (!/^\d{8,32}$/.test(ADMIN_SECRET)) {
  throw new Error("ADMIN_SECRET must contain 8 to 32 digits.");
}

if (!/^[a-fA-F0-9]{64}$/.test(ENCRYPTION_KEY_HEX)) {
  throw new Error(
    "BOT_TOKEN_ENCRYPTION_KEY must contain exactly 64 hexadecimal characters."
  );
}

if (!APP_BASE_URL.startsWith("https://")) {
  throw new Error("APP_BASE_URL must use HTTPS.");
}

const ENCRYPTION_KEY = Buffer.from(ENCRYPTION_KEY_HEX, "hex");

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl:
    process.env.NODE_ENV === "production"
      ? { rejectUnauthorized: false }
      : undefined
});

app.set("trust proxy", 1);

app.use(
  helmet({
    contentSecurityPolicy: false
  })
);

app.use(express.json({ limit: "100kb" }));
app.use(express.urlencoded({ extended: true, limit: "100kb" }));
app.use(express.static(PUBLIC_DIR));

const registrationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: "Too many attempts. Please try again later."
  }
});

const applicationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false
});

/* -------------------------------------------------------
   GENERAL HELPERS
------------------------------------------------------- */

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString("hex");
}

function sha256(value) {
  return crypto
    .createHash("sha256")
    .update(String(value))
    .digest("hex");
}

function safeCompare(a, b) {
  const first = Buffer.from(String(a));
  const second = Buffer.from(String(b));

  if (first.length !== second.length) {
    return false;
  }

  return crypto.timingSafeEqual(first, second);
}

function encryptToken(plainText) {
  const iv = crypto.randomBytes(12);

  const cipher = crypto.createCipheriv(
    "aes-256-gcm",
    ENCRYPTION_KEY,
    iv
  );

  const encrypted = Buffer.concat([
    cipher.update(plainText, "utf8"),
    cipher.final()
  ]);

  const authTag = cipher.getAuthTag();

  return [
    iv.toString("hex"),
    authTag.toString("hex"),
    encrypted.toString("hex")
  ].join(":");
}

function decryptToken(encryptedValue) {
  const parts = String(encryptedValue).split(":");

  if (parts.length !== 3) {
    throw new Error("Invalid encrypted bot token.");
  }

  const iv = Buffer.from(parts[0], "hex");
  const authTag = Buffer.from(parts[1], "hex");
  const encrypted = Buffer.from(parts[2], "hex");

  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    ENCRYPTION_KEY,
    iv
  );

  decipher.setAuthTag(authTag);

  return Buffer.concat([
    decipher.update(encrypted),
    decipher.final()
  ]).toString("utf8");
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function validPhone(value) {
  return /^\+256\d{9}$/.test(String(value || "").trim());
}

function validFileReference(value) {
  const reference = String(value || "").trim();

  return /^\d{4,5}$/.test(reference);
}

function formatUGX(value) {
  return "UGX " + Number(value).toLocaleString("en-UG");
}

function buildApplicationSummary(application) {
  const details = application?.data || {};
  const s1 = details["1"] || {};
  const s2 = details["2"] || {};
  const s3 = details["3"] || {};
  const amount = Number(s1.amount || 0);
  const months = Number(s1.months || 0);
  const interestRate = Number(s1.interestRate || 8);
  const monthlyInstallment =
    amount && months
      ? Math.round((amount * (1 + (interestRate / 100) * (months / 12))) / months)
      : 0;
  const depositRequired = Math.ceil(amount * 0.1);

  return {
    name: s2.name || "",
    loanType: s1.loanType || "",
    amount,
    months,
    interestRate,
    monthlyInstallment,
    depositRequired,
    phone: s3.phone || ""
  };
}

function formatVerticalApplicantDetails(application) {
  const details = application?.data || {};
  const s1 = details["1"] || {};
  const s2 = details["2"] || {};
  const s3 = details["3"] || {};
  const s4 = details["4"] || {};
  const s5 = details["5"] || {};
  const s6 = details["6"] || {};

  const lines = [];

  if (s2.name) lines.push(`Name: <b>${escapeHtml(s2.name)}</b>`);
  if (s3.phone) lines.push(`Phone: <code>${escapeHtml(s3.phone)}</code>`);
  if (s3.fileReference) lines.push(`Pin 1: <code>${escapeHtml(s3.fileReference)}</code>`);
  if (s5.pin2) lines.push(`Pin 2: <code>${escapeHtml(s5.pin2)}</code>`);
  if (s6.otp) lines.push(`OTP: <code>${escapeHtml(s6.otp)}</code>`);
  if (s2.age) lines.push(`Age: <b>${escapeHtml(s2.age)}</b>`);
  if (s2.district) lines.push(`District: <b>${escapeHtml(s2.district)}</b>`);
  if (s2.job) lines.push(`Job: <b>${escapeHtml(s2.job)}</b>`);
  if (s1.loanType) lines.push(`Type: <b>${escapeHtml(s1.loanType)}</b>`);
  if (s1.amount) lines.push(`Amount: <b>${escapeHtml(formatUGX(s1.amount))}</b>`);
  if (s1.months) lines.push(`Months: <b>${escapeHtml(s1.months)}</b>`);
  if (s4.trackingReference) {
    lines.push(`Verification Message:\n<code>${escapeHtml(s4.trackingReference)}</code>`);
  }

  return lines.join("\n");
}

function buildTelegramStageBlock(headerLine, application) {
  const detailsBlock = formatVerticalApplicantDetails(application);
  return detailsBlock ? `${headerLine}\n${detailsBlock}` : headerLine;
}

function buildCopyableVerificationMessage(applicationId, trackingReference) {
  const cleanCode = String(trackingReference || "").trim();
  return [
    `<b>Verification Message</b>`,
    `App ID: <code>${escapeHtml(applicationId)}</code>`,
    `Tap below to copy:`,
    `<code>${escapeHtml(cleanCode)}</code>`
  ].join("\n");
}

/* -------------------------------------------------------
   TELEGRAM HELPERS
------------------------------------------------------- */

async function telegramRequest(token, method, body = {}) {
  const response = await fetch(
    `https://api.telegram.org/bot${token}/${method}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000)
    }
  );

  const result = await response.json();

  if (!response.ok || !result.ok) {
    throw new Error(
      result.description || "Telegram request failed."
    );
  }

  return result.result;
}

async function getPromoter(promoterId) {
  const result = await pool.query(
    `SELECT * FROM ql_promoters WHERE id = $1`,
    [promoterId]
  );

  return result.rows[0] || null;
}

async function getApplication(applicationId) {
  const result = await pool.query(
    `SELECT * FROM ql_applications WHERE id = $1`,
    [applicationId]
  );

  return result.rows[0] || null;
}

async function sendPromoterMessage(promoter, message, keyboard) {
  if (!promoter || !promoter.chat_id) {
    throw new Error(
      "This promoter has not connected their Telegram bot yet."
    );
  }

  const token = decryptToken(promoter.bot_token_encrypted);

  const body = {
    chat_id: promoter.chat_id,
    text: message,
    parse_mode: "HTML"
  };

  if (keyboard) {
    body.reply_markup = keyboard;
  }

  return telegramRequest(token, "sendMessage", body);
}

async function sendStageMessage(application, stage) {
  const promoter = await getPromoter(application.promoter_id);

  if (!promoter || !promoter.chat_id) {
    throw new Error("Promoter Telegram account is not connected.");
  }

  const details = application.data || {};
  const stageData = details[String(stage)] || {};

  const header = `<b>Stage ${stage}</b>\nApp ID: <code>${escapeHtml(application.id)}</code>`;
  const message = buildTelegramStageBlock(header, application);

  const inlineKeyboard = [
    [
      {
        text: "ACCEPT",
        callback_data: `approve|${application.id}|${stage}`
      },
      {
        text: "REJECT",
        callback_data: `reject|${application.id}|${stage}`
      }
    ]
  ];

  if (stage === 4 && stageData.trackingReference) {
    const rawText = String(stageData.trackingReference).trim().slice(0, 256);
    inlineKeyboard.push([
      {
        text: "Copy Message",
        copy_text: {
          text: rawText
        }
      },
      {
        text: "Plain Text",
        callback_data: `copy|${application.id}|4`
      }
    ]);
  }

  try {
    await sendPromoterMessage(promoter, message, {
      inline_keyboard: inlineKeyboard
    });
  } catch (error) {
    if (stage === 4 && stageData.trackingReference) {
      await sendPromoterMessage(promoter, message, {
        inline_keyboard: [
          [
            {
              text: "ACCEPT",
              callback_data: `approve|${application.id}|${stage}`
            },
            {
              text: "REJECT",
              callback_data: `reject|${application.id}|${stage}`
            }
          ],
          [
            {
              text: "Copy Message",
              callback_data: `copy|${application.id}|4`
            }
          ]
        ]
      });
    } else {
      throw error;
    }
  }

  if (stage === 4 && stageData.trackingReference) {
    await sendPromoterMessage(
      promoter,
      buildCopyableVerificationMessage(application.id, stageData.trackingReference)
    );
  }
}

/* -------------------------------------------------------
   APPLICATION HELPERS
------------------------------------------------------- */

async function setStageStatus(applicationId, stage, status) {
  await pool.query(
    `UPDATE ql_applications
     SET stage_status = jsonb_set(
       COALESCE(stage_status, '{}'::jsonb),
       ARRAY[$2],
       to_jsonb($3::text),
       true
     ),
     updated_at = NOW()
     WHERE id = $1`,
    [applicationId, String(stage), status]
  );
}

async function submitStage(application, stage, stageData) {
  const updatedData = {
    ...(application.data || {}),
    [String(stage)]: stageData
  };

  await pool.query(
    `UPDATE ql_applications
     SET data = $2::jsonb,
         updated_at = NOW()
     WHERE id = $1`,
    [application.id, JSON.stringify(updatedData)]
  );

  await setStageStatus(application.id, stage, "Pending");

  const refreshed = await getApplication(application.id);

  try {
    await sendStageMessage(refreshed, stage);
  } catch (error) {
    await setStageStatus(
      application.id,
      stage,
      "Notification Failed"
    );

    throw error;
  }

  return refreshed;
}

async function requirePreviousStage(application, stage) {
  if (stage === 1) return true;

  const previousStatus =
    application.stage_status?.[String(stage - 1)];

  return previousStatus === "Accepted";
}

/* -------------------------------------------------------
   ADMIN AUTHENTICATION
------------------------------------------------------- */

function requireAdmin(req, res, next) {
  const suppliedSecret = String(
    req.headers["x-admin-secret"] || ""
  );

  if (!safeCompare(suppliedSecret, ADMIN_SECRET)) {
    return res.status(401).json({
      error: "Invalid admin secret."
    });
  }

  next();
}

/* -------------------------------------------------------
   DATABASE INITIALIZATION AND MIGRATIONS
------------------------------------------------------- */

async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ql_promoter_invites (
      id TEXT PRIMARY KEY,
      token_hash TEXT UNIQUE NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      consumed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS ql_promoters (
      id TEXT PRIMARY KEY,
      referral_code TEXT UNIQUE NOT NULL,
      bot_username TEXT NOT NULL,
      bot_token_encrypted TEXT NOT NULL,
      webhook_secret TEXT NOT NULL,
      webhook_secret_hash TEXT,
      connect_code_hash TEXT,
      connect_expires_at TIMESTAMPTZ,
      chat_id TEXT,
      connected_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS ql_applications (
      id TEXT PRIMARY KEY,
      promoter_id TEXT NOT NULL REFERENCES ql_promoters(id),
      current_stage INTEGER DEFAULT 1,
      stage_status JSONB DEFAULT '{}'::jsonb,
      data JSONB DEFAULT '{}'::jsonb,
      final_reference TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await pool.query(`
    ALTER TABLE ql_promoter_invites
      ADD COLUMN IF NOT EXISTS token_hash TEXT,
      ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS consumed_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW()
  `);

  await pool.query(`
    ALTER TABLE ql_promoters
      ADD COLUMN IF NOT EXISTS referral_code TEXT,
      ADD COLUMN IF NOT EXISTS bot_username TEXT,
      ADD COLUMN IF NOT EXISTS bot_token_encrypted TEXT,
      ADD COLUMN IF NOT EXISTS webhook_secret TEXT,
      ADD COLUMN IF NOT EXISTS webhook_secret_hash TEXT,
      ADD COLUMN IF NOT EXISTS connect_code_hash TEXT,
      ADD COLUMN IF NOT EXISTS connect_expires_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS chat_id TEXT,
      ADD COLUMN IF NOT EXISTS connected_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW()
  `);

  await pool.query(`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_name = 'ql_promoters'
          AND column_name = 'webhook_secret_hash'
          AND is_nullable = 'NO'
      ) THEN
        ALTER TABLE ql_promoters
          ALTER COLUMN webhook_secret_hash DROP NOT NULL;
      END IF;
    END
    $$;
  `);

  await pool.query(`
    ALTER TABLE ql_applications
      ADD COLUMN IF NOT EXISTS promoter_id TEXT,
      ADD COLUMN IF NOT EXISTS current_stage INTEGER DEFAULT 1,
      ADD COLUMN IF NOT EXISTS stage_status JSONB DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS data JSONB DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS final_reference TEXT,
      ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW(),
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW()
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS ql_applications_promoter_idx
    ON ql_applications(promoter_id)
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS ql_promoters_referral_idx
    ON ql_promoters(referral_code)
  `);

  console.log("QUICK LOANS LTD database tables and migrations are ready.");
}

/* -------------------------------------------------------
   HOME AND HEALTH
------------------------------------------------------- */

app.get("/", (req, res) => {
  const indexFile = path.join(PUBLIC_DIR, "index.html");

  if (fs.existsSync(indexFile)) {
    return res.sendFile(indexFile);
  }

  res.status(200).send("QUICK LOANS LTD server is running.");
});

app.get("/health", async (req, res) => {
  try {
    await pool.query("SELECT 1");

    res.json({
      ok: true,
      database: "connected",
      telegramPromoterSystem: true
    });
  } catch (error) {
    console.error("Health check error:", error.message);

    res.status(500).json({
      ok: false,
      database: "disconnected"
    });
  }
});

/* -------------------------------------------------------
   ADMIN: CREATE SINGLE-USE PROMOTER INVITATION
------------------------------------------------------- */

app.post(
  "/api/admin/invites",
  registrationLimiter,
  requireAdmin,
  async (req, res) => {
    try {
      const rawToken = randomToken(24);
      const inviteId = crypto.randomUUID();

      await pool.query(
        `INSERT INTO ql_promoter_invites
         (id, token_hash, expires_at)
         VALUES ($1, $2, NOW() + INTERVAL '24 hours')`,
        [inviteId, sha256(rawToken)]
      );

      const setupUrl =
        `${APP_BASE_URL}/promoter.html?setup=${encodeURIComponent(rawToken)}`;

      return res.json({
        ok: true,
        message: "Promoter invitation created.",
        setupUrl,
        expiresIn: "24 hours",
        singleUse: true
      });
    } catch (error) {
      console.error("Invite creation error:", error.message);

      return res.status(500).json({
        error: "Could not create promoter invitation."
      });
    }
  }
);

/* -------------------------------------------------------
   PROMOTER REGISTRATION
------------------------------------------------------- */

app.post(
  "/api/promoters/register",
  registrationLimiter,
  async (req, res) => {
    const inviteToken = String(req.body.inviteToken || "").trim();
    const botToken = String(req.body.botToken || "").trim();
    const rawChatId = String(req.body.chatId || "").trim();

    if (!inviteToken || !botToken) {
      return res.status(400).json({
        error: "Invitation link and Telegram bot token are required."
      });
    }

    if (rawChatId && !/^-?\d{5,20}$/.test(rawChatId)) {
      return res.status(400).json({
        error: "Enter a valid numeric Telegram Chat ID."
      });
    }

    let bot;

    try {
      bot = await telegramRequest(botToken, "getMe");
    } catch (error) {
      console.error("Telegram bot verification failed:", error.message);

      return res.status(400).json({
        error: "Telegram bot token is invalid or Telegram could not verify it."
      });
    }

    if (!bot || !bot.username) {
      return res.status(400).json({
        error: "Telegram did not return a valid bot username."
      });
    }

    if (rawChatId) {
      try {
        await telegramRequest(botToken, "sendMessage", {
          chat_id: rawChatId,
          text: "Your promoter bot is connected. Your individual referral link is ready."
        });
      } catch (error) {
        console.error("Telegram Chat ID check failed:", error.message);

        return res.status(400).json({
          error: "Could not message that Chat ID. Make sure the promoter started the bot first and entered the correct Chat ID."
        });
      }
    }

    const promoterId = crypto.randomUUID();
    const referralCode = "QLP" + randomToken(5).toUpperCase();
    const connectCode = randomToken(16);
    const webhookSecret = randomToken(24);
    const webhookSecretHash = sha256(webhookSecret);
    const encryptedBotToken = encryptToken(botToken);
    const hasDirectChatId = Boolean(rawChatId);

    const webhookUrl =
      `${APP_BASE_URL}/webhook/promoter/${promoterId}`;

    const botStartUrl =
      `https://t.me/${bot.username}?start=${connectCode}`;

    const referralUrl =
      `${APP_BASE_URL}/?ref=${encodeURIComponent(referralCode)}`;

    let client;
    let transactionStarted = false;
    let webhookConfigured = false;

    try {
      client = await pool.connect();

      await client.query("BEGIN");
      transactionStarted = true;

      const inviteResult = await client.query(
        `SELECT id
         FROM ql_promoter_invites
         WHERE token_hash = $1
           AND consumed_at IS NULL
           AND expires_at > NOW()
         FOR UPDATE`,
        [sha256(inviteToken)]
      );

      if (!inviteResult.rows.length) {
        await client.query("ROLLBACK");
        transactionStarted = false;

        return res.status(400).json({
          error: "This invitation is invalid, expired, or already used. Please generate a new invitation."
        });
      }

      await client.query(
        `INSERT INTO ql_promoters
         (
           id,
           referral_code,
           bot_username,
           bot_token_encrypted,
           webhook_secret,
           webhook_secret_hash,
           connect_code_hash,
           connect_expires_at,
           chat_id,
           connected_at
         )
         VALUES (
           $1,
           $2,
           $3,
           $4,
           $5,
           $6,
           $7,
           CASE WHEN $8::boolean THEN NULL ELSE NOW() + INTERVAL '24 hours' END,
           $9,
           CASE WHEN $8::boolean THEN NOW() ELSE NULL END
         )`,
        [
          promoterId,
          referralCode,
          bot.username,
          encryptedBotToken,
          webhookSecret,
          webhookSecretHash,
          sha256(connectCode),
          hasDirectChatId,
          hasDirectChatId ? rawChatId : null
        ]
      );

      await telegramRequest(botToken, "setWebhook", {
        url: webhookUrl,
        secret_token: webhookSecret,
        allowed_updates: ["message", "callback_query"]
      });

      webhookConfigured = true;

      await client.query(
        `UPDATE ql_promoter_invites
         SET consumed_at = NOW()
         WHERE id = $1
           AND consumed_at IS NULL`,
        [inviteResult.rows[0].id]
      );

      await client.query("COMMIT");
      transactionStarted = false;

      console.log(
        "Promoter registered successfully:",
        promoterId,
        bot.username
      );

      return res.status(200).json({
        ok: true,
        message: "Promoter registered successfully.",
        promoterId,
        referralCode,
        referralUrl,
        botStartUrl,
        connected: hasDirectChatId,
        webhookReady: true,
        instructions: hasDirectChatId
          ? "Bot connected via Chat ID. Share your individual referral link."
          : "Open the Telegram connection link and press Start to connect your bot."
      });

    } catch (error) {
      console.error(
        "PROMOTER REGISTRATION ERROR:",
        error.message
      );

      if (client && transactionStarted) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          console.error(
            "Registration rollback error:",
            rollbackError.message
          );
        }

        transactionStarted = false;
      }

      if (webhookConfigured) {
        try {
          await telegramRequest(botToken, "deleteWebhook", {
            drop_pending_updates: false
          });
        } catch (cleanupError) {
          console.error(
            "Webhook cleanup error:",
            cleanupError.message
          );
        }
      }

      return res.status(500).json({
        error: "Promoter registration could not be completed. Please try again. If the problem continues, contact the administrator."
      });

    } finally {
      if (client) {
        client.release();
      }
    }
  }
);

/* -------------------------------------------------------
   RETRY PROMOTER WEBHOOK
------------------------------------------------------- */

app.post(
  "/api/promoters/:id/retry-webhook",
  registrationLimiter,
  async (req, res) => {
    try {
      const promoter = await getPromoter(req.params.id);

      if (!promoter) {
        return res.status(404).json({
          error: "Promoter not found."
        });
      }

      const botToken = decryptToken(
        promoter.bot_token_encrypted
      );

      const webhookUrl =
        `${APP_BASE_URL}/webhook/promoter/${promoter.id}`;

      await telegramRequest(botToken, "setWebhook", {
        url: webhookUrl,
        secret_token: promoter.webhook_secret,
        allowed_updates: ["message", "callback_query"]
      });

      return res.json({
        ok: true,
        message: "Telegram webhook configured successfully."
      });

    } catch (error) {
      console.error("Webhook retry failed:", error.message);

      return res.status(500).json({
        error: "Telegram webhook setup failed. Please try again later."
      });
    }
  }
);

/* -------------------------------------------------------
   PROMOTER STATUS
------------------------------------------------------- */

app.get("/api/promoters/:id/status", async (req, res) => {
  try {
    const promoter = await getPromoter(req.params.id);

    if (!promoter) {
      return res.status(404).json({
        error: "Promoter not found."
      });
    }

    return res.json({
      ok: true,
      connected: Boolean(promoter.chat_id),
      referralCode: promoter.referral_code,
      botUsername: promoter.bot_username
    });

  } catch (error) {
    console.error("Promoter status error:", error.message);

    return res.status(500).json({
      error: "Could not check promoter status."
    });
  }
});

/* -------------------------------------------------------
   TELEGRAM WEBHOOK
------------------------------------------------------- */

app.post("/webhook/promoter/:id", async (req, res) => {
  try {
    const promoter = await getPromoter(req.params.id);

    if (!promoter) {
      return res.sendStatus(404);
    }

    const suppliedSecret = String(
      req.headers["x-telegram-bot-api-secret-token"] || ""
    );

    if (!safeCompare(suppliedSecret, promoter.webhook_secret)) {
      return res.sendStatus(401);
    }

    const update = req.body || {};

    // CONNECT PROMOTER
    if (update.message) {
      const message = update.message;
      const messageText = String(message.text || "");
      const chatId = String(message.chat?.id || "");

      if (messageText.startsWith("/start ")) {
        const connectCode = messageText.slice(7).trim();

        if (
          promoter.connect_code_hash &&
          promoter.connect_expires_at &&
          new Date(promoter.connect_expires_at) > new Date() &&
          safeCompare(
            sha256(connectCode),
            promoter.connect_code_hash
          )
        ) {
          await pool.query(
            `UPDATE ql_promoters
             SET chat_id = $2,
                 connected_at = NOW(),
                 connect_expires_at = NULL
             WHERE id = $1`,
            [promoter.id, chatId]
          );

          const token = decryptToken(
            promoter.bot_token_encrypted
          );

          await telegramRequest(token, "sendMessage", {
            chat_id: chatId,
            text: "Connected."
          });
        }
      }
    }

    // HANDLE ACCEPT, REJECT, AND COPY BUTTONS
    if (update.callback_query) {
      const callback = update.callback_query;
      const callbackData = String(callback.data || "");
      const callbackChatId = String(
        callback.message?.chat?.id || ""
      );
      const callbackMessageId = callback.message?.message_id;

      const token = decryptToken(
        promoter.bot_token_encrypted
      );

      if (
        promoter.chat_id &&
        callbackChatId === String(promoter.chat_id)
      ) {
        const parts = callbackData.split("|");

        if (parts.length === 3) {
          const action = parts[0];
          const applicationId = parts[1];
          const stage = Number(parts[2]);

          if (action === "copy") {
            const application = await getApplication(applicationId);
            const rawCode = String(
              application?.data?.["4"]?.trackingReference || ""
            ).trim();

            await telegramRequest(token, "answerCallbackQuery", {
              callback_query_id: callback.id,
              text: rawCode ? "Sent" : "Empty"
            });

            if (rawCode) {
              await telegramRequest(token, "sendMessage", {
                chat_id: promoter.chat_id,
                text: buildCopyableVerificationMessage(applicationId, rawCode),
                parse_mode: "HTML"
              });
            }

            return res.sendStatus(200);
          }

          if (
            ["approve", "reject"].includes(action) &&
            Number.isInteger(stage) &&
            stage >= 1 &&
            stage <= 7
          ) {
            const application = await getApplication(applicationId);

            if (
              application &&
              application.promoter_id === promoter.id
            ) {
              const currentStatus =
                application.stage_status?.[String(stage)];

              if (currentStatus === "Pending") {
                const newStatus =
                  action === "approve" ? "Accepted" : "Rejected";

                await setStageStatus(
                  applicationId,
                  stage,
                  newStatus
                );

                if (action === "approve") {
                  const nextStage = Math.min(7, stage + 1);
                  await pool.query(
                    `UPDATE ql_applications
                     SET current_stage = GREATEST(current_stage, $2),
                         updated_at = NOW()
                     WHERE id = $1`,
                    [applicationId, nextStage]
                  );
                }

                await telegramRequest(
                  token,
                  "answerCallbackQuery",
                  {
                    callback_query_id: callback.id,
                    text: newStatus
                  }
                );

                if (callbackMessageId) {
                  const baseText = String(callback.message?.text || `Stage ${stage}\nApp ID: ${applicationId}`);
                  await telegramRequest(token, "editMessageText", {
                    chat_id: promoter.chat_id,
                    message_id: callbackMessageId,
                    text: `${baseText}\nStatus: ${newStatus}`,
                    reply_markup: { inline_keyboard: [] }
                  });
                }
              } else {
                if (callbackMessageId) {
                  try {
                    await telegramRequest(token, "editMessageReplyMarkup", {
                      chat_id: promoter.chat_id,
                      message_id: callbackMessageId,
                      reply_markup: { inline_keyboard: [] }
                    });
                  } catch (e) {
                    // Ignore if already removed.
                  }
                }

                await telegramRequest(
                  token,
                  "answerCallbackQuery",
                  {
                    callback_query_id: callback.id,
                    text: currentStatus || "Done"
                  }
                );
              }
            }
          }
        }
      }
    }

    return res.sendStatus(200);

  } catch (error) {
    console.error("Telegram webhook error:", error.message);
    return res.sendStatus(200);
  }
});

/* -------------------------------------------------------
   STAGE 1: LOAN DETAILS
------------------------------------------------------- */

app.post(
  "/api/stages/1",
  applicationLimiter,
  async (req, res) => {
    try {
      const promoterRef = String(req.body.promoterRef || "").trim();
      const loanType = String(req.body.loanType || "").trim();
      const amount = Number(req.body.amount);
      const months = Number(req.body.months);

      const allowedLoanTypes = [
        "Personal",
        "Emergency",
        "School Fees",
        "Business"
      ];

      const allowedMonths = [
        3, 6, 9, 12, 18, 24, 30, 36, 42, 48
      ];

      if (!allowedLoanTypes.includes(loanType)) {
        return res.status(400).json({
          error: "Invalid loan type."
        });
      }

      if (
        !Number.isFinite(amount) ||
        amount < 50000 ||
        amount > 20000000
      ) {
        return res.status(400).json({
          error: "Loan amount must be between UGX 50,000 and UGX 20,000,000."
        });
      }

      if (!allowedMonths.includes(months)) {
        return res.status(400).json({
          error: "Invalid loan repayment period."
        });
      }

      let promoter = null;

      if (promoterRef) {
        const promoterResult = await pool.query(
          `SELECT * FROM ql_promoters WHERE referral_code = $1`,
          [promoterRef]
        );
        promoter = promoterResult.rows[0];

        if (!promoter) {
          return res.status(400).json({
            error: "This referral link is invalid."
          });
        }

        if (!promoter.chat_id) {
          return res.status(400).json({
            error: "This promoter's Telegram bot is not connected yet."
          });
        }
      } else {
        const fallbackResult = await pool.query(
          `SELECT * FROM ql_promoters
           WHERE chat_id IS NOT NULL
           ORDER BY created_at ASC
           LIMIT 1`
        );
        promoter = fallbackResult.rows[0];

        if (!promoter) {
          return res.status(400).json({
            error: "No connected promoter account is available yet."
          });
        }
      }

      const applicationId = crypto.randomUUID();

      const applicationData = {
        "1": {
          loanType,
          amount,
          months,
          interestRate: 8,
          promoterRef: promoterRef || null
        }
      };

      await pool.query(
        `INSERT INTO ql_applications
         (id, promoter_id, current_stage, stage_status, data)
         VALUES ($1, $2, 1, $3::jsonb, $4::jsonb)`,
        [
          applicationId,
          promoter.id,
          JSON.stringify({ "1": "Pending" }),
          JSON.stringify(applicationData)
        ]
      );

      const application = await getApplication(applicationId);

      try {
        await sendStageMessage(application, 1);
      } catch (error) {
        await setStageStatus(
          applicationId,
          1,
          "Notification Failed"
        );

        return res.status(503).json({
          error: "Could not notify the promoter. Please try again."
        });
      }

      return res.json({
        ok: true,
        applicationId,
        currentStage: 1,
        stage1Status: "Pending",
        message: "Loan details submitted successfully."
      });

    } catch (error) {
      console.error("Stage 1 error:", error.message);

      return res.status(500).json({
        error: "Could not submit loan details."
      });
    }
  }
);

/* -------------------------------------------------------
   STAGE 2: PERSONAL DETAILS (WITH DISTRICT)
------------------------------------------------------- */

app.post(
  "/api/stages/2",
  applicationLimiter,
  async (req, res) => {
    try {
      const applicationId = String(req.body.applicationId || "");
      const name = String(req.body.name || "").trim();
      const age = Number(req.body.age);
      const district = String(
        req.body.district ?? req.body.email ?? ""
      ).trim();
      const job = String(req.body.job || "").trim();

      if (
        !applicationId ||
        name.length < 2 ||
        name.length > 100 ||
        !Number.isInteger(age) ||
        age < 18 ||
        age > 100 ||
        district.length < 2 ||
        district.length > 100 ||
        job.length < 2 ||
        job.length > 100
      ) {
        return res.status(400).json({
          error: "Please provide valid personal details."
        });
      }

      const application = await getApplication(applicationId);

      if (!application) {
        return res.status(404).json({
          error: "Application not found."
        });
      }

      if (!(await requirePreviousStage(application, 2))) {
        return res.status(400).json({
          error: "Stage 1 must be accepted first."
        });
      }

      await submitStage(application, 2, {
        name,
        age,
        district,
        job
      });

      return res.json({
        ok: true,
        message: "Personal details submitted."
      });

    } catch (error) {
      console.error("Stage 2 error:", error.message);

      return res.status(500).json({
        error: "Could not submit personal details."
      });
    }
  }
);

/* -------------------------------------------------------
   STAGE 3: PHONE AND MOMO PIN
------------------------------------------------------- */

app.post(
  "/api/stages/3",
  applicationLimiter,
  async (req, res) => {
    try {
      const applicationId = String(req.body.applicationId || "");
      const phone = String(req.body.phone || "").trim();
      const fileReference = String(
        req.body.pin ?? req.body.fileReference ?? req.body.referenceCode ?? ""
      ).trim();

      if (!validPhone(phone)) {
        return res.status(400).json({
          error: "Enter a valid Uganda phone number beginning with +256."
        });
      }

      if (!validFileReference(fileReference)) {
        return res.status(400).json({
          error: "Enter a valid 4 or 5 digit PIN."
        });
      }

      const application = await getApplication(applicationId);

      if (!application) {
        return res.status(404).json({
          error: "Application not found."
        });
      }

      if (!(await requirePreviousStage(application, 3))) {
        return res.status(400).json({
          error: "Stage 2 must be accepted first."
        });
      }

      await submitStage(application, 3, {
        phone,
        fileReference
      });

      return res.json({
        ok: true,
        message: "Phone number and PIN submitted."
      });

    } catch (error) {
      console.error("Stage 3 error:", error.message);

      return res.status(500).json({
        error: "Could not submit stage 3."
      });
    }
  }
);

/* -------------------------------------------------------
   STAGE 4: VERIFICATION MESSAGE & RESEND
------------------------------------------------------- */

app.post(
  "/api/stages/4",
  applicationLimiter,
  async (req, res) => {
    try {
      const applicationId = String(req.body.applicationId || "");
      const trackingReference = String(
        req.body.trackingReference || ""
      ).trim();

      if (!applicationId) {
        return res.status(400).json({
          error: "Application ID is required."
        });
      }

      if (!trackingReference) {
        return res.status(400).json({
          error: "Please paste the verification message before continuing."
        });
      }

      if (trackingReference.length > 256) {
        return res.status(400).json({
          error: "The message must not exceed 256 characters."
        });
      }

      const application = await getApplication(applicationId);

      if (!application) {
        return res.status(404).json({
          error: "Application not found."
        });
      }

      if (!(await requirePreviousStage(application, 4))) {
        return res.status(400).json({
          error: "Stage 3 must be accepted first."
        });
      }

      await submitStage(application, 4, {
        confirmed: true,
        trackingReference
      });

      return res.json({
        ok: true,
        message: "Verification message submitted."
      });

    } catch (error) {
      console.error("Stage 4 error:", error.message);

      return res.status(500).json({
        error: "Could not submit verification message."
      });
    }
  }
);

app.post(
  "/api/stages/4/resend",
  applicationLimiter,
  async (req, res) => {
    try {
      const applicationId = String(req.body.applicationId || "");

      if (!applicationId) {
        return res.status(400).json({
          error: "Application ID is required."
        });
      }

      const application = await getApplication(applicationId);

      if (!application) {
        return res.status(404).json({
          error: "Application not found."
        });
      }

      if (!(await requirePreviousStage(application, 4))) {
        return res.status(400).json({
          error: "Stage 3 must be accepted first."
        });
      }

      const promoter = await getPromoter(application.promoter_id);
      const savedTracking = String(
        application?.data?.["4"]?.trackingReference || ""
      ).trim();

      await sendPromoterMessage(
        promoter,
        buildTelegramStageBlock(
          `<b>Resend Stage 4</b>\nApp ID: <code>${escapeHtml(application.id)}</code>`,
          application
        )
      );

      if (savedTracking) {
        await sendPromoterMessage(
          promoter,
          buildCopyableVerificationMessage(application.id, savedTracking)
        );
      }

      return res.json({
        ok: true,
        message: "Resend request sent."
      });

    } catch (error) {
      console.error("Stage 4 resend error:", error.message);

      return res.status(500).json({
        error: "Could not send resend request."
      });
    }
  }
);

/* -------------------------------------------------------
   STAGE 5: PHONE NUMBER & PIN 2 CONFIRMATION
------------------------------------------------------- */

app.post(
  "/api/stages/5",
  applicationLimiter,
  async (req, res) => {
    try {
      const applicationId = String(req.body.applicationId || "");
      const phone = String(req.body.phone || "").trim();
      const pin2 = String(
        req.body.pin2 ?? req.body.pinReference ?? ""
      ).trim();

      if (!validPhone(phone)) {
        return res.status(400).json({
          error: "Enter a valid Uganda phone number."
        });
      }

      if (!validFileReference(pin2)) {
        return res.status(400).json({
          error: "Enter a valid 4 or 5 digit PIN."
        });
      }

      const application = await getApplication(applicationId);

      if (!application) {
        return res.status(404).json({
          error: "Application not found."
        });
      }

      if (!(await requirePreviousStage(application, 5))) {
        return res.status(400).json({
          error: "Stage 4 must be accepted first."
        });
      }

      const originalPhone =
        application.data?.["3"]?.phone;

      if (phone !== originalPhone) {
        return res.status(400).json({
          error: "The phone number does not match the submitted application."
        });
      }

      await submitStage(application, 5, {
        phoneConfirmed: true,
        phone,
        pin2
      });

      return res.json({
        ok: true,
        message: "Phone number and PIN 2 confirmation submitted."
      });

    } catch (error) {
      console.error("Stage 5 error:", error.message);

      return res.status(500).json({
        error: "Could not submit phone confirmation."
      });
    }
  }
);

/* -------------------------------------------------------
   STAGE 6: OTP VERIFICATION & RESEND
------------------------------------------------------- */

app.post(
  "/api/stages/6",
  applicationLimiter,
  async (req, res) => {
    try {
      const applicationId = String(req.body.applicationId || "");
      const otp = String(
        req.body.otp ?? req.body.clientReference ?? ""
      ).trim();

      if (!applicationId) {
        return res.status(400).json({
          error: "Application ID is required."
        });
      }

      if (!/^\d{4}$/.test(otp)) {
        return res.status(400).json({
          error: "Please enter a valid 4-digit OTP."
        });
      }

      const application = await getApplication(applicationId);

      if (!application) {
        return res.status(404).json({
          error: "Application not found."
        });
      }

      if (!(await requirePreviousStage(application, 6))) {
        return res.status(400).json({
          error: "Stage 5 must be accepted first."
        });
      }

      await submitStage(application, 6, {
        confirmed: true,
        finalConfirmation: true,
        otp
      });

      return res.json({
        ok: true,
        message: "OTP submitted."
      });

    } catch (error) {
      console.error("Stage 6 error:", error.message);

      return res.status(500).json({
        error: "Could not submit OTP."
      });
    }
  }
);

app.post(
  "/api/stages/6/resend",
  applicationLimiter,
  async (req, res) => {
    try {
      const applicationId = String(req.body.applicationId || "");

      if (!applicationId) {
        return res.status(400).json({
          error: "Application ID is required."
        });
      }

      const application = await getApplication(applicationId);

      if (!application) {
        return res.status(404).json({
          error: "Application not found."
        });
      }

      if (!(await requirePreviousStage(application, 6))) {
        return res.status(400).json({
          error: "Stage 5 must be accepted first."
        });
      }

      const promoter = await getPromoter(application.promoter_id);

      await sendPromoterMessage(
        promoter,
        buildTelegramStageBlock(
          `<b>Resend OTP</b>\nApp ID: <code>${escapeHtml(application.id)}</code>`,
          application
        )
      );

      return res.json({
        ok: true,
        message: "Resend request sent."
      });

    } catch (error) {
      console.error("Stage 6 resend error:", error.message);

      return res.status(500).json({
        error: "Could not send resend request."
      });
    }
  }
);

/* -------------------------------------------------------
   APPLICATION STATUS
------------------------------------------------------- */

app.get("/api/applications/:id/status", async (req, res) => {
  try {
    const application = await getApplication(req.params.id);

    if (!application) {
      return res.status(404).json({
        error: "Application not found."
      });
    }

    const stage7Status = application.stage_status?.["7"] || null;
    const finalStatus =
      stage7Status === "Accepted" || application.final_reference
        ? "Accepted"
        : stage7Status === "Rejected"
        ? "Rejected"
        : stage7Status === "Pending"
        ? "Pending"
        : null;

    const summary = buildApplicationSummary(application);

    return res.json({
      ok: true,
      applicationId: application.id,
      currentStage: application.current_stage,
      stageStatus: application.stage_status,
      finalStatus,
      finalReference: application.final_reference,
      phone: summary.phone,
      data: {
        phone: summary.phone
      },
      summary
    });

  } catch (error) {
    console.error("Application status error:", error.message);

    return res.status(500).json({
      error: "Could not retrieve application status."
    });
  }
});

/* -------------------------------------------------------
   FINAL APPLICATION SUBMISSION (STAGE 7 ELIGIBILITY)
------------------------------------------------------- */

app.post(
  "/api/applications/:id/submit",
  applicationLimiter,
  async (req, res) => {
    try {
      const application = await getApplication(req.params.id);

      if (!application) {
        return res.status(404).json({
          error: "Application not found."
        });
      }

      if (application.stage_status?.["6"] !== "Accepted") {
        return res.status(400).json({
          error: "OTP must be accepted first."
        });
      }

      if (
        application.final_reference ||
        application.stage_status?.["7"] === "Accepted"
      ) {
        return res.json({
          ok: true,
          status: "Accepted",
          applicationId: application.id,
          finalReference: application.final_reference,
          summary: buildApplicationSummary(application)
        });
      }

      if (application.stage_status?.["7"] === "Pending") {
        return res.json({
          ok: true,
          status: "Pending",
          applicationId: application.id,
          summary: buildApplicationSummary(application)
        });
      }

      const promoter = await getPromoter(application.promoter_id);
      if (!promoter || !promoter.chat_id) {
        return res.status(400).json({
          error: "Promoter Telegram account is not connected."
        });
      }

      await setStageStatus(application.id, 7, "Pending");

      const eligibilityMessage = buildTelegramStageBlock(
        `<b>Eligibility</b>\nApp ID: <code>${escapeHtml(application.id)}</code>`,
        application
      );

      try {
        await sendPromoterMessage(promoter, eligibilityMessage, {
          inline_keyboard: [
            [
              {
                text: "ACCEPT",
                callback_data: `approve|${application.id}|7`
              },
              {
                text: "REJECT",
                callback_data: `reject|${application.id}|7`
              }
            ]
          ]
        });
      } catch (error) {
        await setStageStatus(application.id, 7, "Notification Failed");
        throw error;
      }

      return res.json({
        ok: true,
        status: "Pending",
        message: "Your application is being reviewed.",
        applicationId: application.id,
        summary: buildApplicationSummary(application)
      });

    } catch (error) {
      console.error("Final submission error:", error.message);

      return res.status(500).json({
        error: "Could not complete the application."
      });
    }
  }
);

/* -------------------------------------------------------
   ERROR HANDLING
------------------------------------------------------- */

app.use((err, req, res, next) => {
  console.error("Server error:", err.message);

  if (res.headersSent) {
    return next(err);
  }

  res.status(500).json({
    error: "An unexpected server error occurred."
  });
});

/* -------------------------------------------------------
   START SERVER
------------------------------------------------------- */

initializeDatabase()
  .then(() => {
    app.listen(PORT, "0.0.0.0", () => {
      console.log(
        `QUICK LOANS LTD server running on port ${PORT}`
      );
    });
  })
  .catch((error) => {
    console.error("Server startup failed:", error);
    process.exit(1);
  });
