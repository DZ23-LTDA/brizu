import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

import { MODELOS_DO_AUTH } from "../../scripts/email/modelos-do-auth";
import { CORES_CLARAS, CORES_ESCURAS } from "@/lib/email/layout";

/*
 * CONTRATO dos e-mails do Supabase Auth versionados em supabase/templates/:
 * batem com a fonte, são acessíveis (idioma, título, um h1, botão >= 44 px, link
 * com rótulo e endereço por extenso, modo escuro), só usam variáveis que o Auth
 * preenche naquele modelo e estão ligados no config.toml.
 */
const PASTA = "supabase/templates";
beforeAll(() => {
  if (process.env.GERAR_MODELOS !== "1") return;
  mkdirSync(join(PASTA, "texto"), { recursive: true });
  for (const m of MODELOS_DO_AUTH) {
    writeFileSync(join(PASTA, `${m.arquivo}.html`), m.html);
    writeFileSync(join(PASTA, "texto", `${m.arquivo}.txt`), m.texto);
  }
});
const ler = (caminho: string) => readFileSync(caminho, "utf8").replace(/\r\n/g, "\n");

/** As variáveis que cada modelo usa (todas preenchidas pelo Auth naquele tipo). */
const VARIAVEIS: Record<string, string[]> = {
  confirmation: ["ConfirmationURL"],
  invite: ["ConfirmationURL"],
  recovery: ["ConfirmationURL"],
  magic_link: ["ConfirmationURL", "Token"],
  email_change: ["ConfirmationURL", "Email", "NewEmail"],
};

describe("modelos de e-mail do Auth", () => {
  it("há um modelo por tipo que o app dispara, sem arquivo sobrando", () => {
    expect(MODELOS_DO_AUTH.map((m) => m.tipo).sort()).toEqual(
      ["confirmation", "email_change", "invite", "magic_link", "recovery"].sort(),
    );
    for (const [pasta, ext] of [
      [PASTA, ".html"],
      [join(PASTA, "texto"), ".txt"],
    ] as const) {
      const achados = readdirSync(pasta).filter((f) => f.endsWith(ext));
      expect(achados.sort()).toEqual(MODELOS_DO_AUTH.map((m) => `${m.arquivo}${ext}`).sort());
    }
  });

  for (const m of MODELOS_DO_AUTH) {
    describe(m.tipo, () => {
      it("os arquivos versionados batem com a fonte (GERAR_MODELOS=1 refaz)", () => {
        expect(ler(join(PASTA, `${m.arquivo}.html`))).toBe(m.html);
        expect(ler(join(PASTA, "texto", `${m.arquivo}.txt`))).toBe(m.texto);
      });

      it("é acessível: idioma, título, um h1, botão com área de toque e endereço por extenso", () => {
        expect(m.html).toContain('<html lang="pt-BR">');
        expect(m.html).toMatch(/<title>[^<]{5,}<\/title>/);
        expect(m.html.match(/<h1\b/g)).toHaveLength(1);
        expect(m.html).toContain('name="viewport"');
        expect(m.html).toContain("@media (prefers-color-scheme: dark)");
        const botao = /<a\b[^>]*>([^<]+)<\/a>/.exec(m.html)!;
        const respiro = Number(/padding:(\d+)px/.exec(botao[0])![1]);
        const linha = Number(/line-height:(\d+)px/.exec(botao[0])![1]);
        expect(2 * respiro + linha).toBeGreaterThanOrEqual(44);
        expect(botao[0]).toContain('href="{{ .ConfirmationURL }}"');
        expect(botao[1]!.length).toBeGreaterThanOrEqual(8);
        expect(botao[1]).not.toMatch(/^(clique aqui|aqui|link)$/i);
        expect(m.html).toContain("copie este endereço no navegador: {{ .ConfirmationURL }}");
        expect(m.html).not.toContain("<img");
      });

      it("as cores de texto são só as da casca (contraste conferido nos dois modos)", () => {
        const permitidas: string[] = [
          ...Object.values(CORES_CLARAS),
          ...Object.values(CORES_ESCURAS),
        ];
        for (const [, cor] of m.html.matchAll(/(?<![-\w])color:\s*(#[0-9a-f]{6})/gi)) {
          expect(permitidas).toContain(cor);
        }
      });

      it("usa exatamente as variáveis do tipo, sem chaves soltas", () => {
        for (const conteudo of [m.html, m.texto]) {
          const usadas = [...conteudo.matchAll(/\{\{\s*\.(\w+)\s*\}\}/g)].map((x) => x[1]!);
          expect([...new Set(usadas)].sort()).toEqual(VARIAVEIS[m.tipo]);
          // nada de "{{" que o modelo do Go não saiba ler
          expect(conteudo.replace(/\{\{\s*\.\w+\s*\}\}/g, "")).not.toMatch(/\{\{|\}\}/);
        }
      });

      it("o texto puro traz o link e diz o que fazer se não foi a pessoa", () => {
        expect(m.texto).toContain("{{ .ConfirmationURL }}");
        expect(m.texto).not.toMatch(/<[a-z][^>]*>/i);
        expect(m.texto).toMatch(/ignore este e-mail/);
      });

      it("está ligado no config.toml com o mesmo assunto", () => {
        const config = ler("supabase/config.toml");
        expect(config).toContain(
          `[auth.email.template.${m.tipo}]\nsubject = "${m.assunto}"\ncontent_path = "./${PASTA}/${m.arquivo}.html"`,
        );
      });
    });
  }

  it("o link mágico traz o código (sem ele ninguém cadastra passkey) logo depois de 'digite este:'", () => {
    const magico = MODELOS_DO_AUTH.find((m) => m.tipo === "magic_link")!;
    expect(magico.assunto).toBe("Seu acesso ao Brizu");
    expect(magico.html.replace(/<[^>]+>/g, " ")).toMatch(/digite este:\s*\{\{ \.Token \}\}/);
  });
});
