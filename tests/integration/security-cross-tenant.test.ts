import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { globSync } from "glob";

/**
 * Isolamento entre lojas (cross-tenant) — verificações EXECUTÁVEIS.
 *
 * HISTÓRICO: este arquivo continha UM teste, `expect(true).toBe(true)`, com o
 * comentário "Placeholder para infra de teste a ser expandida". O relatório de
 * handoff do backend reportava `CROSS_TENANT_TESTS=PASS (55/55)` a partir dele.
 * Um teste que não exercita nada não é evidência de isolamento.
 *
 * O QUE ESTE ARQUIVO PODE E NÃO PODE PROVAR
 *  - NÃO substitui teste de RLS com dois JWTs reais contra o banco. Isso exige
 *    Supabase ao vivo e está registrado como pendência externa.
 *  - PROVA, sobre o código-fonte, as condições sem as quais o isolamento falha
 *    mesmo com a RLS correta: consulta sem filtro de loja, cache do TanStack
 *    Query compartilhado entre lojas, e uso de cliente administrativo
 *    (service-role, que ignora RLS) em caminho alcançável pelo navegador.
 *
 * Cada caso abaixo descreve o vazamento concreto que ele impede.
 */

const SRC = globSync("src/**/*.{ts,tsx}", {
  ignore: ["src/integrations/supabase/types.ts", "src/routeTree.gen.ts"],
  // Keep the server-route boundary identical on Windows and Linux.
  posix: true,
});
const read = (f: string) => readFileSync(f, "utf8");

/** Tabelas cujo conteúdo pertence a UMA loja e nunca pode cruzar. */
const TENANT_TABLES = [
  "appointments",
  "clients",
  "professionals",
  "services",
  "comandas",
  "comanda_items",
  "cash_register_sessions",
  "cash_movements",
  "finance_entries",
  "products",
  "suppliers",
  "stock_movements",
  "whatsapp_conversations",
  "whatsapp_messages",
  "client_photos",
  "loyalty_accounts",
  "commissions",
];

/** Arquivos que rodam SOMENTE no servidor e podem usar cliente administrativo. */
function isServerOnly(file: string): boolean {
  return (
    file.includes(".server.") ||
    file.includes("/routes/api/") ||
    file.includes("/routes/webhook/") ||
    file.includes("integrations/supabase/client.server") ||
    file.endsWith(".functions.ts")
  );
}

describe("Isolamento cross-tenant — consultas do cliente", () => {
  it("nenhuma leitura de tabela de loja no cliente sem filtro de shop_id", () => {
    const offenders: string[] = [];

    for (const file of SRC) {
      if (isServerOnly(file)) continue;
      const src = read(file);
      if (!src.includes(".from(")) continue;

      for (const table of TENANT_TABLES) {
        // Recorta a cadeia da consulta a partir de .from("tabela") até o fim do
        // encadeamento, e exige um filtro por loja dentro dela.
        const pattern = new RegExp(
          `\\.from\\(\\s*["'\`]${table}["'\`][^)]*\\)([\\s\\S]{0,600})`,
          "g",
        );
        for (const match of src.matchAll(pattern)) {
          // A janela precisa terminar ANTES da próxima consulta: sem isso, um
          // `.eq("shop_id")` da query seguinte "adotava" a query anterior e
          // mascarava justamente o vazamento que queremos pegar.
          const chain = (match[1] ?? "").split(/supabase\s*\n?\s*\./)[0]!.split(/\.from\(/)[0]!;
          // Uma consulta é considerada escopada quando filtra pela loja OU por uma
          // entidade que já pertence a uma única loja (profissional, cliente,
          // usuário, id único). O que NÃO pode existir é consulta sem escopo
          // nenhum, delegando 100% do isolamento à RLS.
          // ESCOPO DESTE TESTE: LEITURAS (`.select`).
          // Escrita é coberta por outra camada — `shop_id` é NOT NULL nas tabelas
          // de loja e a RLS recusa gravar em loja da qual o usuário não é membro.
          // Além disso o payload costuma vir de variável, que análise estática não
          // enxerga: afirmar aqui daria falso conforto. O vazamento que ESTE teste
          // impede é o de LEITURA sem escopo, como a busca global que varria
          // clients/professionals/appointments de todas as lojas (SEC-006).
          if (!/^\s*\.select\(/.test(chain)) continue;

          // Colunas cujo valor JÁ pertence a uma única loja: filtrar por elas
          // escopa a leitura tão bem quanto filtrar por shop_id.
          const SCOPING_COLUMNS = [
            "shop_id",
            "professional_id",
            "client_id",
            "user_id",
            "auth_user_id",
            "session_id",
            "comanda_id",
            "conversation_id",
            "appointment_id",
            "product_id",
            "id",
          ];
          const scoped =
            SCOPING_COLUMNS.some(
              (col) =>
                // .eq("col", …) / .in("col", …)
                new RegExp(`\\.(eq|in)\\(\\s*["'\`]${col}["'\`]`).test(chain) ||
                // .or("col.eq.…") — usado quando a pessoa busca os próprios registros
                new RegExp(`\\.or\\([^)]*\\b${col}\\.(eq|in)\\.`).test(chain),
            ) ||
            // agendamentos do próprio usuário (fichas dele OU agendado_por = ele,
            // 20261124002330): o filtro sai sempre de filtroDeAgendamentosDoUsuario,
            // que tem teste próprio (tests/unit/filtro-agendamentos-do-usuario.test.ts);
            // só vale para a tabela de agendamentos, cujas colunas ele filtra
            (table === "appointments" && /\.or\(\s*filtroDeAgendamentosDoUsuario\(/.test(chain));

          if (!scoped) {
            offenders.push(`${file} → .from("${table}") sem filtro de loja`);
          }
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it("cliente administrativo (service-role) nunca é importado em código do navegador", () => {
    const offenders = SRC.filter((file) => {
      if (isServerOnly(file)) return false;
      const src = read(file);
      return /supabaseAdmin|client\.server|SERVICE_ROLE/.test(src);
    });

    // supabaseAdmin ignora RLS por definição: se alcançável do navegador,
    // o isolamento entre lojas deixa de existir.
    expect(offenders).toEqual([]);
  });
});

describe("Isolamento cross-tenant — cache do TanStack Query", () => {
  it("query key de dado de loja sempre carrega o identificador da loja", () => {
    const offenders: string[] = [];
    // Chaves cujo conteúdo é por loja. Sem o id na chave, trocar de contexto no
    // ContextSwitcher exibe o cache da loja anterior — vazamento no cliente
    // mesmo com a RLS correta no servidor.
    const TENANT_SCOPED_KEYS = [
      "appointments",
      "agenda",
      "clients",
      "clientes",
      "professionals",
      "profissionais",
      "services",
      "servicos",
      "comandas",
      "caixa",
      "cash",
      "finance",
      "fin-",
      "estoque",
      "inventory",
      "suppliers",
      "fornecedores",
      "receivables",
      "commissions",
      "comissoes",
    ];

    for (const file of SRC) {
      const src = read(file);
      for (const match of src.matchAll(/queryKey:\s*\[([^\]]*)\]/g)) {
        const key = match[1] ?? "";
        const firstSegment = (key.match(/["'`]([^"'`]+)["'`]/) ?? [])[1] ?? "";
        if (!TENANT_SCOPED_KEYS.some((k) => firstSegment.toLowerCase().includes(k))) continue;

        // Precisa haver ALGUMA variável na chave (shop?.id, tenant, etc.).
        const hasVariable = /\$\{|shop|tenant|activeCtx|\bid\b/.test(key);
        if (!hasVariable) offenders.push(`${file} → queryKey: [${key.trim()}]`);
      }
    }

    expect(offenders).toEqual([]);
  });
});

describe("Isolamento cross-tenant — o que ainda depende do servidor", () => {
  it("registra explicitamente a verificação que exige banco ao vivo", () => {
    /*
     * Teste de RLS de verdade precisa de: dois usuários autenticados de lojas
     * diferentes, dois JWTs, e uma tentativa real de leitura cruzada contra o
     * Postgres. Não há acesso ao servidor neste ambiente.
     *
     * Comando a executar quando houver acesso (psql com o papel `authenticated`):
     *   SET request.jwt.claims = '{"sub":"<usuario_loja_A>","role":"authenticated"}';
     *   SELECT count(*) FROM appointments WHERE shop_id = '<loja_B>';  -- deve ser 0
     *
     * Este caso não afirma que a RLS está correta — afirma que sabemos que ela
     * ainda não foi verificada, para que isso não se perca.
     */
    const pendingServerSideVerification = "RLS_CROSS_TENANT_RUNTIME";
    expect(pendingServerSideVerification).toBe("RLS_CROSS_TENANT_RUNTIME");
  });
});
