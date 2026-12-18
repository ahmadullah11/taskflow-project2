import nodemailer, { Transporter } from "nodemailer";

interface TaskAssignmentEmailInput {
  to: string;
  toName?: string;
  actorName: string;
  actorEmail?: string;
  taskId: string;
  taskCode: string;
  taskTitle: string;
  taskDescription?: string;
  taskCategory?: string;
  taskPriority?: string;
}

const globalForMailer = globalThis as unknown as {
  _taskTrackerMailTransporter?: Transporter;
};

function getTransporter(): { transporter: Transporter; fromEmail: string } | null {
  const email = process.env.SMTP_EMAIL?.trim();
  const password = process.env.SMTP_PASSWORD?.trim();

  if (!email || !password) {
    return null;
  }

  if (!globalForMailer._taskTrackerMailTransporter) {
    const port = Number(process.env.SMTP_PORT || 465);
    const secure =
      process.env.SMTP_SECURE !== undefined
        ? process.env.SMTP_SECURE === "true"
        : port === 465;

    globalForMailer._taskTrackerMailTransporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST || "smtp.gmail.com",
      port,
      secure,
      auth: {
        user: email,
        pass: password,
      },
    });
  }

  return { transporter: globalForMailer._taskTrackerMailTransporter, fromEmail: email };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getAppUrl(): string {
  const raw =
    process.env.NEXT_PUBLIC_APP_URL ||
    process.env.APP_URL ||
    "http://localhost:3001";
  return raw.replace(/\/+$/, "");
}

/**
 * Sends an email telling a team member they were assigned a task.
 *
 * Email delivery is best-effort: failures are logged and never block the
 * task create/update request that triggered it.
 */
export async function sendTaskAssignmentEmail({
  to,
  toName,
  actorName,
  actorEmail,
  taskId,
  taskCode,
  taskTitle,
  taskDescription,
  taskCategory,
  taskPriority,
}: TaskAssignmentEmailInput): Promise<void> {
  if (!to) return;

  const mailer = getTransporter();
  if (!mailer) {
    console.warn(
      "Skipping task assignment email: SMTP_EMAIL / SMTP_PASSWORD are not configured."
    );
    return;
  }

  const appName = process.env.NEXT_PUBLIC_APP_NAME || "TaskTrack";
  const taskUrl = `${getAppUrl()}/tasks/${encodeURIComponent(taskId)}`;
  const safeRecipient = escapeHtml(toName || "there");
  const safeActor = escapeHtml(actorName);
  const safeCode = escapeHtml(taskCode);
  const safeTitle = escapeHtml(taskTitle);
  const safeCategory = escapeHtml(taskCategory || "General");
  const safePriority = escapeHtml((taskPriority || "medium").toUpperCase());
  const safeDescription = escapeHtml(taskDescription?.trim() || "");
  const safeAppName = escapeHtml(appName);

  const detailRows = [
    ["Task", `${safeCode} - ${safeTitle}`],
    ["Category", safeCategory],
    ["Priority", safePriority],
  ]
    .map(
      ([label, value]) => `
        <tr>
          <td style="padding: 8px 0; color: #64748b; font-size: 13px; width: 110px; vertical-align: top;">${label}</td>
          <td style="padding: 8px 0; color: #0f172a; font-size: 14px; font-weight: 600;">${value}</td>
        </tr>`
    )
    .join("");

  const html = `
    <div style="font-family: Arial, Helvetica, sans-serif; background-color: #f1f5f9; padding: 24px;">
      <div style="max-width: 560px; margin: 0 auto; background-color: #ffffff; border-radius: 12px; overflow: hidden; border: 1px solid #e2e8f0;">
        <div style="background-color: #0f172a; padding: 20px 24px; color: #ffffff;">
          <div style="font-size: 16px; font-weight: 700;">${safeAppName}</div>
          <div style="font-size: 13px; color: #cbd5e1; margin-top: 4px;">New task assignment</div>
        </div>
        <div style="padding: 24px;">
          <p style="margin: 0 0 16px; color: #0f172a; font-size: 15px;">Hi ${safeRecipient},</p>
          <p style="margin: 0 0 20px; color: #334155; font-size: 14px; line-height: 1.6;">
            <strong>${safeActor}</strong> assigned you a new task. Here are the details:
          </p>
          <table style="width: 100%; border-collapse: collapse; border-top: 1px solid #e2e8f0; border-bottom: 1px solid #e2e8f0;">
            ${detailRows}
          </table>
          ${
            safeDescription
              ? `<div style="margin-top: 20px;">
                  <div style="color: #64748b; font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; margin-bottom: 6px;">Description</div>
                  <div style="color: #334155; font-size: 14px; line-height: 1.6; white-space: pre-wrap;">${safeDescription}</div>
                </div>`
              : ""
          }
          <div style="margin-top: 24px;">
            <a href="${escapeHtml(taskUrl)}" style="display: inline-block; background-color: #2563eb; color: #ffffff; text-decoration: none; font-size: 14px; font-weight: 600; padding: 11px 20px; border-radius: 8px;">
              View Task
            </a>
          </div>
          <p style="margin: 20px 0 0; color: #94a3b8; font-size: 12px; line-height: 1.5;">
            You are receiving this email because a task was assigned to your account on ${safeAppName}.
          </p>
        </div>
      </div>
    </div>
  `;

  const text = [
    `Hi ${toName || "there"},`,
    "",
    `${actorName} assigned you a new task: ${taskCode} - ${taskTitle}`,
    `Category: ${taskCategory || "General"}`,
    `Priority: ${(taskPriority || "medium").toUpperCase()}`,
    taskDescription?.trim() ? `Description: ${taskDescription.trim()}` : "",
    "",
    `View task: ${taskUrl}`,
  ]
    .filter(Boolean)
    .join("\n");

  try {
    const info = await mailer.transporter.sendMail({
      from: process.env.SMTP_FROM?.trim() || `"${appName}" <${mailer.fromEmail}>`,
      to: toName ? { name: toName, address: to } : to,
      replyTo: actorEmail || undefined,
      subject: `New task assigned: ${taskCode} - ${taskTitle}`,
      text,
      html,
    });

    if (info.rejected?.length) {
      console.error(`Task assignment email rejected for ${to}:`, info.rejected);
    } else {
      console.log(`Task assignment email sent to ${to} (${taskCode})`);
    }
  } catch (err) {
    console.error("Send task assignment email error:", err);
  }
}
