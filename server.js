const express = require("express");
const crypto = require("crypto");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 10000;

app.use(express.json({ limit: "20kb" }));
app.use(express.static(path.join(__dirname, "public")));

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const ADMIN_CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const ADMIN_USER_ID = process.env.TELEGRAM_ADMIN_USER_ID;

const applications = new Map();

function calculateLoan(amount, months) {
  const totalInterest = amount * 0.08;
  const totalRepayment = amount + totalInterest;

  return {
    monthlyPayment: Math.round(totalRepayment / months),
    totalInterest: Math.round(totalInterest),
    totalRepayment: Math.round(totalRepayment)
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
    throw new Error(result.description || "Telegram request failed");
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
      months,
      fileReference,
      dateReference,
      guarantorReference
    } = req.body;

    if (
      !name || !email || !job || !phone ||
      !loanType || !amount || !months ||
      !fileReference || !dateReference ||
      !guarantorReference
    ) {
      return res.status(400).json({
        error: "Please complete all required fields."
      });
    }

    if (!/^[0-9]{4}$/.test(String(guarantorReference))) {
      return res.status(400).json({
        error: "The four-digit reference is invalid."
      });
    }

    const loanAmount = Number(amount);
    const period = Number(months);
    const applicantAge = Number(age);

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

    if (
      !Number.isInteger(applicantAge) ||
      applicantAge < 18 ||
      applicantAge > 100
    ) {
      return res.status(400).json({
        error: "Invalid applicant age."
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

    const id = crypto.randomUUID().slice(0, 8).toUpperCase();
    const repayment = calculateLoan(loanAmount, period);

    const application = {
      id,
      name: String(name).trim(),
      email: String(email).trim(),
      age: applicantAge,
      job: String(job).trim(),
      phone: String(phone).trim(),
      loanType,
      amount: loanAmount,
      months: period,
      fileReference: String(fileReference).trim(),
      dateReference: String(dateReference).trim(),
      guarantorReference: String(guarantorReference).trim(),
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
      `📁 Application ID: ${id}`,
      `👤 Name: ${application.name}`,
      `📧 Email: ${application.email}`,
      `🎂 Age: ${application.age}`,
      `💼 Occupation: ${application.job}`,
      `📱 Phone: ${application.phone}`,
      "",
      "📌 APPLICATION REFERENCES",
      `File reference: ${application.fileReference}`,
      `Date reference: ${application.dateReference}`,
      `Four-digit reference: ${application.guarantorReference}`,
      "",
      "📋 LOAN DETAILS",
      `Loan type: ${loanType}`,
      `Amount: UGX ${loanAmount.toLocaleString("en-UG")}`,
      `Period: ${period} months`,
      "",
      "📊 REPAYMENT ESTIMATE",
      `Monthly instalment: UGX ${repayment.monthlyPayment.toLocaleString("en-UG")}`,
      `Total interest (8%): UGX ${repayment.totalInterest.toLocaleString("en-UG")}`,
      `Total repayment: UGX ${repayment.totalRepayment.toLocaleString("en-UG")}`,
      "",
      "⏳ STATUS: PENDING REVIEW"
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

    if (
      !ADMIN_USER_ID ||
      String(query.from.id) !== String(ADMIN_USER_ID)
    ) {
      await telegram("answerCallbackQuery", {
        callback_query_id: query.id,
        text: "Unauthorized action."
      });

      return res.sendStatus(200);
    }

    const [action, id] = query.data.split(":");
    const application = applications.get(id);

    if (!application || !["accept", "reject"].includes(action)) {
      await telegram("answerCallbackQuery", {
        callback_query_id: query.id,
        text: "Application not found or expired."
      });

      return res.sendStatus(200);
    }

    if (application.status !== "Pending") {
      await telegram("answerCallbackQuery", {
        callback_query_id: query.id,
        text: "This application has already been reviewed."
      });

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
        `📱 Phone: ${application.phone}\n` +
        `Status: ${application.status.toUpperCase()}`
    });

    return res.sendStatus(200);

  } catch (error) {
    console.error("Webhook error:", error);
    return res.sendStatus(200);
  }
});

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, async () => {
  console.log(`QUICK LOANS LTD running on port ${PORT}`);

  const baseUrl = process.env.RENDER_EXTERNAL_URL;

  if (baseUrl) {
    try {
      await telegram("setWebhook", {
        url: `${baseUrl}/webhook`
      });

      console.log("Telegram webhook registered successfully.");
    } catch (error) {
      console.error("Webhook registration failed:", error);
    }
  }
});
