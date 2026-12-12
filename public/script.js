const STAGE_FLOW = [
  "/index.html",
  "/details.html",
  "/details-confirmation.html",
  "/otp.html",
  "/confirmation.html"
];

const STORAGE_KEYS = {
  promoterRef: "quickLoansPromoterRef",
  applicationId: "quickLoansApplicationId",
  draft: "quickLoansDraft",
  currentStage: "quickLoansCurrentStage",
  waitingStage1: "quickLoansWaitingStage1",
  completed: "quickLoansCompleted"
};

function normalizePath(pathname = window.location.pathname) {
  if (!pathname || pathname === "/") return "/index.html";
  return pathname;
}

function saveCurrentStage(stagePath = normalizePath()) {
  const cleanPath = normalizePath(stagePath);
  if (STAGE_FLOW.includes(cleanPath)) {
    localStorage.setItem(STORAGE_KEYS.currentStage, cleanPath);
    localStorage.setItem(STORAGE_KEYS.completed, "false");
  }
}

function getPreviousStage(currentPath = normalizePath()) {
  const cleanPath = normalizePath(currentPath);
  const idx = STAGE_FLOW.indexOf(cleanPath);
  return idx > 0 ? STAGE_FLOW[idx - 1] : null;
}

function goBack(currentPath = normalizePath()) {
  const prevStage = getPreviousStage(currentPath);
  if (prevStage) {
    localStorage.setItem(STORAGE_KEYS.waitingStage1, "false");
    localStorage.setItem(STORAGE_KEYS.currentStage, prevStage);
    window.location.href = prevStage;
  }
}

// Expose globally so HTML Back buttons can call onclick="goBack()"
window.goBack = goBack;

function bindBackButtons() {
  const currentPath = normalizePath();
  const prevStage = getPreviousStage(currentPath);

  document.querySelectorAll("[data-back-button], .back-btn").forEach((btn) => {
    if (!prevStage) {
      btn.style.display = "none";
      return;
    }
    btn.style.display = "";
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      goBack(currentPath);
    });
  });
}

const urlParams = new URLSearchParams(window.location.search);

const promoterRef =
  urlParams.get("ref") ||
  localStorage.getItem(STORAGE_KEYS.promoterRef) ||
  sessionStorage.getItem(STORAGE_KEYS.promoterRef);

if (promoterRef) {
  localStorage.setItem(STORAGE_KEYS.promoterRef, promoterRef);
  sessionStorage.setItem(STORAGE_KEYS.promoterRef, promoterRef);
}

const currentPath = normalizePath();
const isCompleted = localStorage.getItem(STORAGE_KEYS.completed) === "true";
const savedStage = localStorage.getItem(STORAGE_KEYS.currentStage);

// If user retaps the root link (/ or /index.html) and has an active saved stage, resume there
if (
  currentPath === "/index.html" &&
  urlParams.get("restart") !== "1" &&
  !isCompleted &&
  savedStage &&
  savedStage !== "/index.html" &&
  STAGE_FLOW.includes(savedStage)
) {
  window.location.replace(savedStage);
} else {
  saveCurrentStage(currentPath);
}

const amountInput = document.getElementById("amount");
const monthsInput = document.getElementById("months");
const loanTypeInput = document.getElementById("loanType");
const loanForm = document.getElementById("loanForm");

const monthlyPaymentDisplay = document.getElementById("monthlyPayment");
const totalInterestDisplay = document.getElementById("totalInterest");
const totalRepaymentDisplay = document.getElementById("totalRepayment");
const displayAmount = document.getElementById("displayAmount");

const MIN_LOAN = 50000;
const MAX_LOAN = 20000000;
const INTEREST_RATE = 0.08;

function formatUGX(value) {
  return "UGX " + Math.round(value).toLocaleString("en-UG");
}

function calculateLoan() {
  if (!amountInput || !monthsInput) return null;

  const amount = Number(amountInput.value);
  const months = Number(monthsInput.value);

  if (
    !Number.isFinite(amount) ||
    amount < MIN_LOAN ||
    amount > MAX_LOAN ||
    !Number.isInteger(months) ||
    months < 3 ||
    months > 48
  ) {
    if (monthlyPaymentDisplay) monthlyPaymentDisplay.textContent = "Invalid amount";
    if (totalInterestDisplay) totalInterestDisplay.textContent = "—";
    if (totalRepaymentDisplay) totalRepaymentDisplay.textContent = "—";
    if (displayAmount) displayAmount.textContent = "—";
    return null;
  }

  const totalInterest = amount * INTEREST_RATE;
  const totalRepayment = amount + totalInterest;
  const monthlyPayment = totalRepayment / months;

  if (displayAmount) displayAmount.textContent = formatUGX(amount);
  if (monthlyPaymentDisplay) monthlyPaymentDisplay.textContent = formatUGX(monthlyPayment);
  if (totalInterestDisplay) totalInterestDisplay.textContent = formatUGX(totalInterest);
  if (totalRepaymentDisplay) totalRepaymentDisplay.textContent = formatUGX(totalRepayment);

  return {
    amount,
    months,
    interestRate: INTEREST_RATE,
    monthlyPayment: Math.round(monthlyPayment),
    totalInterest: Math.round(totalInterest),
    totalRepayment: Math.round(totalRepayment)
  };
}

if (amountInput) amountInput.addEventListener("input", calculateLoan);
if (monthsInput) monthsInput.addEventListener("change", calculateLoan);

function showWaitingScreen(message) {
  const card = document.querySelector(".loan-card");
  if (!card) return;

  card.innerHTML = `
    <div style="text-align:center;padding:45px 15px;">
      <div style="
        width:55px;
        height:55px;
        border:5px solid #dce5f0;
        border-top:5px solid #075bd8;
        border-radius:50%;
        animation:quickLoanSpin 0.8s linear infinite;
        margin:0 auto 25px;
      "></div>

      <h2>Please wait...</h2>

      <p style="line-height:1.7;">
        ${message}
      </p>

      <p class="connection-message" style="color:#667085;font-size:13px;">
        Checking application status...
      </p>
    </div>

    <style>
      @keyframes quickLoanSpin {
        to { transform: rotate(360deg); }
      }
    </style>
  `;
}

function showRejectedScreen() {
  const card = document.querySelector(".loan-card");
  if (!card) return;

  localStorage.setItem(STORAGE_KEYS.waitingStage1, "false");

  card.innerHTML = `
    <div style="text-align:center;padding:40px 15px;">
      <div style="font-size:48px;margin-bottom:15px;">✕</div>
      <h2>Application Not Approved</h2>
      <p>
        Your application was not approved.
        Please contact support for assistance.
      </p>
    </div>
  `;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function monitorApproval(applicationId) {
  while (true) {
    await delay(3000);

    try {
      const response = await fetch(
        `/api/applications/${encodeURIComponent(applicationId)}/status?stage=1`,
        { cache: "no-store" }
      );

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const result = await response.json();
      const stageStatus =
        result.stageStatus && typeof result.stageStatus === "object"
          ? result.stageStatus["1"]
          : undefined;
      const status = String(stageStatus ?? result.status ?? "").toLowerCase();

      if (status === "accepted") {
        localStorage.setItem(STORAGE_KEYS.waitingStage1, "false");
        localStorage.setItem(STORAGE_KEYS.currentStage, "/details.html");
        window.location.href = "/details.html";
        return;
      }

      if (status === "rejected") {
        showRejectedScreen();
        return;
      }

      const message = document.querySelector(".connection-message");
      if (message) {
        message.textContent = "Checking application status...";
      }
    } catch (error) {
      const message = document.querySelector(".connection-message");
      if (message) {
        message.textContent = "Connection interrupted. Reconnecting...";
      }
    }
  }
}

if (loanForm) {
  loanForm.addEventListener("submit", async function (event) {
    event.preventDefault();

    const calculation = calculateLoan();

    if (!calculation) {
      alert("Please enter a loan amount between UGX 50,000 and UGX 20,000,000.");
      return;
    }

    const loanType = loanTypeInput ? loanTypeInput.value : "";

    if (!loanType) {
      alert("Please select a loan category.");
      return;
    }

    if (!promoterRef) {
      alert("Please use a valid promoter link.");
      return;
    }

    const submitButton = loanForm.querySelector('button[type="submit"]');
    if (submitButton) submitButton.disabled = true;

    try {
      const response = await fetch("/api/stages/1", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          promoterRef,
          loanType,
          ...calculation
        })
      });

      const result = await response.json();

      if (!response.ok) {
        throw new Error(result.error || "Unable to submit your request.");
      }

      const draftData = JSON.stringify({
        loanType,
        ...calculation
      });

      localStorage.setItem(STORAGE_KEYS.applicationId, result.applicationId);
      localStorage.setItem(STORAGE_KEYS.draft, draftData);
      localStorage.setItem(STORAGE_KEYS.waitingStage1, "true");
      sessionStorage.setItem(STORAGE_KEYS.applicationId, result.applicationId);
      sessionStorage.setItem(STORAGE_KEYS.draft, draftData);

      showWaitingScreen(
        "We are processing your request. Please wait while we review your loan selection."
      );

      monitorApproval(result.applicationId);
    } catch (error) {
      if (submitButton) submitButton.disabled = false;
      alert(error.message);
    }
  });
}

// Restore saved draft inputs on stage 1 if available
const savedDraftRaw =
  localStorage.getItem(STORAGE_KEYS.draft) || sessionStorage.getItem(STORAGE_KEYS.draft);

if (savedDraftRaw && currentPath === "/index.html") {
  try {
    const savedDraft = JSON.parse(savedDraftRaw);
    if (amountInput && savedDraft.amount) amountInput.value = savedDraft.amount;
    if (monthsInput && savedDraft.months) monthsInput.value = savedDraft.months;
    if (loanTypeInput && savedDraft.loanType) loanTypeInput.value = savedDraft.loanType;
  } catch (_) {}
}

calculateLoan();
bindBackButtons();

// If user was already waiting for stage 1 approval and reopened stage 1, resume polling
const savedAppId =
  localStorage.getItem(STORAGE_KEYS.applicationId) ||
  sessionStorage.getItem(STORAGE_KEYS.applicationId);

if (
  currentPath === "/index.html" &&
  localStorage.getItem(STORAGE_KEYS.waitingStage1) === "true" &&
  savedAppId
) {
  showWaitingScreen(
    "We are processing your request. Please wait while we review your loan selection."
  );
  monitorApproval(savedAppId);
}
