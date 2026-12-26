import { readFileSync } from "node:fs";
import { render } from "@testing-library/react";
import ReactMarkdown from "react-markdown";
import { describe, expect, it } from "vitest";

/*
 * AppSec item 12 (XSS): o blog e a conversa da Sofia renderizam Markdown com
 * react-markdown, que por padrão NÃO interpreta HTML cru e neutraliza URLs
 * perigosas. Este teste prova isso e trava as duas portas de regressão:
 * plugin de HTML cru e troca do filtro de URL.
 */
describe("Markdown seguro (blog e Sofia)", () => {
  it("HTML cru não vira elemento e link javascript: não vira href executável", () => {
    const { container } = render(
      <ReactMarkdown>
        {
          '<img src=x onerror="alert(1)"> <script>alert(2)</script>\n\n[clique](javascript:alert(3)) [ok](https://brizu.test/a)'
        }
      </ReactMarkdown>,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    const hrefs = [...container.querySelectorAll("a")].map((a) => a.getAttribute("href") ?? "");
    expect(hrefs.some((h) => /^\s*javascript:/i.test(h))).toBe(false);
    expect(hrefs).toContain("https://brizu.test/a");
  });

  it("nenhuma tela liga HTML cru nem troca o filtro de URL do react-markdown", () => {
    for (const f of [
      "src/routes/blog.$slug.tsx",
      "src/routes/_authenticated/admin/sofia.$threadId.tsx",
    ]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/rehype-raw|rehypeRaw|urlTransform|allowDangerousHtml/);
    }
    const pkg = readFileSync("package.json", "utf8");
    expect(pkg).not.toMatch(/"rehype-raw"/);
  });
});
