/**
 * DZ23 Realtime Orchestration — Domain Event Types
 *
 * Type-safe definitions for all domain events in the system.
 * No secrets in payloads.
 */

export const EVENT_TYPES = [
  "APPOINTMENT_CREATED",
  "APPOINTMENT_UPDATED",
  "APPOINTMENT_CANCELLED",
  "APPOINTMENT_RESCHEDULED",
  "APPOINTMENT_STATUS_CHANGED",
  "APPOINTMENT_SERIES_CREATED",
  "PROFESSIONAL_BLOCK_CREATED",
  "PROFESSIONAL_BLOCK_REMOVED",
  "GOOGLE_BUSY_IMPORTED",
  "GOOGLE_SYNC_REQUESTED",
  "GOOGLE_SYNC_COMPLETED",
  "WHATSAPP_BOOKING_REQUESTED",
  "WHATSAPP_BOOKING_CREATED",
  "WHATSAPP_REPLY_REQUESTED",
  "CLIENT_UPSERTED",
  "PAYMENT_CONFIRMED",
  "PAYMENT_FAILED",
] as const;

type DomainEventType = (typeof EVENT_TYPES)[number];

/** Runtime guard: values come from Postgres enum domain_event_type. */
export function isDomainEventType(value: string): value is DomainEventType {
  return (EVENT_TYPES as readonly string[]).includes(value);
}

export const OUTBOX_CHANNELS = [
  "realtime",
  "google_sync",
  "push",
  "whatsapp",
  "payment",
  "google_contacts",
  "lista_espera",
  "atraso",
  "hora_nova",
  "ausencia",
] as const;

export type OutboxChannel = (typeof OUTBOX_CHANNELS)[number];

export const OUTBOX_STATUSES = [
  "PENDING",
  "PROCESSING",
  "DELIVERED",
  "FAILED",
  "DEAD_LETTER",
] as const;

export const EVENT_SOURCE = {
  WEB: "web",
  PWA: "pwa",
  ANDROID: "android",
  IOS: "ios",
  WHATSAPP: "whatsapp",
  ADMIN: "admin",
  GOOGLE_SYNC: "google_sync",
  SYSTEM: "system",
} as const;
