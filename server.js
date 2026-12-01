const express = require("express");
const crypto = require("crypto");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 10000;

app.use(express.json({ limit: "20kb" }));
app.use(express.static(path.join(__dirname, "public")));

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const ADMIN_CHAT_ID = process.env.TELEGRAM_CHAT_ID;

const applications = new Map();

function calculateLoan(amount, months) {
  const rate = 0.08;
  const monthlyPayment =
    amount * rate / (1 - Math.pow(1 + rate, -months));

  const total = monthlyPayment * months;

  return {
    monthlyPayment: Math.round(monthlyPayment),
    totalInterest: Math.round(total - amount),
    totalRepayment: Math.round(total)
  };
}

async function telegram(method, data) {
  if (!BOT_TOKEN) {
    throw new Error("Telegram bot is not configured");
  }

  const response = await fetch(
    `https://api.telegram.org/bot${BOT_TOKEN}/${method}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data)
    }
  );

  const result = await response.json();

  if (!result.ok) {
    throw new Error("Telegram request failed");
  }

  return result;
}

app.post("/api/applications", async (req, res) => {
  try {
    const {
      name,
      email,
      age,
      job,
      phone,
      loanType,
      amount,
      months
    } = req.body;

    if (!name || !email || !job || !phone ||
        !loanType || !amount || !months) {
      return res.status(400).json({
        error: "Please complete all required fields."
      });
    }

    const loanAmount = Number(amount);
    const period = Number(months);

    if (
      !Number.isFinite(loanAmount) ||
      loanAmount < 50000 ||
      loanAmount > 20000000 ||
      !Number.isInteger(period) ||
      period < 3 ||
      period > 48
    ) {
      return res.status(400).json({
        error: "Invalid loan amount or repayment period."
      });
    }

    const validTypes = [
      "Personal",
      "Emergency",
      "School Fees",
      "Business"
    ];

    if (!validTypes.includes(loanType)) {
      return res.status(400).json({
        error: "Invalid loan category."
      });
    }

    if (!Number.isInteger(Number(age)) ||
        Number(age) < 18 || Number(age) > 100) {
      return res.status(400).json({
        error: "Invalid applicant age."
      });
    }

    const id = crypto.randomUUID().slice(0, 8).toUpperCase();
    const repayment = calculateLoan(loanAmount, period);

    const application = {
      id,
      name,
      email,
      age: Number(age),
      job,
      phone,
      loanType,
      amount: loanAmount,
      months: period,
      repayment,
      status: "Pending",
      createdAt: new Date().toISOString()
    };

    applications.set(id, application);

    const message = [
      "🏦 QUICK LOANS LTD",
      "━━━━━━━━━━━━━━━━",
      "📩 NEW LOAN APPLICATION",
      "",
      `📁 File reference: ${id}`,
      `👤 Name: ${name}`,
      `📧 Email: ${email}`,
      `🎂 Age: ${age}`,
      `💼 Job: ${job}`,
      `📱 Phone: ${phone}`,
      "",
      `📋 Loan type: ${loanType}`,
      `💰 Amount: UGX ${loanAmount.toLocaleString("en-UG")}`,
      `📅 Period: ${period} months`,
      "",
      "📊 REPAYMENT ESTIMATE",
      `Monthly instalment: UGX ${repayment.monthlyPayment.toLocaleString("en-UG")}`,
      `Total interest: UGX ${repayment.totalInterest.toLocaleString("en-UG")}`,
      `Total repayment: UGX ${repayment.totalRepayment.toLocaleString("en-UG")}`,
      "",
      "⏳ Status: PENDING REVIEW"
    ].join("\n");

    await telegram("sendMessage", {
      chat_id: ADMIN_CHAT_ID,
      text: message,
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: "✅ ACCEPT",
              callback_data: `accept:${id}`
            },
            {
              text: "❌ REJECT",
              callback_data: `reject:${id}`
            }
          ]
        ]
      }
    });

    res.json({
      success: true,
      reference: id,
      message: "Application received for review."
    });

  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Unable to submit application. Please try again."
    });
  }
});

app.post("/webhook", async (req, res) => {
  try {
    const update = req.body;

    if (!update.callback_query) {
      return res.sendStatus(200);
    }

    const query = update.callback_query;
    const adminId = String(ADMIN_CHAT_ID);
    const senderId = String(query.from.id);

    if (senderId !== adminId) {
      await telegram("answerCallbackQuery", {
        callback_query_id: query.id,
        text: "Unauthorized action."
      });
      return res.sendStatus(200);
    }

    const [action, id] = query.data.split(":");
    const application = applications.get(id);

    if (!application || !["accept", "reject"].includes(action)) {
      return res.sendStatus(200);
    }

    application.status =
      action === "accept" ? "Accepted" : "Rejected";

    await telegram("answerCallbackQuery", {
      callback_query_id: query.id,
      text: application.status
    });

    await telegram("editMessageReplyMarkup", {
      chat_id: query.message.chat.id,
      message_id: query.message.message_id,
      reply_markup: { inline_keyboard: [] }
    });

    await telegram("sendMessage", {
      chat_id: query.message.chat.id,
      text:
        `📁 Application: ${id}\n` +
        `👤 Customer: ${application.name}\n` +
        `Status: ${application.status.toUpperCase()}`
    });

    return res.sendStatus(200);

  } catch (error) {
    console.error(error);
    return res.sendStatus(200);
  }
});

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log(`QUICK LOANS LTD running on port ${PORT}`);
});
