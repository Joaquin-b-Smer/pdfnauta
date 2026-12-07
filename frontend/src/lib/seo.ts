import type { Metadata } from "next";

export const SITE_URL = "https://pdfnauta.joapps.com.ar";

export type SeoLang = "es" | "en";

export interface FaqEntry {
  q: string;
  a: string;
}

export interface LocalizedPageSeo {
  shortLabel: string;
  title: string;
  description: string;
  faqs: FaqEntry[];
}

export interface PdfSeoEntry {
  id: string;
  esSlug?: string;
  enSlug?: string;
  esPath: string;
  enPath: string;
  es: LocalizedPageSeo;
  en: LocalizedPageSeo;
}

export const HOME_SEO: PdfSeoEntry = {
  id: "home",
  esPath: "/",
  enPath: "/en",
  es: {
    shortLabel: "Todas las herramientas PDF",
    title: "PDFNauta by JoApps — Suite PDF 100% Local, Rápida y Gratuita",
    description:
      "Convierte PDF a Word con OCR, extrae tablas a Excel, comprime, une, separa, organiza, firma, edita y protege PDFs 100% en tu navegador y celular sin subir archivos a ningún servidor.",
    faqs: [
      {
        q: "¿PDFNauta sube mis documentos PDF a algún servidor?",
        a: "No. Las 11 herramientas de PDFNauta corren 100% localmente en tu navegador (PC o celular) usando WebAssembly y APIs nativas del navegador. Tus archivos nunca salen de tu dispositivo.",
      },
      {
        q: "¿Es gratis y sin marcas de agua?",
        a: "Sí. PDFNauta es 100% gratuito, sin registro obligatorio, sin marcas de agua ocultas y sin límites diarios artificiales.",
      },
      {
        q: "¿Puedo convertir PDFs escaneados o fotos a Word editable?",
        a: "Sí. La herramienta PDF a Word incluye detección automática de texto vs escaneo y motor OCR integrado (Tesseract.js) directamente en tu navegador.",
      },
      {
        q: "¿Funciona desde el celular y sin conexión?",
        a: "Sí. PDFNauta es una aplicación web progresiva (PWA) adaptable a móviles que procesa localmente y funciona a máxima velocidad en Chrome, Edge, Safari y Firefox.",
      },
    ],
  },
  en: {
    shortLabel: "All PDF Tools",
    title: "PDFNauta by JoApps — 100% Local, Fast & Free Browser PDF Suite",
    description:
      "Convert PDF to Word with OCR, extract tables to Excel, compress, merge, split, organize, sign, edit, and protect PDFs 100% locally in your browser with zero server uploads.",
    faqs: [
      {
        q: "Does PDFNauta upload my PDF files to any server?",
        a: "Never. All 11 PDFNauta tools run 100% locally in your browser on desktop or mobile. Your private documents never leave your device.",
      },
      {
        q: "Is PDFNauta really free with no watermarks?",
        a: "Yes. PDFNauta is completely free with no sign-up required, no watermarks, and no artificial daily quotas.",
      },
      {
        q: "Can I convert scanned PDFs or photos to editable Word (.docx)?",
        a: "Yes. Our PDF to Word tool automatically detects scanned pages and runs local browser OCR (Tesseract.js) to build editable text and tables.",
      },
      {
        q: "Does it work on mobile devices?",
        a: "Yes. PDFNauta is a mobile-friendly Progressive Web App (PWA) that runs locally in modern mobile and desktop browsers.",
      },
    ],
  },
};

export const TOOL_SEO_LIST: PdfSeoEntry[] = [
  {
    id: "unir-pdf",
    esSlug: "unir-pdf",
    enSlug: "merge-pdf",
    esPath: "/herramientas/unir-pdf",
    enPath: "/en/tools/merge-pdf",
    es: {
      shortLabel: "Unir PDF",
      title: "Unir PDF Gratis y Sin Subir Archivos — PDFNauta by JoApps",
      description:
        "Combina varios archivos PDF en un solo documento con vista previa de portadas y reordenamiento drag-and-drop 100% en tu navegador.",
      faqs: [
        {
          q: "¿Cómo unir varios PDFs en uno solo sin subirlos a internet?",
          a: "Arrastra todos tus archivos PDF a PDFNauta, ordénalos libremente arrastrando las miniaturas y haz clic en Unir PDF para descargar el documento combinado al instante.",
        },
        {
          q: "¿Pierden calidad los PDFs al combinarlos?",
          a: "No. PDFNauta copia las páginas originales sin recompresión innecesaria, conservando el texto seleccionable, enlaces y calidad original.",
        },
      ],
    },
    en: {
      shortLabel: "Merge PDF",
      title: "Merge PDF Files Free & Private in Browser — PDFNauta by JoApps",
      description:
        "Combine multiple PDF files into a single document with live cover thumbnails and drag-and-drop reordering 100% locally in your browser.",
      faqs: [
        {
          q: "How do I merge multiple PDFs privately without uploading?",
          a: "Drop your PDF files into PDFNauta, drag thumbnails into the order you want, and click Merge PDF to download the combined file locally.",
        },
        {
          q: "Does merging PDFs reduce quality?",
          a: "No. PDFNauta preserves original vectors, selectable text, and resolution without re-rendering pages.",
        },
      ],
    },
  },
  {
    id: "separar-pdf",
    esSlug: "separar-pdf",
    enSlug: "split-pdf",
    esPath: "/herramientas/separar-pdf",
    enPath: "/en/tools/split-pdf",
    es: {
      shortLabel: "Separar PDF",
      title: "Separar y Dividir PDF Gratis 100% Local — PDFNauta by JoApps",
      description:
        "Extrae rangos específicos de páginas (ej. 1-3, 5, 8-10) o divide un PDF en archivos individuales empaquetados en .ZIP dentro de tu navegador.",
      faqs: [
        {
          q: "¿Puedo extraer solo algunas páginas específicas de un PDF?",
          a: "Sí. Escribe rangos como 1-3, 5, 8-10 para crear un nuevo PDF solo con esas páginas o divide todas las páginas en archivos separados en un .ZIP.",
        },
        {
          q: "¿Se mantiene el formato original al separar el PDF?",
          a: "Sí. Cada página extraída conserva su tipografía, imágenes y tamaño original al 100%.",
        },
      ],
    },
    en: {
      shortLabel: "Split PDF",
      title: "Split PDF & Extract Pages Free in Browser — PDFNauta by JoApps",
      description:
        "Extract specific page ranges (e.g. 1-3, 5, 8-10) or split every page into individual PDFs inside a .ZIP archive 100% locally.",
      faqs: [
        {
          q: "Can I extract specific page ranges from a PDF?",
          a: "Yes. Enter custom page ranges like 1-3, 5, 8-10 or split every page into separate PDF files bundled in a .ZIP.",
        },
        {
          q: "Does splitting alter page layout or text?",
          a: "No. Extracted pages retain exact original layout, fonts, and embedded images.",
        },
      ],
    },
  },
  {
    id: "organizar-paginas",
    esSlug: "organizar-paginas",
    enSlug: "organize-pages",
    esPath: "/herramientas/organizar-paginas",
    enPath: "/en/tools/organize-pages",
    es: {
      shortLabel: "Organizar Páginas",
      title: "Organizar, Rotar y Eliminar Páginas de PDF Gratis — PDFNauta",
      description:
        "Visualiza todas las páginas de tu PDF en cuadrícula para rotar 90°, eliminar, duplicar o reordenar con arrastrar y soltar 100% local.",
      faqs: [
        {
          q: "¿Puedo rotar solo una página torcida de mi PDF?",
          a: "Sí. Cada miniatura tiene controles individuales para rotar 90°, duplicar o eliminar sin afectar al resto del documento.",
        },
        {
          q: "¿Se pueden reordenar páginas arrastrándolas?",
          a: "Sí. Arrastra cualquier página en la cuadrícula visual para cambiar su posición y exporta el nuevo PDF al instante.",
        },
      ],
    },
    en: {
      shortLabel: "Organize Pages",
      title: "Organize, Rotate & Delete PDF Pages Free — PDFNauta by JoApps",
      description:
        "View every PDF page in a visual grid to rotate 90°, delete, duplicate, or drag-and-drop reorder pages 100% locally in your browser.",
      faqs: [
        {
          q: "Can I rotate a single sideways PDF page?",
          a: "Yes. Every page thumbnail includes individual rotate, duplicate, and delete controls.",
        },
        {
          q: "How do I reorder PDF pages?",
          a: "Simply drag and drop thumbnails in the visual grid and save your updated PDF locally.",
        },
      ],
    },
  },
  {
    id: "pdf-imagenes",
    esSlug: "pdf-imagenes",
    enSlug: "pdf-to-images",
    esPath: "/herramientas/pdf-imagenes",
    enPath: "/en/tools/pdf-to-images",
    es: {
      shortLabel: "PDF ↔ Imágenes",
      title: "Convertir PDF a JPG/PNG e Imágenes a PDF Gratis — PDFNauta",
      description:
        "Exporta páginas de PDF a imágenes JPG/PNG de alta nitidez en .ZIP o convierte fotos JPG, PNG y WebP en un documento PDF 100% en tu navegador.",
      faqs: [
        {
          q: "¿Sirve tanto para PDF a JPG como para JPG/PNG a PDF?",
          a: "Sí. Puedes alternar entre exportar todas las páginas de un PDF como imágenes de alta resolución o combinar múltiples imágenes JPG, PNG y WebP en un solo PDF.",
        },
        {
          q: "¿Puedo elegir márgenes y orientación al crear un PDF desde imágenes?",
          a: "Sí. Permite configurar orientación, márgenes y orden de las imágenes antes de generar el PDF final.",
        },
      ],
    },
    en: {
      shortLabel: "PDF ↔ Images",
      title: "Convert PDF to JPG/PNG & Images to PDF Free — PDFNauta",
      description:
        "Export PDF pages as crisp JPG or PNG images (.ZIP) or combine JPG, PNG, and WebP photos into a PDF 100% locally in your browser.",
      faqs: [
        {
          q: "Does it support both PDF to JPG and Images to PDF?",
          a: "Yes. Switch effortlessly between exporting PDF pages as high-res JPG/PNG images or turning multiple JPG, PNG, and WebP images into one PDF.",
        },
        {
          q: "Can I adjust margins and orientation when creating a PDF?",
          a: "Yes. Configure page size, margins, orientation, and image order before exporting.",
        },
      ],
    },
  },
  {
    id: "firmar-pdf",
    esSlug: "firmar-pdf",
    enSlug: "sign-pdf",
    esPath: "/herramientas/firmar-pdf",
    enPath: "/en/tools/sign-pdf",
    es: {
      shortLabel: "Firmar PDF",
      title: "Firmar PDF Online Gratis y 100% Privado — PDFNauta by JoApps",
      description:
        "Dibuja tu firma a mano, escríbela con tipografía caligráfica o sube un PNG transparente y colócala en cualquier página de tu PDF sin subirlo a la nube.",
      faqs: [
        {
          q: "¿Mi firma y mi documento firmado se guardan en algún servidor?",
          a: "Nunca. Tu firma se estampa directamente dentro de tu navegador y el PDF final se descarga en tu dispositivo sin pasar por servidores.",
        },
        {
          q: "¿Puedo firmar varias páginas del mismo PDF?",
          a: "Sí. Puedes colocar y redimensionar tu firma visualmente en una o varias páginas antes de descargar el documento.",
        },
      ],
    },
    en: {
      shortLabel: "Sign PDF",
      title: "Sign PDF Free & Private in Browser — PDFNauta by JoApps",
      description:
        "Draw your signature, type it in calligraphic style, or upload a transparent PNG and place it anywhere on your PDF with zero cloud uploads.",
      faqs: [
        {
          q: "Is my signature or signed PDF stored on any server?",
          a: "Never. Signing happens 100% locally in your browser and the signed document downloads directly to your device.",
        },
        {
          q: "Can I add my signature to multiple pages?",
          a: "Yes. Place, move, and resize your signature across any pages you need before saving.",
        },
      ],
    },
  },
  {
    id: "marca-agua-numeracion",
    esSlug: "marca-agua-numeracion",
    enSlug: "watermark-page-numbers",
    esPath: "/herramientas/marca-agua-numeracion",
    enPath: "/en/tools/watermark-page-numbers",
    es: {
      shortLabel: "Marca de Agua y Números",
      title: "Añadir Marca de Agua y Numeración a PDF Gratis — PDFNauta",
      description:
        "Agrega marcas de agua personalizadas o numeración de páginas (Página X de Y) con control de opacidad, rotación, color y posición 100% local.",
      faqs: [
        {
          q: "¿Puedo numerar páginas con el formato Página X de Y?",
          a: "Sí. Puedes elegir el formato, posición (superior o inferior, izquierda, centro o derecha) y tamaño de fuente con vista previa en tiempo real.",
        },
        {
          q: "¿Se puede ajustar la transparencia de la marca de agua?",
          a: "Sí. Controla la opacidad, ángulo de rotación, color y tamaño del texto antes de aplicar la marca a tu PDF.",
        },
      ],
    },
    en: {
      shortLabel: "Watermark & Numbers",
      title: "Add Watermark & Page Numbers to PDF Free — PDFNauta",
      description:
        "Stamp custom text watermarks or page numbering (Page X of Y) with full opacity, angle, color, and position controls 100% in your browser.",
      faqs: [
        {
          q: "Can I add Page X of Y numbering to my PDF?",
          a: "Yes. Pick numbering format, alignment, margin, and font size with instant live preview.",
        },
        {
          q: "Can I customize watermark transparency and rotation?",
          a: "Yes. Fine-tune opacity, rotation angle, color, and text size locally before saving.",
        },
      ],
    },
  },
  {
    id: "proteger-desbloquear",
    esSlug: "proteger-desbloquear",
    enSlug: "protect-unlock-pdf",
    esPath: "/herramientas/proteger-desbloquear",
    enPath: "/en/tools/protect-unlock-pdf",
    es: {
      shortLabel: "Proteger / Desbloquear",
      title: "Proteger PDF con Contraseña o Desbloquear PDF Gratis — PDFNauta",
      description:
        "Cifra tus PDF con contraseña para proteger su acceso o quita la clave de tus propios documentos 100% localmente sin enviar contraseñas a servidores.",
      faqs: [
        {
          q: "¿Es seguro poner o quitar contraseñas de PDF en PDFNauta?",
          a: "Totalmente. Tanto el archivo como la contraseña se procesan 100% dentro de tu navegador y nunca viajan por internet.",
        },
        {
          q: "¿Necesito conocer la contraseña actual para desbloquear un PDF?",
          a: "Sí. Para quitar la contraseña de un PDF protegido por clave de apertura debes ingresar tu contraseña actual para generar una copia desbloqueada.",
        },
      ],
    },
    en: {
      shortLabel: "Protect / Unlock PDF",
      title: "Password Protect or Unlock PDF Free & Private — PDFNauta",
      description:
        "Encrypt PDFs with a password or remove passwords from your own PDF documents 100% locally without ever transmitting passwords over the network.",
      faqs: [
        {
          q: "Is it safe to enter my PDF password in PDFNauta?",
          a: "Yes. Encryption and decryption run 100% inside your browser; neither your PDF nor your password is ever sent to a server.",
        },
        {
          q: "Do I need the existing password to unlock a PDF?",
          a: "Yes. Enter your current opening password to create a clean unlocked copy of your own document.",
        },
      ],
    },
  },
  {
    id: "pdf-a-word",
    esSlug: "pdf-a-word",
    enSlug: "pdf-to-word",
    esPath: "/herramientas/pdf-a-word",
    enPath: "/en/tools/pdf-to-word",
    es: {
      shortLabel: "PDF a Word (.docx)",
      title: "Convertir PDF a Word (.docx) Gratis con OCR Local — PDFNauta",
      description:
        "Convierte PDFs digitales o escaneados/fotos a Word (.docx) editable con OCR automático y reconstrucción de tablas 100% en tu navegador.",
      faqs: [
        {
          q: "¿Cómo funciona el OCR para PDFs escaneados a Word?",
          a: "PDFNauta clasifica cada página automáticamente: si es un escaneo o foto, ejecuta Tesseract.js localmente en tu dispositivo para reconocer el texto y generar un .docx editable.",
        },
        {
          q: "¿Mantiene títulos, párrafos y tablas al pasar de PDF a Word?",
          a: "Sí. El motor analiza la geometría del documento para reconstruir encabezados, listas, imágenes embebidas y tablas editables en Word.",
        },
      ],
    },
    en: {
      shortLabel: "PDF to Word (.docx)",
      title: "Convert PDF to Word (.docx) Free with Local OCR — PDFNauta",
      description:
        "Turn native or scanned PDFs into editable Word (.docx) files with automatic browser OCR and table reconstruction — 100% free and private.",
      faqs: [
        {
          q: "How does OCR work for scanned PDFs?",
          a: "PDFNauta classifies each page automatically and runs local Tesseract.js OCR on scanned pages or photos directly inside your browser.",
        },
        {
          q: "Does it preserve headings, images, and tables?",
          a: "Yes. Our layout engine reconstructs headings, paragraphs, embedded images, and editable Word tables locally.",
        },
      ],
    },
  },
  {
    id: "pdf-to-excel",
    esSlug: "pdf-to-excel",
    enSlug: "pdf-to-excel",
    esPath: "/herramientas/pdf-to-excel",
    enPath: "/en/tools/pdf-to-excel",
    es: {
      shortLabel: "PDF a Excel (.xlsx)",
      title: "Convertir PDF a Excel (.xlsx) Gratis y Extraer Tablas — PDFNauta",
      description:
        "Extrae tablas de tus documentos PDF con vista previa inmediata y descárgalas en Excel (.xlsx) listas para editar 100% en tu navegador.",
      faqs: [
        {
          q: "¿Puedo ver la tabla antes de descargar el archivo Excel?",
          a: "Sí. PDFNauta muestra una vista previa inmediata de las columnas y filas detectadas antes de exportar tu archivo .xlsx.",
        },
        {
          q: "¿Reconoce números, fechas e importes correctamente en Excel?",
          a: "Sí. El motor analiza líneas vectoriales y columnas de texto para preservar valores numéricos, decimales y estructura de tabla en Excel.",
        },
      ],
    },
    en: {
      shortLabel: "PDF to Excel (.xlsx)",
      title: "Convert PDF to Excel (.xlsx) & Extract Tables Free — PDFNauta",
      description:
        "Extract structured tables from PDFs with instant preview and download clean editable Excel (.xlsx) spreadsheets 100% locally in your browser.",
      faqs: [
        {
          q: "Can I preview the extracted table before downloading Excel?",
          a: "Yes. PDFNauta renders an instant table preview so you can verify rows and columns before downloading the .xlsx file.",
        },
        {
          q: "Does it keep numbers and columns properly formatted?",
          a: "Yes. Vector-line and column detection preserve numeric values, currencies, and cell alignment in Excel.",
        },
      ],
    },
  },
  {
    id: "comprimir-pdf",
    esSlug: "comprimir-pdf",
    enSlug: "compress-pdf",
    esPath: "/herramientas/comprimir-pdf",
    enPath: "/en/tools/compress-pdf",
    es: {
      shortLabel: "Comprimir PDF",
      title: "Comprimir PDF Gratis y Reducir Peso 100% Local — PDFNauta",
      description:
        "Reduce el tamaño de tus archivos PDF eligiendo entre 3 niveles de compresión (Extrema, Recomendada, Baja) con porcentaje de ahorro al instante.",
      faqs: [
        {
          q: "¿Qué nivel de compresión conviene elegir?",
          a: "Recomendada logra el mejor equilibrio entre peso reducido y buena legibilidad para enviar por correo o WhatsApp; Extrema maximiza el ahorro para archivos muy pesados.",
        },
        {
          q: "¿Se ve cuánto peso se ahorró antes o al descargar?",
          a: "Sí. PDFNauta muestra el peso original, el peso final y el porcentaje exacto ahorrado en tu navegador.",
        },
      ],
    },
    en: {
      shortLabel: "Compress PDF",
      title: "Compress PDF & Reduce File Size Free in Browser — PDFNauta",
      description:
        "Shrink PDF file size locally with 3 compression levels (Extreme, Recommended, Low) and see exact megabytes saved — zero cloud uploads.",
      faqs: [
        {
          q: "Which PDF compression level should I pick?",
          a: "Recommended offers the best balance of crisp readability and smaller size for email or chat; Extreme maximizes size reduction for heavy scans.",
        },
        {
          q: "Will I see how much size was saved?",
          a: "Yes. PDFNauta displays original size, compressed size, and exact savings percentage immediately.",
        },
      ],
    },
  },
  {
    id: "modificar-pdf",
    esSlug: "modificar-pdf",
    enSlug: "edit-pdf",
    esPath: "/herramientas/modificar-pdf",
    enPath: "/en/tools/edit-pdf",
    es: {
      shortLabel: "Modificar PDF",
      title: "Editar y Modificar Texto de PDF Gratis 100% Local — PDFNauta",
      description:
        "Edita palabras, títulos, importes o fechas directamente sobre tu PDF original respetando tipografía, colores y diseño sin subir archivos.",
      faqs: [
        {
          q: "¿Cómo editar una palabra o fecha dentro de un PDF sin perder el diseño?",
          a: "Abre tu PDF en el Modificador de PDF, haz clic sobre el texto que querés corregir o usá Buscar y Reemplazar, y descargá el PDF actualizado conservando colores y maquetación.",
        },
        {
          q: "¿Agrega alguna marca de agua al editar mi PDF?",
          a: "No. Tu PDF editado se descarga limpio y sin marcas de agua, 100% gratis y procesado en tu navegador.",
        },
      ],
    },
    en: {
      shortLabel: "Edit PDF",
      title: "Edit PDF Text Free & Private in Browser — PDFNauta by JoApps",
      description:
        "Edit words, headings, prices, or dates directly on your original PDF while keeping fonts, colors, and layout intact — 100% local and watermark-free.",
      faqs: [
        {
          q: "How do I edit text inside a PDF without breaking the layout?",
          a: "Open your file in the PDF Editor, click directly on any text or use Search & Replace, and download the updated PDF preserving original typography and colors.",
        },
        {
          q: "Does editing a PDF add any watermark?",
          a: "Never. Your edited PDF downloads completely clean, free, and 100% locally processed.",
        },
      ],
    },
  },
];

export function getToolSeoByEsSlug(esSlug: string): PdfSeoEntry | undefined {
  return TOOL_SEO_LIST.find((t) => t.esSlug === esSlug);
}

export function getToolSeoByEnSlug(enSlug: string): PdfSeoEntry | undefined {
  return TOOL_SEO_LIST.find((t) => t.enSlug === enSlug);
}

export function getLocalizedToolHref(esSlug: string, lang: SeoLang): string {
  const entry = getToolSeoByEsSlug(esSlug);
  if (!entry) return lang === "en" ? "/en" : "/";
  return lang === "en" ? entry.enPath : entry.esPath;
}

export function getLocalizedPathForLanguage(
  pathname: string,
  targetLang: SeoLang
): string {
  const clean = pathname === "/" ? "/" : pathname.replace(/\/+$/, "");

  if (clean === "/" || clean === "/en") {
    return targetLang === "en" ? "/en" : "/";
  }

  const esMatch = clean.match(/^\/herramientas\/([^/]+)$/);
  if (esMatch) {
    const entry = getToolSeoByEsSlug(esMatch[1]);
    if (entry) return targetLang === "en" ? entry.enPath : entry.esPath;
  }

  const enMatch = clean.match(/^\/en\/tools\/([^/]+)$/);
  if (enMatch) {
    const entry = getToolSeoByEnSlug(enMatch[1]);
    if (entry) return targetLang === "en" ? entry.enPath : entry.esPath;
  }

  return targetLang === "en" ? "/en" : "/";
}

export function fullUrl(routePath: string): string {
  return routePath === "/" ? SITE_URL : `${SITE_URL}${routePath}`;
}

export function buildPageMetadata(entry: PdfSeoEntry, lang: SeoLang): Metadata {
  const copy = entry[lang];
  const canonicalUrl = fullUrl(lang === "en" ? entry.enPath : entry.esPath);
  const esUrl = fullUrl(entry.esPath);
  const enUrl = fullUrl(entry.enPath);
  const ogImage = `${SITE_URL}/og-cover.png`;

  return {
    title: copy.title,
    description: copy.description,
    robots: {
      index: true,
      follow: true,
    },
    alternates: {
      canonical: canonicalUrl,
      languages: {
        es: esUrl,
        en: enUrl,
        "x-default": esUrl,
      },
    },
    openGraph: {
      type: "website",
      siteName: "PDFNauta by JoApps",
      title: copy.title,
      description: copy.description,
      url: canonicalUrl,
      locale: lang === "es" ? "es_AR" : "en_US",
      images: [
        {
          url: ogImage,
          width: 1200,
          height: 630,
          alt: copy.title,
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: copy.title,
      description: copy.description,
      images: [ogImage],
    },
  };
}

export function buildPageJsonLd(entry: PdfSeoEntry, lang: SeoLang) {
  const copy = entry[lang];
  const canonicalUrl = fullUrl(lang === "en" ? entry.enPath : entry.esPath);

  return [
    {
      "@context": "https://schema.org",
      "@type": "WebApplication",
      name: "PDFNauta by JoApps",
      url: canonicalUrl,
      description: copy.description,
      applicationCategory: "ProductivityApplication",
      operatingSystem: "Any (Web Browser)",
      inLanguage: lang,
      offers: {
        "@type": "Offer",
        price: "0",
        priceCurrency: "USD",
      },
      publisher: {
        "@type": "Organization",
        name: "JoApps",
        url: "https://joapps.com.ar",
      },
    },
    ...(copy.faqs.length > 0
      ? [
          {
            "@context": "https://schema.org",
            "@type": "FAQPage",
            mainEntity: copy.faqs.map((faq) => ({
              "@type": "Question",
              name: faq.q,
              acceptedAnswer: {
                "@type": "Answer",
                text: faq.a,
              },
            })),
          },
        ]
      : []),
  ];
}
