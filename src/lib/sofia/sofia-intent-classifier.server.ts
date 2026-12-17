// Sofia Concierge v1 — Intent & Journey Classifier (PR-011).
//
// Server-side, deterministic, lexicon-based classifier. Zero behavior impact:
// classification is observational only. Never executes tools, never authorizes
// actions, never logs PII or the full user text.
//
// Design notes
// - Pure function over the latest user message + light context flags.
// - No LLM call (cost-controlled, sub-millisecond, no extra latency).
// - Signals are normalized keyword/pattern hits, NOT raw text.
// - Returned `recommended_next_tools` is advisory metadata only — the chat
//   route does NOT auto-invoke them. The LLM remains the decision-maker.

import type { UIMessage } from "ai";

export type SofiaIntent =
  | "book_appointment"
  | "reschedule_appointment"
  | "cancel_appointment"
  | "check_availability"
  | "ask_price"
  | "ask_services"
  | "ask_professional"
  | "ask_location"
  | "ask_hours"
  | "ask_promotion"
  | "loyalty"
  | "payment"
  | "human_handoff"
  | "complaint"
  | "review"
  | "unknown";

export type SofiaJourneyStage =
  | "new_contact"
  | "identified_client"
  | "selecting_service"
  | "selecting_professional"
  | "selecting_time"
  | "confirming_booking"
  | "booking_created"
  | "post_booking"
  | "support"
  | "handoff";

export type SofiaClassification = {
  intent: SofiaIntent;
  journey_stage: SofiaJourneyStage;
  confidence: number; // 0..1
  signals: string[]; // normalized signal keys only — never raw text
  reason: string; // short non-PII reason code/phrase
  needs_tool: boolean;
  recommended_next_tools: string[];
};

export type ClassifierContext = {
  isFirstTurn: boolean;
  hasIdentifiedClient: boolean;
  hasRecentBooking: boolean;
};

// ---- Lexicons (PT-BR primary, light EN coverage) ---------------------------
// Keys are signal identifiers; values are matchers. Order does not matter —
// confidence is derived from hit count and intent specificity.

type Matcher = RegExp;

const LEX: Record<SofiaIntent, Matcher[]> = {
  book_appointment: [
    /\b(agendar|marcar|reservar|book|schedule)\b/i,
    /\b(quero|gostaria de|posso) (agendar|marcar)\b/i,
  ],
  reschedule_appointment: [
    /\b(remarcar|reagendar|mudar (o )?hor[áa]rio|trocar (o )?hor[áa]rio|reschedul)\b/i,
  ],
  cancel_appointment: [/\b(cancelar|desmarcar|cancel)\b/i],
  check_availability: [
    /\b(disponibilidade|tem (hor[áa]rio|vaga)|hor[áa]rios? (livres?|dispon[íi]veis?))\b/i,
    /\b(que dia|quando) (voc[êe]s? )?(tem|pode|atende)\b/i,
  ],
  ask_price: [/\b(pre[çc]o|valor|quanto custa|tabela|cobram?)\b/i, /\br\$\s?\d+/i],
  ask_services: [
    /\b(servi[çc]os?|que (cortes?|tipos?) (faz|fazem|t[eê]m))\b/i,
    /\b(barba|corte|combo|sobrancelha|platinado)\b/i,
  ],
  ask_professional: [/\b(barbeiro|profissional|com quem|atende(nte)?)\b/i],
  ask_location: [/\b(endere[çc]o|onde (fica|[ée])|localiza[çc][ãa]o|como chego|mapa)\b/i],
  ask_hours: [
    /\b(hor[áa]rio de (atendimento|funcionamento)|que horas? (abre|fecha|funciona))\b/i,
    /\b(domingo|s[áa]bado|feriado) (abre|funciona|atende)\b/i,
  ],
  ask_promotion: [/\b(promo[çc][ãa]o|desconto|cupom|oferta|combo promocional)\b/i],
  loyalty: [/\b(fidelidade|pontos?|loyalty|recompensa|cashback|cart[ãa]o fidelidade)\b/i],
  payment: [/\b(pagar|pagamento|pix|cart[ãa]o|d[ée]bito|cr[ée]dito|dinheiro|nota fiscal)\b/i],
  human_handoff: [
    /\b(falar com (um )?(humano|atendente|gerente|pessoa)|atendimento humano|n[ãa]o (sou|quero) (rob[ôo]|ia))\b/i,
  ],
  complaint: [
    /\b(reclama[çc][ãa]o|p[ée]ssimo|horr[íi]vel|insatisfeito|mal atendido|estou bravo|estou irritad[ao])\b/i,
  ],
  review: [/\b(avalia[çc][ãa]o|review|nota|estrelas?|feedback)\b/i],
  unknown: [],
};

// Intent → suggested tool names (advisory only; not auto-invoked).
const NEXT_TOOLS: Record<SofiaIntent, string[]> = {
  book_appointment: ["query_services", "query_professionals", "check_availability_for_service"],
  reschedule_appointment: ["list_my_appointments", "check_availability_for_service"],
  cancel_appointment: ["list_my_appointments"],
  check_availability: ["check_availability_for_service"],
  ask_price: ["query_services"],
  ask_services: ["query_services"],
  ask_professional: ["query_professionals"],
  ask_location: ["query_shop_basic"],
  ask_hours: ["query_shop_basic"],
  ask_promotion: ["query_services"],
  loyalty: ["query_loyalty_status"],
  payment: [],
  human_handoff: [],
  complaint: [],
  review: [],
  unknown: [],
};

const INTENTS_NEEDING_TOOL = new Set<SofiaIntent>([
  "book_appointment",
  "reschedule_appointment",
  "cancel_appointment",
  "check_availability",
  "ask_price",
  "ask_services",
  "ask_professional",
  "ask_location",
  "ask_hours",
  "loyalty",
]);

const MAX_TEXT_SCAN_CHARS = 1000;

/**
 * Extract the last user-authored text from a UIMessage list. Returns a
 * truncated, lowercased string used ONLY for in-memory pattern matching.
 * The original text never leaves this function.
 */
function extractLastUserText(messages: UIMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m?.role !== "user") continue;
    const parts = Array.isArray(m.parts) ? m.parts : [];
    const text = parts
      .map((p) =>
        p && typeof p === "object" && "type" in p && p.type === "text" && "text" in p
          ? String(p.text ?? "")
          : "",
      )
      .join(" ")
      .trim();
    if (text) return text.slice(0, MAX_TEXT_SCAN_CHARS).toLowerCase();
  }
  return "";
}

function detectIntent(text: string): { intent: SofiaIntent; signals: string[] } {
  if (!text) return { intent: "unknown", signals: [] };
  const hits: Array<{ intent: SofiaIntent; key: string }> = [];
  (Object.keys(LEX) as SofiaIntent[]).forEach((intent) => {
    LEX[intent].forEach((rx, idx) => {
      if (rx.test(text)) hits.push({ intent, key: `${intent}.${idx}` });
    });
  });
  if (hits.length === 0) return { intent: "unknown", signals: [] };

  // Score by hit count per intent; ties broken by priority order below.
  const priority: SofiaIntent[] = [
    "human_handoff",
    "cancel_appointment",
    "reschedule_appointment",
    "book_appointment",
    "check_availability",
    "complaint",
    "payment",
    "loyalty",
    "ask_price",
    "ask_promotion",
    "ask_hours",
    "ask_location",
    "ask_professional",
    "ask_services",
    "review",
    "unknown",
  ];
  const counts = new Map<SofiaIntent, number>();
  hits.forEach((h) => counts.set(h.intent, (counts.get(h.intent) ?? 0) + 1));
  let best: SofiaIntent = "unknown";
  let bestScore = -1;
  for (const intent of priority) {
    const c = counts.get(intent) ?? 0;
    if (c > bestScore) {
      best = intent;
      bestScore = c;
    }
  }
  return { intent: best, signals: hits.filter((h) => h.intent === best).map((h) => h.key) };
}

function deriveJourneyStage(intent: SofiaIntent, ctx: ClassifierContext): SofiaJourneyStage {
  if (intent === "human_handoff" || intent === "complaint") return "handoff";
  if (intent === "cancel_appointment" || intent === "reschedule_appointment") return "support";
  if (intent === "review" && ctx.hasRecentBooking) return "post_booking";
  if (intent === "book_appointment") {
    if (!ctx.hasIdentifiedClient) return "new_contact";
    return "selecting_service";
  }
  if (intent === "check_availability") return "selecting_time";
  if (intent === "ask_professional") return "selecting_professional";
  if (intent === "ask_services" || intent === "ask_price" || intent === "ask_promotion") {
    return ctx.hasIdentifiedClient ? "selecting_service" : "new_contact";
  }
  if (ctx.isFirstTurn) return "new_contact";
  if (ctx.hasIdentifiedClient) return "identified_client";
  return "new_contact";
}

function computeConfidence(intent: SofiaIntent, signalCount: number): number {
  if (intent === "unknown") return 0.2;
  // 1 hit ≈ 0.55, 2 hits ≈ 0.75, 3+ hits ≈ 0.9
  const base = Math.min(0.55 + (signalCount - 1) * 0.2, 0.9);
  return Number(base.toFixed(2));
}

export function classifySofiaTurn(
  messages: UIMessage[],
  ctx: ClassifierContext,
): SofiaClassification {
  const text = extractLastUserText(messages);
  const { intent, signals } = detectIntent(text);
  const journey_stage = deriveJourneyStage(intent, ctx);
  const confidence = computeConfidence(intent, signals.length);
  const recommended_next_tools = NEXT_TOOLS[intent] ?? [];
  return {
    intent,
    journey_stage,
    confidence,
    signals,
    reason: intent === "unknown" ? "no_lexicon_match" : `lexicon_hits:${signals.length}`,
    needs_tool: INTENTS_NEEDING_TOOL.has(intent),
    recommended_next_tools,
  };
}
