import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MODELOS_EXPEDIENTE, modeloExpediente } from "@/lib/agenda/expediente/expediente-modelos";
import { SERVICOS_SUGERIDOS, sugestoesParaRamos } from "@/lib/loja/servicos-sugeridos";
import { RAMO_IDS, RAMOS, ramoOferecido } from "@/lib/loja/ramos";
import { diasFechadosDoExpediente } from "@/lib/agenda/expediente/dias-fechados.functions";
import { caminhoDoAssistente, extensaoDaFoto } from "@/lib/loja/fotos-assistente";
import { CURRENT_VERTICAL } from "@/lib/marketplace/current-vertical";

/*
 * Correção 11: as server functions do assistente e a rota da faxina têm teste
 * de comportamento em tests/unit/configurar-loja-comportamento.test.ts. Aqui
 * ficam a lógica pura (chamada direto), as regras do BANCO (migrações: funções,
 * gatilhos, políticas e GRANTs, só prováveis lendo ou executando o SQL) e, como
 * pendência marcada, as regras da TELA src/routes/_authenticated/configurar.tsx
 * e do script de verificação pós-deploy (pedem teste de DOM / ambiente real).
 */

describe("assistente: modelos de horário", () => {
  it("cada modelo tem os 7 dias, um de cada, com horário coerente", () => {
    for (const m of MODELOS_EXPEDIENTE) {
      expect(m.dias.map((d) => d.weekday).sort()).toEqual([0, 1, 2, 3, 4, 5, 6]);
      for (const d of m.dias) {
        if (d.closed) {
          expect(d.opens_at).toBeNull();
        } else {
          expect(d.opens_at && d.closes_at && d.opens_at < d.closes_at).toBe(true);
        }
      }
    }
  });

  it("o modelo terça a sábado fecha domingo e segunda (mesma regra da agenda pública)", () => {
    const m = modeloExpediente("ter-sab")!;
    expect(diasFechadosDoExpediente(m.dias)).toEqual([0, 1]);
  });

  it("modelo desconhecido não existe", () => {
    expect(modeloExpediente("qualquer")).toBeUndefined();
  });
});

describe("assistente: serviços sugeridos", () => {
  it("todo ramo oferecido tem sugestões válidas; os descontinuados não sugerem nada", () => {
    for (const ramo of RAMO_IDS) {
      const lista = SERVICOS_SUGERIDOS[ramo];
      if (!ramoOferecido(RAMOS.find((r) => r.id === ramo)!)) {
        expect(lista).toEqual([]);
        continue;
      }
      expect(lista.length).toBeGreaterThan(0);
      for (const s of lista) {
        expect(s.nome.length).toBeGreaterThanOrEqual(2);
        expect(s.duracao).toBeGreaterThanOrEqual(5);
        expect(s.preco).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it("junta vários ramos começando pelo principal, sem repetir nome", () => {
    const lista = sugestoesParaRamos(["academia", "massagem", "aulas"]);
    expect(lista[0].nome).toBe("Aula experimental individual");
    expect(lista.map((s) => s.nome)).toContain("Massagem relaxante");
    const nomes = lista.map((s) => s.nome.toLowerCase());
    expect(new Set(nomes).size).toBe(nomes.length);
  });

  it("ramo desconhecido é ignorado", () => {
    expect(sugestoesParaRamos(["nao-existe"])).toEqual([]);
  });
});

/*
 * As regras das RPCs do assistente são provadas EXECUTANDO o banco em vigor em
 * tests/sql/assistente-comportamento.sql (npm run test:db-local): só o dono
 * (outro usuário e sem sessão são recusados, nada gravado), anon não executa,
 * serviços com nome repetido pulados e preço arredondado, lista inválida não
 * grava nada, só o que foi CRIADO ganha vínculo (nada existente é religado),
 * equipe sem serviço agendável falha por dentro sem deixar ninguém, nome
 * repetido não vira outra pessoa, publicar com pendência não liga nada, e a
 * restrição shops_motor_brizu. Ficam aqui só as travas, que apenas uma
 * corrida entre duas conexões provaria.
 */
describe("assistente: travas (o que só uma corrida provaria)", () => {
  const sql = readFileSync(
    "supabase/migrations/20261124001100_brizu_assistente_transacional.sql",
    "utf8",
  );

  it("as duas funções rodam com a sessão do usuário e com lock por loja", () => {
    for (const fn of ["brizu_assistente_servicos", "brizu_assistente_equipe"]) {
      const corpo = sql.slice(sql.indexOf(`FUNCTION public.${fn}(`));
      const fim = corpo.indexOf("$$;");
      const def = corpo.slice(0, fim);
      expect(def).toContain("SECURITY INVOKER");
      expect(def).toContain("pg_advisory_xact_lock");
    }
  });
});

describe("assistente: fotos e faxina", () => {
  it("a faxina só aceita caminhos exatos da pasta do assistente", () => {
    const loja = "3a674076-695b-4c1c-8350-96920ad25824";
    const arq = "16b8b789-17de-461b-b6a2-b6e4e5b5e52b";
    expect(caminhoDoAssistente(`${loja}/assistente/logo-${arq}.webp`)).toBe(true);
    expect(caminhoDoAssistente(`${loja}/galeria/foto-${arq}.webp`)).toBe(false);
    expect(caminhoDoAssistente(`${loja}/logo-${arq}.webp`)).toBe(false);
    expect(caminhoDoAssistente(`${loja}/assistente/../logo-${arq}.webp`)).toBe(false);
  });

  it("as políticas da pasta são restritivas e usam a coluna do ARQUIVO (não shops.name)", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124001200_brizu_fotos_assistente.sql",
      "utf8",
    );
    expect(sql.match(/AS RESTRICTIVE/g)?.length).toBe(3);
    expect(sql).not.toMatch(/storage_shop_id\(bucket_id, name\)/);
    expect(sql.match(/storage_shop_id\(objects\.bucket_id, objects\.name\)/g)?.length).toBe(3);
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.brizu_fotos_assistente_orfas[\s\S]*FROM PUBLIC, anon, authenticated/,
    );
  });
});

describe("assistente: sem corrida entre salvar foto e faxina", () => {
  const sql = readFileSync("supabase/migrations/20261124001200_brizu_fotos_assistente.sql", "utf8");

  it("foto do assistente com mais de 12 h não vira logo/capa (a faxina só mexe acima de 24 h)", () => {
    expect(sql).toContain("CREATE TRIGGER brizu_foto_assistente_recente");
    expect(sql).toContain("BEFORE UPDATE OF logo_url, cover_url ON public.shops");
    expect(sql).toMatch(/created_at >= clock_timestamp\(\) - interval '12 hours'/);
  });

  it("o agendamento da faxina pode ser refeito depois do deploy e só o serviço chama", () => {
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.brizu_agendar_faxina_fotos()");
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.brizu_agendar_faxina_fotos\(\) FROM PUBLIC, anon, authenticated/,
    );
    expect(sql).toContain("IF NOT public.brizu_agendar_faxina_fotos() THEN");
  });
});

describe("assistente: isolamento e publicação", () => {
  it("logo/capa do assistente só pode ser da PRÓPRIA loja", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124001200_brizu_fotos_assistente.sql",
      "utf8",
    );
    expect(sql).toContain(
      "private.storage_shop_id('shop-assets', v_caminho) IS DISTINCT FROM NEW.id",
    );
  });

  it("o último passo confere e publica na MESMA transação, com a loja travada", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124001100_brizu_assistente_transacional.sql",
      "utf8",
    );
    const corpo = sql.slice(sql.indexOf("FUNCTION public.brizu_assistente_publicar("));
    const def = corpo.slice(0, corpo.indexOf("$$;"));
    expect(def).toMatch(/owner_id = v_uid AND business_type = 'barbearia'\s+FOR UPDATE/);
    // ordem: assistente -> barber-onboarding -> linha da loja (sem impasse)
    expect(def.indexOf("'brizu_assistente:'")).toBeLessThan(def.indexOf("'barber-onboarding:'"));
    expect(def.indexOf("'barber-onboarding:'")).toBeLessThan(def.indexOf("FOR UPDATE"));
    expect(def.indexOf("barber_onboarding_readiness")).toBeGreaterThan(-1);
    expect(def.indexOf("barber_onboarding_readiness")).toBeLessThan(
      def.indexOf("bookings_enabled = true"),
    );
    expect(def).toContain("'bookings_disabled'");
  });
});

describe("assistente: tela final só diz 'no ar' com confirmação do servidor", () => {
  const tela = readFileSync("src/routes/_authenticated/configurar.tsx", "utf8");
  it("pronta exige publicação confirmada", () => {
    expect(tela).toContain("const pronta = publicado && faltando.length === 0;");
    expect(tela).toContain("Tentar publicar de novo");
  });
});

describe("assistente: contato exigido para concluir", () => {
  it("o passo de contato pede telefone com DDD e grava em shops.phone", () => {
    const tela = readFileSync("src/routes/_authenticated/configurar.tsx", "utf8");
    expect(tela).toContain("digitos.length < 10 || digitos.length > 13");
    expect(tela).toContain("phone: digitos,");
  });
});

describe("assistente: dados certos na loja certa", () => {
  const tela = readFileSync("src/routes/_authenticated/configurar.tsx", "utf8");
  it("UF precisa ser duas letras", () => {
    expect(tela).toContain("!/^[A-Za-z]{2}$/.test(uf.trim())");
  });
  it("voltar ao passo de contato usa o que acabou de ser salvo", () => {
    expect(tela).toContain("setShop((atual) => (atual ? { ...atual, ...salvo } : atual));");
  });
  it("com várias lojas e sem contexto ativo, manda escolher (não pega a primeira)", () => {
    expect(tela).toContain("lojasAdmin.length === 1");
    expect(tela).toContain('navigate({ to: "/escolher-contexto", replace: true });');
  });
});

describe("assistente: só lojas do motor do Brizu", () => {
  it("lê a loja com business_type 'barbearia' (o mesmo exigido pela conclusão)", () => {
    const tela = readFileSync("src/routes/_authenticated/configurar.tsx", "utf8");
    expect(tela).toContain('.in("business_type", [...CURRENT_VERTICAL.businessTypes])');
    // e a lista do vertical é exatamente o motor exigido pela conclusão
    expect([...CURRENT_VERTICAL.businessTypes]).toEqual(["barbearia"]);
  });
  it("toda empresa nova do Brizu nasce com esse motor", () => {
    const schema = readFileSync(
      "supabase/migrations/20261124000000_brizu_schema_inicial.sql",
      "utf8",
    );
    const fn = schema.slice(schema.indexOf("FUNCTION private.create_shop_with_owner("));
    const corpo = fn.slice(0, fn.indexOf("$$;"));
    expect(corpo).toMatch(/business_type,[\s\S]*'barbearia'/);
  });
});

describe("assistente: o banco só tem lojas do motor do Brizu", () => {
  // a restrição shops_motor_brizu é provada no banco (assistente-comportamento.sql);
  // a conferência extra nas RPCs não é exercitável, porque a restrição impede
  // existir uma loja fora do motor
  it("as RPCs do assistente também conferem o motor (defesa extra)", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124001100_brizu_assistente_transacional.sql",
      "utf8",
    );
    expect(sql.match(/owner_id = v_uid AND business_type = 'barbearia'/g)?.length).toBe(4);
  });
});

describe("assistente: retomar não apaga o horário configurado", () => {
  it("loja com horário começa em 'Manter o horário que já tenho' e não regrava", () => {
    const tela = readFileSync("src/routes/_authenticated/configurar.tsx", "utf8");
    expect(tela).toContain("Manter o horário que já tenho");
    expect(tela).toContain('setModelo("manter")');
    expect(tela).toMatch(/if \(modelo === "manter"\) \{\s+onPronto\(\);\s+return;/);
  });
});

describe("assistente: falha ao ler o horário não vira 'sem horário'", () => {
  const tela = readFileSync("src/routes/_authenticated/configurar.tsx", "utf8");
  it("Continuar só libera com leitura confirmada e há botão de tentar de novo", () => {
    expect(tela).toContain('disabled={salvando || leitura !== "ok"}');
    expect(tela).toContain('if (leitura !== "ok") return;');
    expect(tela).toContain("Para não apagar nada, tente de novo.");
  });
  it("a publicação pega o mesmo lock do gatilho das tabelas de dependência", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124001100_brizu_assistente_transacional.sql",
      "utf8",
    );
    const corpo = sql.slice(sql.indexOf("FUNCTION public.brizu_assistente_publicar("));
    const def = corpo.slice(0, corpo.indexOf("$$;"));
    expect(def.indexOf("'barber-onboarding:'")).toBeGreaterThan(-1);
    expect(def.indexOf("'barber-onboarding:'")).toBeLessThan(
      def.indexOf("barber_onboarding_readiness"),
    );
  });
});

describe("assistente: loja com todos os dias fechados", () => {
  it("oferece manter a loja fechada, sem impor (toda loja nasce assim)", () => {
    const tela = readFileSync("src/routes/_authenticated/configurar.tsx", "utf8");
    expect(tela).toContain('setResumoAtual("loja fechada todos os dias");');
  });
  it("a verificação pós-deploy da faxina usa o segredo do Vault e exige 200", () => {
    const v = readFileSync("scripts/verificar-faxina-deploy.mjs", "utf8");
    expect(v).toContain("CRON_SECRET_DO_VAULT");
    expect(v).toContain("if (r.status !== 200)");
  });
});

describe("assistente: trocar de loja não mistura dados", () => {
  it("os passos são recriados por loja e o assistente recomeça", () => {
    const tela = readFileSync("src/routes/_authenticated/configurar.tsx", "utf8");
    expect(tela).toContain("<Card key={shop.id}");
    expect(tela).toContain("if (loading || !shop || shop.id !== lojaId) {");
    expect(tela).toMatch(/setShop\(null\);\s+setPasso\(passoInicial\);/);
  });
});

describe("assistente: URL do cron sem barra dupla", () => {
  it("o job tira a barra final do BARBER_HOOK_BASE_URL antes de juntar a rota", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124001200_brizu_fotos_assistente.sql",
      "utf8",
    );
    expect(sql).toMatch(
      /url := rtrim\(\(\s+SELECT decrypted_secret FROM vault\.decrypted_secrets\s+WHERE name = 'BARBER_HOOK_BASE_URL' LIMIT 1\s+\), '\/'\) \|\| '\/api\/public\/hooks\/faxina-fotos'/,
    );
  });
});

describe("faxina: galeria também é uso", () => {
  it("lista de órfãs e reconferência excluem shop_photos.storage_path", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124001200_brizu_fotos_assistente.sql",
      "utf8",
    );
    expect(sql).toContain("SELECT 1 FROM public.shop_photos ph WHERE ph.storage_path = o.name");
  });
});

describe("faxina: galeria segue a mesma trava de idade", () => {
  it("shop_photos só aceita foto do assistente recente e da própria loja", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124001200_brizu_fotos_assistente.sql",
      "utf8",
    );
    expect(sql).toContain("BEFORE INSERT OR UPDATE OF storage_path, shop_id ON public.shop_photos");
    expect(sql).toContain(
      "private.storage_shop_id('shop-assets', NEW.storage_path) IS DISTINCT FROM NEW.shop_id",
    );
  });
});

describe("assistente: publicar e concluir são uma coisa só", () => {
  it("a RPC de publicar conclui o onboarding na mesma transação", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124001100_brizu_assistente_transacional.sql",
      "utf8",
    );
    const corpo = sql.slice(sql.indexOf("FUNCTION public.brizu_assistente_publicar("));
    const def = corpo.slice(0, corpo.indexOf("$$;"));
    expect(def.indexOf("bookings_enabled = true")).toBeLessThan(
      def.indexOf("PERFORM public.complete_barber_onboarding(_shop_id);"),
    );
  });
  it("a tela não chama mais a conclusão separada", () => {
    const tela = readFileSync("src/routes/_authenticated/configurar.tsx", "utf8");
    expect(tela).not.toContain("completeOnboarding");
  });
});

describe("assistente: equipe sem serviço agendável não grava nada", () => {
  it("a RPC falha por dentro (rollback), não depois de gravar", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124001100_brizu_assistente_transacional.sql",
      "utf8",
    );
    expect(sql).toMatch(/IF v_vinculos = 0 THEN\s+RAISE EXCEPTION 'equipe_sem_servico_agendavel'/);
  });
});

describe("fotos do assistente: extensão sempre minúscula pelo tipo", () => {
  it("JPG/JPEG/PNG maiúsculos ou sem conversão viram extensão que a faxina aceita", () => {
    const uuid = "16b8b789-17de-461b-b6a2-b6e4e5b5e52b";
    const loja = "3a674076-695b-4c1c-8350-96920ad25824";
    for (const [mime, esperado] of [
      ["image/jpeg", "jpg"],
      ["IMAGE/JPEG", "jpg"],
      ["image/png", "png"],
      ["image/webp", "webp"],
      ["image/avif", "avif"],
      ["application/octet-stream", "webp"],
    ] as const) {
      const ext = extensaoDaFoto(mime);
      expect(ext).toBe(esperado);
      expect(caminhoDoAssistente(`${loja}/assistente/logo-${uuid}.${ext}`)).toBe(true);
    }
  });
  it("a tela usa o tipo do arquivo, não o nome", () => {
    const tela = readFileSync("src/routes/_authenticated/configurar.tsx", "utf8");
    expect(tela).toContain("extensaoDaFoto(pronto.file.type)");
    expect(tela).not.toContain('pronto.file.name.split(".")');
  });
});
