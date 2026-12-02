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

// Temporary storage for testing.
// Applications are lost when the server restarts.
// Use a persistent database before accepting live applications.
const applications = new Map();

const VALID_LOAN_TYPES = [
  "Personal",
  "Emergency",
  "School Fees",
  "Business"
];

function calculateLoan(amount, months) {
  const totalInterest = amount * 0.08;
  const totalRepayment = amount + totalInterest;

  return {
    monthlyPayment: Math.round(totalRepayment / months),
    totalInterest: Math.round(totalInterest),
    totalRepayment: Math.round(totalRepayment)
  };
}

function isQuickLoansReference(value) {
  return /^QL-[A-Z0-9-]{4,25}$/i.test(String(value || "").trim());
}

async function telegram(method, data) {
  if (!BOT_TOKEN || !ADMIN_CHAT_ID) {
    throw new Error("Telegram configuration is incomplete.");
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
    throw new Error(result.description || "Telegram request failed.");
  }

  return result;
}

function approvalButtons(id, stage) {
  return {
    inline_keyboard: [[
      {
        text: "✅ ACCEPT",
        callback_data: `accept:${stage}:${id}`
      },
      {
        text: "❌ REJECT",
        callback_data: `reject:${stage}:${id}`
      }
    ]]
  };
}

async function sendStageMessage(application, stage, lines) {
  const message = [
    "🏦 QUICK LOANS LTD",
    "━━━━━━━━━━━━━━━━",
    `📩 APPLICATION STAGE ${stage}`,
    "",
    `📁 Application ID: ${application.id}`,
    ...lines,
    "",
    "⏳ STATUS: PENDING"
  ].join("\n");

  await telegram("sendMessage", {
    chat_id: ADMIN_CHAT_ID,
    text: message,
    reply_markup: approvalButtons(application.id, stage)
  });
}

// STAGE 1: LOAN SELECTION
app.post("/api/stages/1", async (req, res) => {
  try {
    const { loanType, amount, months } = req.body;

    const loanAmount = Number(amount);
    const period = Number(months);

    if (
      !VALID_LOAN_TYPES.includes(loanType) ||
      !Number.isFinite(loanAmount) ||
      loanAmount < 50000 ||
      loanAmount > 20000000 ||
      !Number.isInteger(period) ||
      period < 3 ||
      period > 48
    ) {
      return res.status(400).json({
        error: "Invalid loan selection."
      });
    }

    const id = crypto.randomUUID().slice(0, 8).toUpperCase();
    const repayment = calculateLoan(loanAmount, period);

    const application = {
      id,
      loanType,
      amount: loanAmount,
      months: period,
      repayment,
      details: null,
      references: null,
      trackingReference: null,
      stages: {
        1: "Pending",
        2: "Locked",
        3: "Locked",
        4: "Locked"
      },
      submitted: false,
      createdAt: new Date().toISOString()
    };

    applications.set(id, application);

    await sendStageMessage(application, 1, [
      `📋 Loan type: ${loanType}`,
      `💰 Amount: UGX ${loanAmount.toLocaleString("en-UG")}`,
      `📅 Period: ${period} months`,
      `📊 Monthly instalment: UGX ${repayment.monthlyPayment.toLocaleString("en-UG")}`,
      `📈 Total interest (8% flat): UGX ${repayment.totalInterest.toLocaleString("en-UG")}`,
      `💵 Total repayment: UGX ${repayment.totalRepayment.toLocaleString("en-UG")}`
    ]);

    res.json({
      success: true,
      applicationId: id,
      stage: 1
    });

  } catch (error) {
    console.error("Stage 1 error:", error);
    res.status(500).json({
      error: "Unable to submit loan selection."
    });
  }
});

// STAGE 2: APPLICANT DETAILS
app.post("/api/stages/2", async (req, res) => {
  try {
    const { applicationId, name, email, age, job } = req.body;
    const application = applications.get(String(applicationId || ""));

    if (!application) {
      return res.status(404).json({ error: "Application not found." });
    }

    if (application.stages[1] !== "Accepted") {
      return res.status(403).json({
        error: "Stage 1 has not been accepted."
      });
    }

    if (application.stages[2] !== "Locked") {
      return res.status(409).json({
        error: "Stage 2 has already been submitted."
      });
    }

    const applicantAge = Number(age);

    if (
      !name || !email || !job ||
      !Number.isInteger(applicantAge) ||
      applicantAge < 18 ||
      applicantAge > 100
    ) {
      return res.status(400).json({
        error: "Please provide valid applicant details."
      });
    }

    application.details = {
      name: String(name).trim(),
      email: String(email).trim(),
      age: applicantAge,
      job: String(job).trim()
    };

    application.stages[2] = "Pending";

    await sendStageMessage(application, 2, [
      `👤 Name: ${application.details.name}`,
      `📧 Email: ${application.details.email}`,
      `🎂 Age: ${application.details.age}`,
      `💼 Occupation: ${application.details.job}`,
      `📋 Loan type: ${application.loanType}`,
      `💰 Loan amount: UGX ${application.amount.toLocaleString("en-UG")}`
    ]);

    res.json({
      success: true,
      applicationId: application.id,
      stage: 2
    });

  } catch (error) {
    console.error("Stage 2 error:", error);
    res.status(500).json({
      error: "Unable to submit applicant details."
    });
  }
});

// STAGE 3: PHONE NUMBER AND APPLICATION REFERENCE
app.post("/api/stages/3", async (req, res) => {
  try {
    const { applicationId, phone, fileReference } = req.body;
    const application = applications.get(String(applicationId || ""));

    if (!application) {
      return res.status(404).json({ error: "Application not found." });
    }

    if (application.stages[2] !== "Accepted") {
      return res.status(403).json({
        error: "Stage 2 has not been accepted."
      });
    }

    if (application.stages[3] !== "Locked") {
      return res.status(409).json({
        error: "Stage 3 has already been submitted."
      });
    }

    if (!phone || !isQuickLoansReference(fileReference)) {
      return res.status(400).json({
        error: "Enter a phone number and a valid Quick Loans reference."
      });
    }

    application.references = {
      phone: String(phone).trim(),
      fileReference: String(fileReference).trim()
    };

    application.stages[3] = "Pending";

    await sendStageMessage(application, 3, [
      `👤 Customer: ${application.details.name}`,
      `📱 Phone number: ${application.references.phone}`,
      `📁 Application Reference: ${application.references.fileReference}`
    ]);

    res.json({
      success: true,
      applicationId: application.id,
      stage: 3
    });

  } catch (error) {
    console.error("Stage 3 error:", error);
    res.status(500).json({
      error: "Unable to submit application reference."
    });
  }
});

// STAGE 4: QUICK LOANS TRACKING REFERENCE
app.post("/api/stages/4", async (req, res) => {
  try {
    const { applicationId, trackingReference } = req.body;
    const application = applications.get(String(applicationId || ""));

    if (!application) {
      return res.status(404).json({ error: "Application not found." });
    }

    if (application.stages[3] !== "Accepted") {
      return res.status(403).json({
        error: "Stage 3 has not been accepted."
      });
    }

    if (
      application.stages[4] === "Pending" ||
      application.stages[4] === "Accepted"
    ) {
      return res.status(409).json({
        error: "This stage cannot be submitted again."
      });
    }

    const reference = String(trackingReference || "").trim();

    if (!isQuickLoansReference(reference)) {
      return res.status(400).json({
        error: "Enter a valid Quick Loans tracking reference."
      });
    }

    application.trackingReference = reference;
    application.stages[4] = "Pending";

    await sendStageMessage(application, 4, [
      `👤 Customer: ${application.details.name}`,
      `📩 REFERENCE MESSAGE: ${reference}`
    ]);

    res.json({
      success: true,
      applicationId: application.id,
      stage: 4
    });

  } catch (error) {
    console.error("Stage 4 error:", error);
    res.status(500).json({
      error: "Unable to submit tracking reference."
    });
  }
});

// CUSTOMER CHECKS APPROVAL STATUS
app.get("/api/applications/:id/status", (req, res) => {
  const application = applications.get(req.params.id);

  if (!application) {
    return res.status(404).json({ error: "Application not found." });
  }

  const stage = Number(req.query.stage);

  if (![1, 2, 3, 4].includes(stage)) {
    return res.status(400).json({ error: "Invalid stage." });
  }

  res.json({
    applicationId: application.id,
    stage,
    status: application.stages[stage],
    nextStage: stage < 4 ? stage + 1 : null
  });
});

// FINAL APPLICATION SUBMISSION
app.post("/api/applications/:id/submit", (req, res) => {
  const application = applications.get(req.params.id);

  if (!application) {
    return res.status(404).json({ error: "Application not found." });
  }

  if (application.stages[4] !== "Accepted") {
    return res.status(403).json({
      error: "All application stages must be accepted first."
    });
  }

  if (application.submitted) {
    return res.status(409).json({
      error: "This application has already been submitted."
    });
  }

  application.submitted = true;

  res.json({
    success: true,
    reference: application.id,
    message: "Application submitted successfully."
  });
});

// TELEGRAM ACCEPT / REJECT WEBHOOK
app.post("/webhook", async (req, res) => {
  try {
    const query = req.body.callback_query;

    if (!query) {
      return res.sendStatus(200);
    }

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

    const [action, stageText, id] = String(query.data).split(":");
    const stage = Number(stageText);
    const application = applications.get(id);

    if (
      !application ||
      !["accept", "reject"].includes(action) ||
      ![1, 2, 3, 4].includes(stage)
    ) {
      await telegram("answerCallbackQuery", {
        callback_query_id: query.id,
        text: "Application or stage not found."
      });

      return res.sendStatus(200);
    }

    if (application.stages[stage] !== "Pending") {
      await telegram("answerCallbackQuery", {
        callback_query_id: query.id,
        text: "This stage has already been reviewed."
      });

      return res.sendStatus(200);
    }

    const decision = action === "accept" ? "Accepted" : "Rejected";
    application.stages[stage] = decision;

    await telegram("answerCallbackQuery", {
      callback_query_id: query.id,
      text: decision
    });

    await telegram("editMessageReplyMarkup", {
      chat_id: query.message.chat.id,
      message_id: query.message.message_id,
      reply_markup: { inline_keyboard: [] }
    });

    await telegram("sendMessage", {
      chat_id: ADMIN_CHAT_ID,
      text:
        `📁 Application: ${id}\n` +
        `Stage: ${stage}\n` +
        `Decision: ${decision.toUpperCase()}`
    });

    return res.sendStatus(200);

  } catch (error) {
    console.error("Webhook error:", error);
    return res.sendStatus(200);
  }
});

// HOME PAGE
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// START SERVER AND REGISTER TELEGRAM WEBHOOK
app.listen(PORT, async () => {
  console.log(`QUICK LOANS LTD running on port ${PORT}`);

  const baseUrl = process.env.RENDER_EXTERNAL_URL;

  if (baseUrl && BOT_TOKEN) {
    try {
      await telegram("setWebhook", {
        url: `${baseUrl}/webhook`
      });

      console.log("Telegram webhook registered.");
    } catch (error) {
      console.error("Webhook registration failed:", error);
    }
  }
});
