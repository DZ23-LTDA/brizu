import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * `/api/whatsapp/booking` escreve com `supabaseAdmin`, que atravessa a RLS.
 * A guarda dessa rota é a ÚNICA coisa entre a internet e a agenda de uma loja.
 *
 * Ela era `if (expectedSecret && connectorSecret !== expectedSecret)`. Sem a
 * variável definida — que é o estado de qualquer ambiente recém-provisionado —
 * a checagem inteira sumia. Provado contra a aplicação rodando:
 *
 *   POST /api/whatsapp/booking (sem header nenhum) -> 201
 *   {"ok":true,"appointment_id":"c1853f02-…","message":"Agendamento confirmado…"}
 *   3 agendamentos criados por anônimo na agenda de uma loja real
 *
 * Este teste lê o código-fonte de propósito. Um teste de runtime precisaria de
 * um servidor de pé; o que precisa ser impossível de reintroduzir é o PADRÃO
 * `if (segredo && ...)`, e isso se vê no texto.
 */

const ROTA = resolve(__dirname, "../../src/routes/api/whatsapp/booking.ts");

/**
 * Tira comentário antes de avaliar. Sem isto, o comentário que EXPLICA o padrão
 * perigoso faz o teste acusar o padrão — foi o que aconteceu na primeira versão.
 * Um gate que pune a explicação empurra para o silêncio.
 */
function semComentarios(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

describe("guarda de /api/whatsapp/booking", () => {
  const src = semComentarios(readFileSync(ROTA, "utf8"));

  it("recusa quando o segredo NÃO está configurado (fail-closed)", () => {
    // O padrão proibido: a comparação só acontece se a variável existir.
    expect(src).not.toMatch(/if\s*\(\s*expectedSecret\s*&&/);
    // E o inverso tem que estar lá: ausência da variável derruba a request.
    expect(src).toMatch(/if\s*\(\s*!expectedSecret\s*\)/);
    expect(src).toMatch(/status:\s*503/);
  });

  it("compara o segredo em tempo constante", () => {
    expect(src).toMatch(/timingSafeEqualStr\(/);
    // `!==` sobre o segredo vaza o tamanho do prefixo comum.
    expect(src).not.toMatch(/connectorSecret\s*!==\s*expectedSecret/);
  });

  it("responde 401 quando o header vem errado ou ausente", () => {
    expect(src).toMatch(/!connectorSecret\s*\|\|\s*!timingSafeEqualStr/);
    expect(src).toMatch(/status:\s*401/);
  });
});

describe("origem do IP no rate limit", () => {
  const src = semComentarios(
    readFileSync(resolve(__dirname, "../../src/lib/rate-limit.server.ts"), "utf8"),
  );

  it("não confia em cf-connecting-ip sem proxy que o escreva", () => {
    // Não há Cloudflare na frente deste deploy: o header vinha do cliente, e
    // trocá-lo a cada request zerava o balde.
    expect(src).not.toMatch(/const cfIp = headers\.get\("cf-connecting-ip"\)/);
  });

  it("o header confiável é configurável por ambiente", () => {
    expect(src).toMatch(/TRUSTED_IP_HEADER/);
  });

  it("no x-forwarded-for usa o ÚLTIMO salto, que é o do proxy", () => {
    expect(src).toMatch(/parts\[parts\.length - 1\]/);
  });
});
