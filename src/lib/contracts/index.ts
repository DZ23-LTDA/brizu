export * from "./backend-contract";
export * from "./google-calendar.contract";
export * from "./whatsapp.contract";
export * from "./billing.contract";
export * from "./blog.contract";
export * from "./payments-core.contract";

import type { BackendEndpointSpec } from "./backend-contract";
import { GOOGLE_CALENDAR_ENDPOINTS } from "./google-calendar.contract";
import { META_ENDPOINTS, EVOLUTION_ENDPOINTS } from "./whatsapp.contract";
import { STRIPE_ENDPOINTS, WOOVI_ENDPOINTS } from "./billing.contract";
import { BLOG_ENDPOINTS } from "./blog.contract";

/** Lista completa entregue ao time de backend (Quest). */
export const BACKEND_ENDPOINTS_REQUIRED: BackendEndpointSpec[] = [
  ...GOOGLE_CALENDAR_ENDPOINTS,
  ...META_ENDPOINTS,
  ...EVOLUTION_ENDPOINTS,
  ...STRIPE_ENDPOINTS,
  ...WOOVI_ENDPOINTS,
  ...BLOG_ENDPOINTS,
];
