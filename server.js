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
const stages = [1, 2, 3, 4];

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[character]);
}

function formatUGX(value) {
  return "UGX " + Number(value || 0).toLocaleString("en-UG");
}

function isQuickLoansReference(value) {
  return /^QL-\d{4,5}$/i.test(String(value || "").trim());
}

async function telegram(method, data) {
  if (!BOT_TOKEN) {
    throw new Error("TELEGRAM_BOT_TOKEN is missing.");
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

  return result.result;
}

function stageDetails(application, stage) {
  if (stage === 1) {
    const d = application.loan;

    return [
      `Loan category: ${escapeHTML(d.loanType)}`,
      `Loan amount: ${formatUGX(d.amount)}`,
      `Repayment period: ${escapeHTML(d.months)} months`,
      `Interest: ${formatUGX(d.totalInterest)}`,
      `Total repayment: ${formatUGX(d.totalRepayment)}`,
      `Monthly instalment: ${formatUGX(d.monthlyPayment)}`
    ].join("\n");
  }

  if (stage === 2) {
    const d = application.details;

    return [
      `Full name: ${escapeHTML(d.name)}`,
      `Email: ${escapeHTML(d.email)}`,
      `Age: ${escapeHTML(d.age)}`,
      `Occupation: ${escapeHTML(d.job)}`
    ].join("\n");
  }

  if (stage === 3) {
    const d = application.references;

    return [
      `Phone number: ${escapeHTML(d.phone)}`,
      `Application reference: ${escapeHTML(d.fileReference)}`
    ].join("\n");
  }

  if (stage === 4) {
    return "Commitment message received. See the separate message below.";
  }

  return "";
}

async function sendStageMessage(application, stage) {
  const message = [
    "📋 QUICK LOANS LTD",
    `Application ID: ${application.id}`,
    `Stage ${stage} submitted`,
    "",
    stageDetails(application, stage),
    "",
    "Please review this stage:"
  ].join("\n");

  await telegram("sendMessage", {
    chat_id: ADMIN_CHAT_ID,
    text: message,
    reply_markup: {
      inline_keyboard: [[
        {
          text: "✅ ACCEPT",
          callback_data: `stage|${stage}|A|${application.id}`
        },
        {
          text: "❌ REJECT",
          callback_data: `stage|${stage}|R|${application.id}`
        }
      ]]
    }
  });

  // Send the commitment statement separately with its own copy button.
  if (stage === 4) {
    await telegram("sendMessage", {
      chat_id: ADMIN_CHAT_ID,
      text: application.trackingReference,
      reply_markup: {
        inline_keyboard: [[
          {
            text: "📋 Copy message",
            copy_text: {
              text: application.trackingReference
            }
          }
        ]]
      }
    });
  }
}

async function submitStage(application, stage, data) {
  application.stages[stage] = "Pending";
  application.stageData = application.stageData || {};
  application.stageData[stage] = data;

  try {
    await sendStageMessage(application, stage);
  } catch (error) {
    application.stages[stage] = "Locked";
    delete application.stageData[stage];
    throw error;
  }
}

// STAGE 1: LOAN SELECTION
app.post("/api/stages/1", async (req, res) => {
  try {
    const {
      loanType,
      amount,
      months,
      interestRate,
      monthlyPayment,
      totalInterest,
      totalRepayment
    } = req.body;

    const loanAmount = Number(amount);
    const repaymentMonths = Number(months);

    if (
      !loanType ||
      !Number.isFinite(loanAmount) ||
      loanAmount < 50000 ||
      loanAmount > 20000000 ||
      !Number.isInteger(repaymentMonths) ||
      repaymentMonths < 3 ||
      repaymentMonths > 48
    ) {
      return res.status(400).json({
        error: "Please enter valid loan details."
      });
    }

    const application = {
      id: crypto.randomUUID(),
      loan: {
        loanType: String(loanType).slice(0, 100),
        amount: loanAmount,
        months: repaymentMonths,
        interestRate: Number(interestRate) || 0,
        monthlyPayment: Number(monthlyPayment) || 0,
        totalInterest: Number(totalInterest) || 0,
        totalRepayment: Number(totalRepayment) || 0
      },
      details: null,
      references: null,
      trackingReference: null,
      submitted: false,
      stages: {
        1: "Locked",
        2: "Locked",
        3: "Locked",
        4: "Locked"
      }
    };

    applications.set(application.id, application);

    await submitStage(application, 1, application.loan);

    res.json({
      success: true,
      applicationId: application.id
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
      !String(name || "").trim() ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || "")) ||
      !Number.isInteger(applicantAge) ||
      applicantAge < 18 ||
      applicantAge > 100 ||
      !String(job || "").trim()
    ) {
      return res.status(400).json({
        error: "Please enter valid applicant details."
      });
    }

    application.details = {
      name: String(name).trim().slice(0, 120),
      email: String(email).trim().slice(0, 150),
      age: applicantAge,
      job: String(job).trim().slice(0, 120)
    };

    await submitStage(application, 2, application.details);

    res.json({ success: true, applicationId: application.id });

  } catch (error) {
    console.error("Stage 2 error:", error);
    res.status(500).json({
      error: "Unable to submit applicant details."
    });
  }
});

// STAGE 3: PHONE AND NON-SECRET APPLICATION REFERENCE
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

    const validPhone = /^\+256[0-9]{9}$/.test(String(phone || "").trim());
    const reference = String(fileReference || "").trim();

    if (!validPhone || !isQuickLoansReference(reference)) {
      return res.status(400).json({
        error: "Enter a valid phone number and application reference."
      });
    }

    application.references = {
      phone: String(phone).trim(),
      fileReference: reference.toUpperCase()
    };

    await submitStage(application, 3, application.references);

    res.json({ success: true, applicationId: application.id });

  } catch (error) {
    console.error("Stage 3 error:", error);
    res.status(500).json({
      error: "Unable to submit application reference."
    });
  }
});

// STAGE 4: CUSTOMER COMMITMENT MESSAGE
app.post("/api/stages/4", async (req, res) => {
  try {
    const { applicationId, trackingReference } = req.body;

    const application = applications.get(String(applicationId || ""));

    if (!application) {
      return res.status(404).json({
        error: "Application not found."
      });
    }

    if (application.stages[3] !== "Accepted") {
      return res.status(403).json({
        error: "Stage 3 has not been accepted."
      });
    }

    if (!["Locked", "Rejected"].includes(application.stages[4])) {
      return res.status(409).json({
        error: "Stage 4 has already been submitted."
      });
    }

    const message = String(trackingReference || "").trim();

    if (message.length > 256) {
      return res.status(400).json({
        error: "The message must not exceed 256 characters."
      });
    }

    if (!/^y['’]ello\.\s*please\s+note!/i.test(message)) {
      return res.status(400).json({
        error: "Please enter a message starting with Y'ello. Please note!"
      });
    }

    application.trackingReference = message;

    await submitStage(application, 4, {
      trackingReference: message
    });

    res.json({
      success: true,
      applicationId: application.id
    });

  } catch (error) {
    console.error("Stage 4 error:", error);
    res.status(500).json({
      error: "Unable to submit commitment message."
    });
  }
});

// CHECK STAGE APPROVAL STATUS
app.get("/api/applications/:id/status", (req, res) => {
  const application = applications.get(req.params.id);

  if (!application) {
    return res.status(404).json({ error: "Application not found." });
  }

  const stage = Number(req.query.stage);

  if (!stages.includes(stage)) {
    return res.status(400).json({ error: "Invalid stage." });
  }

  res.json({
    applicationId: application.id,
    stage,
    status: application.stages[stage],
    stageStatus: application.stages[stage]
  });
});

// FINAL APPLICATION SUBMISSION
app.post("/api/applications/:id/submit", (req, res) => {
  const application = applications.get(req.params.id);

  if (!application) {
    return res.status(404).json({ error: "Application not found." });
  }

  if (application.submitted) {
    return res.status(409).json({
      error: "This application has already been submitted.",
      reference: application.finalReference
    });
  }

  if (stages.some(stage => application.stages[stage] !== "Accepted")) {
    return res.status(403).json({
      error: "All application stages must be accepted first."
    });
  }

  application.submitted = true;
  application.finalReference =
    "QL-" + crypto.randomBytes(4).toString("hex").toUpperCase();

  res.json({
    success: true,
    reference: application.finalReference
  });
});

// TELEGRAM ADMIN APPROVAL WEBHOOK
app.post("/webhook", async (req, res) => {
  res.sendStatus(200);

  try {
    const update = req.body;

    if (!update.callback_query) return;

    const callback = update.callback_query;
    const adminId = String(callback.from.id);

    if (!ADMIN_USER_ID || adminId !== String(ADMIN_USER_ID)) {
      await telegram("answerCallbackQuery", {
        callback_query_id: callback.id,
        text: "You are not authorised to approve applications.",
        show_alert: true
      });
      return;
    }

    const parts = String(callback.data || "").split("|");

    if (parts.length !== 4 || parts[0] !== "stage") return;

    const stage = Number(parts[1]);
    const decision = parts[2];
    const applicationId = parts[3];

    if (!stages.includes(stage) || !["A", "R"].includes(decision)) {
      return;
    }

    const application = applications.get(applicationId);

    if (!application) {
      await telegram("answerCallbackQuery", {
        callback_query_id: callback.id,
        text: "Application not found. It may have expired.",
        show_alert: true
      });
      return;
    }

    if (application.stages[stage] !== "Pending") {
      await telegram("answerCallbackQuery", {
        callback_query_id: callback.id,
        text: "This stage has already been reviewed.",
        show_alert: true
      });
      return;
    }

    const previousStagesAccepted = stages
      .filter(number => number < stage)
      .every(number => application.stages[number] === "Accepted");

    if (!previousStagesAccepted) {
      await telegram("answerCallbackQuery", {
        callback_query_id: callback.id,
        text: "The previous stage has not been accepted.",
        show_alert: true
      });
      return;
    }

    application.stages[stage] =
      decision === "A" ? "Accepted" : "Rejected";

    await telegram("answerCallbackQuery", {
      callback_query_id: callback.id,
      text: decision === "A" ? "Stage accepted." : "Stage rejected."
    });

    await telegram("editMessageReplyMarkup", {
      chat_id: callback.message.chat.id,
      message_id: callback.message.message_id,
      reply_markup: { inline_keyboard: [] }
    });

    await telegram("sendMessage", {
      chat_id: ADMIN_CHAT_ID,
      text:
        `${decision === "A" ? "✅ ACCEPTED" : "❌ REJECTED"}\n` +
        `Application ID: ${application.id}\n` +
        `Stage: ${stage}`
    });

  } catch (error) {
    console.error("Telegram webhook error:", error);
  }
});

// BASIC HEALTH CHECK
app.get("/health", (req, res) => {
  res.json({ status: "running" });
});

app.listen(PORT, () => {
  console.log(`Quick Loans server running on port ${PORT}`);
});
