/**
 * Email Service Central — ponto único de envio.
 * Todo envio de email no sistema DEVE passar por aqui.
 *
 * Server-only core: sendEmail, renderTemplate
 * Client-callable: sendEmailFn, sendTemplateFn, sendNotificationFn
 */
export { sendEmailFn, sendTemplateFn, sendNotificationFn } from "./email.functions";
export type { TemplateName, TemplateData } from "./templates";
export type { SendEmailInput, SendEmailResult } from "./send.server";
