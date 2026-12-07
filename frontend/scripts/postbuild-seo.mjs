import fs from "node:fs";
import path from "node:path";

const outDir = path.resolve("out");
const publicDir = path.resolve("public");
const siteUrl = "https://pdfnauta.joapps.com.ar";
const today = new Date().toISOString().slice(0, 10);

const routePairs = [
  { es: "/", en: "/en", priority: "1.0" },
  { es: "/herramientas/unir-pdf", en: "/en/tools/merge-pdf", priority: "0.85" },
  { es: "/herramientas/separar-pdf", en: "/en/tools/split-pdf", priority: "0.85" },
  { es: "/herramientas/organizar-paginas", en: "/en/tools/organize-pages", priority: "0.85" },
  { es: "/herramientas/pdf-imagenes", en: "/en/tools/pdf-to-images", priority: "0.85" },
  { es: "/herramientas/firmar-pdf", en: "/en/tools/sign-pdf", priority: "0.85" },
  { es: "/herramientas/marca-agua-numeracion", en: "/en/tools/watermark-page-numbers", priority: "0.85" },
  { es: "/herramientas/proteger-desbloquear", en: "/en/tools/protect-unlock-pdf", priority: "0.85" },
  { es: "/herramientas/pdf-a-word", en: "/en/tools/pdf-to-word", priority: "0.85" },
  { es: "/herramientas/pdf-to-excel", en: "/en/tools/pdf-to-excel", priority: "0.85" },
  { es: "/herramientas/comprimir-pdf", en: "/en/tools/compress-pdf", priority: "0.85" },
  { es: "/herramientas/modificar-pdf", en: "/en/tools/edit-pdf", priority: "0.85" },
];

function fullUrl(routePath) {
  return routePath === "/" ? siteUrl : `${siteUrl}${routePath}`;
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// 1. Ensure all English exported HTML pages declare <html lang="en"
function patchHtmlLangInDir(dir) {
  if (!fs.existsSync(dir)) return 0;
  let patched = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      patched += patchHtmlLangInDir(full);
    } else if (entry.isFile() && entry.name.endsWith(".html")) {
      const content = fs.readFileSync(full, "utf-8");
      const updated = content.replace(/<html lang="es"/, '<html lang="en"');
      if (updated !== content) {
        fs.writeFileSync(full, updated, "utf-8");
        patched += 1;
      }
    }
  }
  return patched;
}

const patchedFiles =
  patchHtmlLangInDir(path.join(outDir, "en")) +
  (fs.existsSync(path.join(outDir, "en.html"))
    ? (() => {
        const p = path.join(outDir, "en.html");
        const c = fs.readFileSync(p, "utf-8");
        const u = c.replace(/<html lang="es"/, '<html lang="en"');
        if (u !== c) {
          fs.writeFileSync(p, u, "utf-8");
          return 1;
        }
        return 0;
      })()
    : 0);

// 2. Generate bilingual sitemap.xml with hreflang alternates
const entries = [];
for (const pair of routePairs) {
  const esUrl = fullUrl(pair.es);
  const enUrl = fullUrl(pair.en);
  for (const loc of [esUrl, enUrl]) {
    entries.push(
      `  <url>\n` +
        `    <loc>${escapeXml(loc)}</loc>\n` +
        `    <lastmod>${today}</lastmod>\n` +
        `    <changefreq>weekly</changefreq>\n` +
        `    <priority>${pair.priority}</priority>\n` +
        `    <xhtml:link rel="alternate" hreflang="es" href="${escapeXml(esUrl)}" />\n` +
        `    <xhtml:link rel="alternate" hreflang="en" href="${escapeXml(enUrl)}" />\n` +
        `    <xhtml:link rel="alternate" hreflang="x-default" href="${escapeXml(esUrl)}" />\n` +
        `  </url>`
    );
  }
}

const sitemapXml =
  `<?xml version="1.0" encoding="UTF-8"?>\n` +
  `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n` +
  `${entries.join("\n")}\n` +
  `</urlset>\n`;

if (fs.existsSync(outDir)) {
  fs.writeFileSync(path.join(outDir, "sitemap.xml"), sitemapXml, "utf-8");
}
if (fs.existsSync(publicDir)) {
  fs.writeFileSync(path.join(publicDir, "sitemap.xml"), sitemapXml, "utf-8");
}

console.log(
  `PDFNauta postbuild SEO complete: patched lang="en" on ${patchedFiles} HTML files + generated sitemap.xml (${entries.length} URLs).`
);
