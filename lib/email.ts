import { randomInt } from "node:crypto";

export function generateVerificationCode() {
  return {
    code: randomInt(100_000, 1_000_000).toString(),
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
  };
}

export async function sendVerificationEmail({
  to,
  code,
  origin,
}: {
  to: string;
  code: string;
  origin: string;
}): Promise<{ delivered: boolean }> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) return { delivered: false };

  const from = process.env.EMAIL_FROM?.trim() || "Growmusicians Studio <noreply@grooveentertainments.com>";
  const verifyUrl = `${origin}/api/auth/verify-email?email=${encodeURIComponent(to)}&code=${encodeURIComponent(code)}`;

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [to],
        subject: "Verify your email for Growmusicians Studio",
        text: [
          "Welcome to Growmusicians Studio.",
          "",
          `Your 6-digit verification code is: ${code}`,
          "",
          `Or verify immediately by opening this link: ${verifyUrl}`,
          "",
          "This code expires in 24 hours.",
        ].join("\n"),
        html: `
          <div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px;background:#14141b;color:#f4f4f7;border-radius:12px;">
            <h2 style="margin:0 0 12px;">Verify your email address</h2>
            <p style="margin:0 0 16px;color:#b8b6c7;">Enter this 6-digit verification code in Growmusicians Studio to unlock your account:</p>
            <div style="font-size:28px;font-weight:700;letter-spacing:6px;padding:14px 18px;background:#1f1f29;border-radius:8px;text-align:center;margin-bottom:20px;">${code}</div>
            <p style="margin:0 0 18px;"><a href="${verifyUrl}" style="display:inline-block;padding:10px 18px;background:#a3e635;color:#111116;font-weight:700;text-decoration:none;border-radius:8px;">Verify Email Address</a></p>
            <p style="margin:0;font-size:12px;color:#8e8ca0;">This code expires in 24 hours. If you did not request this, you can safely ignore this email.</p>
          </div>
        `,
      }),
    });
    if (!response.ok) {
      console.error("Verification email delivery failed", response.status);
      return { delivered: false };
    }
    return { delivered: true };
  } catch (error) {
    console.error("Verification email error", error instanceof Error ? error.name : "Unknown");
    return { delivered: false };
  }
}
