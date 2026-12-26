/**
 * R50, lote 2: a janela em que a reserva de outra tentativa conta como envio no
 * ar ("em_andamento") precisa ser maior que o pior caso de uma resposta inteira
 * da Sofia. Senão, um envio ainda no ar iria para revisão, ou, pior, uma janela
 * curta faria a próxima tentativa achar que o envio parou. Este teste falha se
 * um prazo de envio (texto, voz ou áudio) crescer além da janela.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  ENVIO_AUDIO_NOVAS_TENTATIVAS,
  ENVIO_AUDIO_TIMEOUT_MS,
  ENVIO_TEXTO_NOVAS_TENTATIVAS,
  ENVIO_TEXTO_TIMEOUT_MS,
  piorCasoDoPedidoMs,
} from "@/lib/atendimento/evolution.server";
import { TTS_LOCAL_TIMEOUT_MS, TTS_PROVEDOR_TIMEOUT_MS } from "@/lib/atendimento/tts.server";
import { JANELA_DO_ENVIO_EM_ANDAMENTO_S, VEZ_DA_FILA_S } from "@/lib/sofia/sofia-prazo";

/** Folga para as conferências no banco entre os envios e a gravação. */
const FOLGA_MS = 60_000;

const piorCasoDaResposta = () =>
  piorCasoDoPedidoMs(ENVIO_TEXTO_TIMEOUT_MS, ENVIO_TEXTO_NOVAS_TENTATIVAS) +
  TTS_LOCAL_TIMEOUT_MS +
  TTS_PROVEDOR_TIMEOUT_MS +
  piorCasoDoPedidoMs(ENVIO_AUDIO_TIMEOUT_MS, ENVIO_AUDIO_NOVAS_TENTATIVAS);

describe("janela do envio em andamento (R50)", () => {
  it("é maior que o pior caso de uma resposta inteira (texto, voz e áudio) mais a folga", () => {
    expect(piorCasoDaResposta() + FOLGA_MS).toBeLessThanOrEqual(
      JANELA_DO_ENVIO_EM_ANDAMENTO_S * 1000,
    );
  });

  it("é maior que a vez mais o pior POST isolado (o último POST pode começar no fim da vez)", () => {
    // teste de quebra do achado do Codex: com 360 s, um áudio que começa aos
    // 300 s da reserva ainda estaria no ar quando outra tentativa o mandasse para revisão
    const piorPost = Math.max(
      piorCasoDoPedidoMs(ENVIO_TEXTO_TIMEOUT_MS, ENVIO_TEXTO_NOVAS_TENTATIVAS),
      piorCasoDoPedidoMs(ENVIO_AUDIO_TIMEOUT_MS, ENVIO_AUDIO_NOVAS_TENTATIVAS),
    );
    expect(VEZ_DA_FILA_S * 1000 + piorPost + FOLGA_MS).toBeLessThanOrEqual(
      JANELA_DO_ENVIO_EM_ANDAMENTO_S * 1000,
    );
  });

  it("a vez do servidor é a mesma do claim e da reserva no banco", () => {
    expect(VEZ_DA_FILA_S).toBe(300);
    const claim = readFileSync(
      "supabase/migrations/20261124002960_brizu_idade_e_limpeza_da_sofia.sql",
      "utf8",
    );
    expect(claim).toContain(
      "o.status = 'processing' AND o.locked_at < now() - interval '5 minutes'",
    );
    const reserva = readFileSync(
      "supabase/migrations/20261124002970_brizu_reserva_do_envio_da_sofia.sql",
      "utf8",
    );
    expect(reserva).toContain("AND o.locked_at >= now() - interval '5 minutes'");
  });

  it("o pior caso de um pedido soma todas as tentativas e as esperas máximas", () => {
    // 3 tentativas de 20 s e as esperas de 400 e 800 ms, cada uma com 199 ms de folga
    expect(piorCasoDoPedidoMs(20_000, 2)).toBe(60_000 + 599 + 999);
    expect(piorCasoDoPedidoMs(30_000, 0)).toBe(30_000);
  });

  it("fica dentro dos limites que a função do banco aceita (60 a 3600 s)", () => {
    expect(JANELA_DO_ENVIO_EM_ANDAMENTO_S).toBeGreaterThanOrEqual(60);
    expect(JANELA_DO_ENVIO_EM_ANDAMENTO_S).toBeLessThanOrEqual(3600);
    const migracao = readFileSync(
      "supabase/migrations/20261124002970_brizu_reserva_do_envio_da_sofia.sql",
      "utf8",
    );
    expect(migracao).toContain("p_em_andamento_s NOT BETWEEN 60 AND 3600");
    expect(migracao).toContain("make_interval(secs => p_em_andamento_s)");
  });

  it("o servidor passa a janela à função do banco, e os envios usam os prazos medidos aqui", () => {
    const fila = readFileSync("src/lib/sofia/sofia-dispatch-outbox.server.ts", "utf8");
    expect(fila).toContain("p_em_andamento_s: JANELA_DO_ENVIO_EM_ANDAMENTO_S");
    // um prazo escrito à mão no envio, fora das constantes, escaparia da conta acima
    const evolution = readFileSync("src/lib/atendimento/evolution.server.ts", "utf8");
    const corpo = (nome: string) => {
      const inicio = evolution.indexOf(`function ${nome}(`);
      return evolution.slice(inicio, evolution.indexOf("\n}\n", inicio));
    };
    expect(corpo("sendText")).toContain("timeoutMs: ENVIO_TEXTO_TIMEOUT_MS");
    expect(corpo("sendText")).toContain("options.retries ?? ENVIO_TEXTO_NOVAS_TENTATIVAS");
    expect(corpo("sendWhatsAppAudio")).toContain("timeoutMs: ENVIO_AUDIO_TIMEOUT_MS");
    expect(corpo("sendWhatsAppAudio")).toContain("options.retries ?? ENVIO_AUDIO_NOVAS_TENTATIVAS");
    // a voz: os dois pedidos têm prazo, e só os das constantes
    const tts = readFileSync("src/lib/atendimento/tts.server.ts", "utf8");
    const prazos = [...tts.matchAll(/AbortSignal\.timeout\(([^)]+)\)/g)].map((m) => m[1]);
    expect(prazos).toEqual(["TTS_LOCAL_TIMEOUT_MS", "TTS_PROVEDOR_TIMEOUT_MS"]);
    expect(tts.match(/await fetch\(/g)).toHaveLength(2);
  });
});
