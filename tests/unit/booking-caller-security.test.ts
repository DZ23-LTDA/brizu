import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("booking caller security boundaries", () => {
  it("keeps public browser writes behind the rate-limited HTTP route", () => {
    // as etapas e o formulário de dados (arquivo próprio, carregado sob demanda)
    const wizard =
      read("src/components/booking-wizard/BookingWizardSteps.tsx") +
      read("src/components/booking-wizard/StepClientInfo.tsx");
    const page = read("src/routes/agendar.$shopSlug.tsx");
    expect(wizard).not.toMatch(/\.rpc\("upsert_public_booking_client"/);
    expect(wizard).not.toMatch(/\.rpc\("book_appointment_safe"/);
    // a chave do cabeçalho é a capturada ANTES do await da sessão (um envio concorrente pode ter
    // trocado o ref); sai de bookingAttempt.current.key logo depois de keyForBookingAttempt
    expect(wizard).toMatch(/const chaveDesteEnvio = bookingAttempt\.current\.key/);
    expect(wizard).toMatch(/"Idempotency-Key": chaveDesteEnvio/);
    // a chave só se reaproveita para o MESMO pedido (resumo/payload), vinda da memória ou da
    // aba (sessionStorage): a garantia de antes ("keyForBookingAttempt(ref, payload)") agora
    // tem a tentativa guardada como alternativa ao ref e o resumo SHA-256 no lugar do payload
    expect(wizard).toMatch(
      /keyForBookingAttempt\(\s*bookingAttempt\.current \?\?[\s\S]{0,120}resumo \?\? payload/,
    );
    // o resumo que decide a reutilização da chave é do MESMO payload que vai no corpo
    expect(wizard).toMatch(/const resumo = await resumoDoPedido\(payload\)/);
    expect(wizard).toMatch(/body: JSON\.stringify\(payload\)/);
    // o navegador continua sem escrever fora da rota HTTP com limite de taxa
    expect(wizard).toMatch(/fetch\("\/api\/public\/booking"/);
    expect(page).not.toMatch(/idempotencyKey={bookingIdempotencyKeyRef\.current}/);
  });

  it("keeps public availability inside the Barber catalog and uses server duration", () => {
    const availability = read("src/lib/availability.functions.ts");
    // o catálogo aceito vem da vertical atual (Brizu = motor 'barbearia')
    expect(availability).toContain("!belongsToVertical(CURRENT_VERTICAL, businessType)");
    expect(availability).toMatch(/dz23_shop_ready_for_booking/);
    expect(availability).toMatch(/list_public_booking_professionals/);
    // sem duração pedida, o motor lê a do serviço e a própria de cada profissional
    expect(availability).not.toMatch(/durationMinutes: data\.durationMinutes/);
  });

  it("uses the customer contract and service-role staff contract in Sofia", () => {
    const sofia = read("src/routes/api/sofia/chat.ts");
    // o chat só PREPARA (prévia com nonce); a execução é do clique, no servidor
    const acao = read("src/lib/sofia/sofia-acao-agenda.server.ts");
    expect(sofia).not.toMatch(
      /book_appointment_safe|book_appointment_admin|book_appointment_customer/,
    );
    expect(acao).not.toMatch(/book_appointment_safe/);
    // cliente: com o token da própria pessoa; equipe: service_role com o ator da sessão
    expect(acao).toMatch(/rpcPessoa\("book_appointment_customer"/);
    expect(acao).toMatch(
      /rpcAdmin\("book_appointment_admin_authorized"[\s\S]{0,160}_actor_id: escopo\.userId/,
    );
    expect(sofia).toMatch(/customer:\s*\[[\s\S]{0,200}"book_appointment"/);
  });

  it("creates recurring staff bookings only through the database function, with the session", () => {
    // A barreira de quem pode criar a série é a função do banco
    // brizu_criar_recorrencia (migração 20261124001940), chamada pela SESSÃO do
    // usuário: o servidor não usa mais o cliente admin para isso. O comportamento
    // (equipe da loja sim; outra loja e sem vínculo recebem NAO_ENCONTRADO) é provado
    // no banco por tests/sql/agenda-recorrencia-equipe-e-plano.sql, com quebra de
    // propósito, e pelo teste do servidor em tests/unit/agenda-acoes-rpc.test.ts.
    const recurring = read("src/lib/agenda-v2.functions.ts");
    const inicio = recurring.indexOf("export const createRecurringAppointments");
    const fim = recurring.indexOf("export const", inicio + 1);
    const handler = recurring.slice(inicio, fim > -1 ? fim : undefined);
    expect(handler).toMatch(/context\.supabase\.rpc\("brizu_criar_recorrencia"/);
    expect(handler).not.toMatch(/supabaseAdmin/);
    // (só chamadas: o comentário do handler cita book_appointment_admin, que a
    // função do banco usa por dentro)
    expect(handler).not.toMatch(/\.rpc\(\s*"book_appointment_(admin|safe)/);
    // e no arquivo inteiro nenhuma reserva pública antiga
    expect(recurring).not.toMatch(/\.rpc\("book_appointment_safe"/);
    const prova = read("tests/sql/agenda-recorrencia-equipe-e-plano.sql");
    expect(prova).toMatch(/dona de outra loja deveria receber NAO_ENCONTRADO/);
    expect(prova).toMatch(/usuário sem vínculo deveria receber NAO_ENCONTRADO/);
  });

  it("does not regrant deprecated public booking RPCs during ACL reconciliation", () => {
    const acl = read("scripts/cutover/reconciliar-acl-funcoes.sql");
    for (const fn of [
      "upsert_public_booking_client",
      "book_appointment_safe",
      "book_appointment_any_professional",
    ]) {
      expect(acl).not.toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION ${fn}\\([^;]+ TO`));
    }
  });
});
