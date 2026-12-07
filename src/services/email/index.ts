import type { Core } from "@strapi/strapi";
import { allCredentialStatuses, credentialStatus } from "./credentials";
import { safeUserMessage } from "./errors";
import { sendViaMailgun } from "./providers/mailgun";
import { sendViaPostmark } from "./providers/postmark";
import { sendViaResend } from "./providers/resend";
import { sendViaSendgrid } from "./providers/sendgrid";
import { sendViaSes } from "./providers/ses";
import { sendViaSmtp } from "./providers/smtp";
import { loadEmailSettings, saveEmailSettings } from "./settings";
import { emailHtml, renderTeamMail, renderVisitorMail, type TemplateContext } from "./templates";
import type { EmailProvider, MailPayload, SendResult } from "./types";

async function dispatch(provider: EmailProvider, payload: MailPayload): Promise<SendResult> {
  switch (provider) {
    case "smtp":
      return sendViaSmtp(payload);
    case "resend":
      return sendViaResend(payload);
    case "sendgrid":
      return sendViaSendgrid(payload);
    case "mailgun":
      return sendViaMailgun(payload);
    case "postmark":
      return sendViaPostmark(payload);
    case "ses":
      return sendViaSes(payload);
    default:
      return {
        ok: false,
        provider: "smtp",
        code: "invalid_config",
        message: "Onbekende mailprovider.",
      };
  }
}

export async function emailServiceSend(strapi: Core.Strapi, payload: Omit<MailPayload, "from" | "fromName" | "replyTo"> & {
  from?: string;
  fromName?: string;
  replyTo?: string;
  provider?: EmailProvider;
}): Promise<SendResult> {
  const settings = await loadEmailSettings(strapi);
  const provider = payload.provider ?? settings.provider;
  const status = credentialStatus(provider);
  if (!status.configured) {
    return {
      ok: false,
      provider,
      code: "missing_credentials",
      message: status.missing.join(", "),
    };
  }
  if (!payload.to) {
    return {
      ok: false,
      provider,
      code: "invalid_config",
      message: "Ontvanger ontbreekt.",
    };
  }
  return dispatch(provider, {
    to: payload.to,
    subject: payload.subject,
    text: payload.text,
    html: payload.html,
    from: payload.from ?? settings.fromEmail,
    fromName: payload.fromName ?? settings.fromName,
    replyTo: payload.replyTo ?? settings.replyTo,
  });
}

/** Every form submission notifies this inbox with the filled-in data. */
export const FORM_TEAM_INBOX = "info@merkdraak.nl";

function validStaffEmail(value: unknown) {
  const email = String(value ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "";
  return email;
}

function teamRecipients(extra?: string) {
  const list = [FORM_TEAM_INBOX];
  const extraEmail = validStaffEmail(extra);
  if (extraEmail && !list.includes(extraEmail)) list.push(extraEmail);
  return list;
}

export async function sendFormEmails(
  strapi: Core.Strapi,
  input: {
    staffTo?: string;
    visitorTo: string;
    visitorReplyTo?: string;
    ctx: TemplateContext;
  },
) {
  const settings = await loadEmailSettings(strapi);
  // Always notify info@; also notify the silent editor recipient (recipientEmail) when set.
  const recipients = teamRecipients(input.staffTo);
  const teamMail = renderTeamMail(settings, input.ctx);
  const teamResults = await Promise.all(
    recipients.map((to) =>
      emailServiceSend(strapi, {
        to,
        subject: teamMail.subject,
        text: teamMail.text,
        html: teamMail.html,
        replyTo: input.visitorReplyTo || input.visitorTo,
      }),
    ),
  );
  const teamOk = teamResults.every((result) => result.ok);
  const teamFailed = teamResults.find((result) => !result.ok);

  // Always: thank-you / confirmation to the visitor when we have their e-mail.
  const visitor = input.visitorTo
    ? await (async () => {
        const mail = renderVisitorMail(settings, input.ctx);
        const result = await emailServiceSend(strapi, {
          to: input.visitorTo,
          subject: mail.subject,
          text: mail.text,
          html: mail.html,
          replyTo: settings.replyTo || settings.fromEmail,
        });
        return { ok: result.ok, skipped: false as const, result };
      })()
    : { ok: true as const, skipped: true as const, result: null };

  const errors: string[] = [];
  if (teamFailed) {
    errors.push(`Team: ${safeUserMessage(teamFailed)}`);
    strapi.log.warn(`form team email failed: ${teamFailed.message}`);
  }
  if (!visitor.skipped && visitor.result && !visitor.result.ok) {
    errors.push(`Bevestiging: ${safeUserMessage(visitor.result)}`);
    strapi.log.warn(`form visitor email failed: ${visitor.result.message}`);
  }

  return {
    teamMailStatus: teamOk ? ("sent" as const) : ("failed" as const),
    visitorMailStatus: visitor.skipped ? ("skipped" as const) : visitor.ok ? ("sent" as const) : ("failed" as const),
    mailError: errors.join(" | ").slice(0, 1000),
    provider: settings.provider,
  };
}

export async function sendTestMail(strapi: Core.Strapi, to: string) {
  const settings = await loadEmailSettings(strapi);
  const result = await emailServiceSend(strapi, {
    to,
    subject: `Testmail via ${settings.provider}`,
    text: `Dit is een testmail van Merkdraak Strapi, verstuurd via ${settings.provider}.`,
    html: emailHtml(`Dit is een testmail van Merkdraak Strapi, verstuurd via ${settings.provider}.`, "Merkdraak"),
  });
  if (result.ok) {
    return {
      ok: true as const,
      message: `Testmail succesvol verstuurd via ${credentialStatus(result.provider).label}.`,
      provider: result.provider,
    };
  }
  return {
    ok: false as const,
    message: "Mail kon niet worden verstuurd.",
    detail: safeUserMessage(result),
    provider: result.provider,
    code: result.code,
  };
}

export {
  allCredentialStatuses,
  credentialStatus,
  loadEmailSettings,
  saveEmailSettings,
  safeUserMessage,
};
