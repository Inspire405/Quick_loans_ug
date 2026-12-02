// STAGE 3: PHONE NUMBER AND QUICK LOANS REFERENCE
app.post("/api/stages/3", async (req, res) => {
  try {
    const { applicationId, phone, fileReference } = req.body;
    const application = applications.get(String(applicationId || ""));

    if (!application) {
      return res.status(404).json({
        error: "Application not found."
      });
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
        error: "Enter a valid phone number and Quick Loans reference."
      });
    }

    application.references = {
      phone: String(phone).trim(),
      fileReference: reference
    };

    application.stages[3] = "Pending";

    await sendStageMessage(application, 3, [
      `👤 Customer: ${application.details.name}`,
      `📱 Phone number: ${application.references.phone}`,
      `🔐 Reference Number: ${application.references.fileReference}`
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
