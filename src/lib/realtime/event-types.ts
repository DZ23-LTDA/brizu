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

export type DomainEventType = (typeof EVENT_TYPES)[number];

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
] as const;

export type OutboxChannel = (typeof OUTBOX_CHANNELS)[number];

export const OUTBOX_STATUSES = [
  "PENDING",
  "PROCESSING",
  "DELIVERED",
  "FAILED",
  "DEAD_LETTER",
] as const;

export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export interface DomainEventPayload {
  appointment_id?: string;
  shop_id?: string;
  professional_id?: string;
  service_id?: string;
  client_id?: string | null;
  starts_at?: string;
  ends_at?: string;
  status?: string;
  google_event_id?: string | null;
  version?: number;
  [key: string]: unknown;
}

export interface DomainEvent {
  id: string;
  tenant_id: string;
  aggregate_type: string;
  aggregate_id: string;
  event_type: DomainEventType;
  version: number;
  source: string;
  correlation_id: string;
  request_id: string | null;
  idempotency_key: string | null;
  payload: DomainEventPayload;
  created_at: string;
  published_at: string | null;
  attempt_count: number;
  last_error: string | null;
}

export interface OutboxEvent {
  id: string;
  tenant_id: string;
  event_id: string;
  event_type: DomainEventType;
  aggregate_id: string;
  channel: OutboxChannel;
  status: OutboxStatus;
  payload: DomainEventPayload;
  attempt_count: number;
  max_attempts: number;
  next_attempt_at: string | null;
  last_error: string | null;
  created_at: string;
  processed_at: string | null;
}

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

export type EventSource = (typeof EVENT_SOURCE)[keyof typeof EVENT_SOURCE];
