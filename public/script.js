const urlParams = new URLSearchParams(window.location.search);

const promoterRef =
  urlParams.get("ref") ||
  sessionStorage.getItem("quickLoansPromoterRef");

if (promoterRef) {
  sessionStorage.setItem("quickLoansPromoterRef", promoterRef);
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
    monthlyPaymentDisplay.textContent = "Invalid amount";
    totalInterestDisplay.textContent = "—";
    totalRepaymentDisplay.textContent = "—";
    displayAmount.textContent = "—";
    return null;
  }

  const totalInterest = amount * INTEREST_RATE;
  const totalRepayment = amount + totalInterest;
  const monthlyPayment = totalRepayment / months;

  displayAmount.textContent = formatUGX(amount);
  monthlyPaymentDisplay.textContent = formatUGX(monthlyPayment);
  totalInterestDisplay.textContent = formatUGX(totalInterest);
  totalRepaymentDisplay.textContent = formatUGX(totalRepayment);

  return {
    amount,
    months,
    interestRate: INTEREST_RATE,
    monthlyPayment: Math.round(monthlyPayment),
    totalInterest: Math.round(totalInterest),
    totalRepayment: Math.round(totalRepayment)
  };
}

amountInput.addEventListener("input", calculateLoan);
monthsInput.addEventListener("change", calculateLoan);

function showWaitingScreen(message) {
  const card = document.querySelector(".loan-card");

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
  return new Promise(resolve => setTimeout(resolve, ms));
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

loanForm.addEventListener("submit", async function(event) {
  event.preventDefault();

  const calculation = calculateLoan();

  if (!calculation) {
    alert("Please enter a loan amount between UGX 50,000 and UGX 20,000,000.");
    return;
  }

  const loanType = loanTypeInput.value;

  if (!loanType) {
    alert("Please select a loan category.");
    return;
  }

  if (!promoterRef) {
    alert("Please use a valid promoter link.");
    return;
  }

  const submitButton = loanForm.querySelector(
    'button[type="submit"]'
  );

  submitButton.disabled = true;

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

    sessionStorage.setItem(
      "quickLoansApplicationId",
      result.applicationId
    );

    sessionStorage.setItem(
      "quickLoansDraft",
      JSON.stringify({
        loanType,
        ...calculation
      })
    );

    showWaitingScreen(
      "We are processing your request. Please wait while we review your loan selection."
    );

    monitorApproval(result.applicationId);

  } catch (error) {
    submitButton.disabled = false;
    alert(error.message);
  }
});

calculateLoan();
