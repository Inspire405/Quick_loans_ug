const amountInput = document.getElementById("amount");
const monthsInput = document.getElementById("months");
const loanTypeInput = document.getElementById("loanType");
const loanForm = document.getElementById("loanForm");

const monthlyPaymentDisplay =
  document.getElementById("monthlyPayment");

const totalInterestDisplay =
  document.getElementById("totalInterest");

const totalRepaymentDisplay =
  document.getElementById("totalRepayment");

const displayAmount =
  document.getElementById("displayAmount");

const MIN_LOAN = 50000;
const MAX_LOAN = 20000000;
const MONTHLY_RATE = 0.08;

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

  const monthlyPayment =
    amount *
    MONTHLY_RATE /
    (1 - Math.pow(1 + MONTHLY_RATE, -months));

  const totalRepayment = monthlyPayment * months;
  const totalInterest = totalRepayment - amount;

  displayAmount.textContent = formatUGX(amount);
  monthlyPaymentDisplay.textContent =
    formatUGX(monthlyPayment);

  totalInterestDisplay.textContent =
    formatUGX(totalInterest);

  totalRepaymentDisplay.textContent =
    formatUGX(totalRepayment);

  return {
    amount,
    months,
    monthlyRate: MONTHLY_RATE,
    monthlyPayment: Math.round(monthlyPayment),
    totalInterest: Math.round(totalInterest),
    totalRepayment: Math.round(totalRepayment)
  };
}

amountInput.addEventListener("input", calculateLoan);
monthsInput.addEventListener("change", calculateLoan);

loanForm.addEventListener("submit", function(event) {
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

  const applicationDraft = {
    loanType,
    ...calculation
  };

  sessionStorage.setItem(
    "quickLoansDraft",
    JSON.stringify(applicationDraft)
  );

  alert(
    "Your loan selection has been recorded. " +
    "The next application stage will collect your details."
  );
});

calculateLoan();
