"use client";

import * as React from "react";
import Link from "next/link";
import { ChevronDown, HelpCircle, Link2 } from "lucide-react";
import { useLanguage } from "@/context/language-context";
import { HOME_SEO, TOOL_SEO_LIST, getToolSeoByEsSlug } from "@/lib/seo";

interface SeoFaqSectionProps {
  activeEsSlug?: string;
}

export function SeoFaqSection({ activeEsSlug }: SeoFaqSectionProps) {
  const { language } = useLanguage();
  const [openIndex, setOpenIndex] = React.useState<number | null>(0);

  const activeTool = activeEsSlug ? getToolSeoByEsSlug(activeEsSlug) : undefined;
  const faqs = activeTool
    ? [...activeTool[language].faqs, ...HOME_SEO[language].faqs.slice(0, 2)]
    : HOME_SEO[language].faqs;

  const matrixTitle =
    language === "en"
      ? "All 11 local PDF tools (direct access)"
      : "Las 11 herramientas PDF locales (acceso directo)";
  const matrixSub =
    language === "en"
      ? "Every tool runs 100% inside your browser with zero file uploads."
      : "Cada herramienta corre 100% en tu navegador sin subir tus archivos a servidores.";
  const faqHeading =
    language === "en" ? "Frequently asked questions" : "Preguntas frecuentes";

  return (
    <section className="mx-auto max-w-7xl px-4 pt-14 sm:px-6 lg:px-8">
      {/* Crawl-friendly Internal Link Matrix */}
      <div className="rounded-2xl border border-border bg-card/60 p-5 sm:p-6">
        <div className="flex items-center gap-2">
          <Link2 className="h-4 w-4 text-[#CA8A04] dark:text-[#FACC15]" />
          <h2 className="text-sm font-extrabold tracking-tight text-foreground sm:text-base">
            {matrixTitle}
          </h2>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">{matrixSub}</p>

        <nav aria-label={matrixTitle} className="mt-4 flex flex-wrap gap-2">
          {TOOL_SEO_LIST.map((tool) => {
            const href = language === "en" ? tool.enPath : tool.esPath;
            const isCurrent = tool.esSlug === activeEsSlug;
            return (
              <Link
                key={tool.id}
                href={href}
                className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition-all ${
                  isCurrent
                    ? "bg-[#FACC15] font-bold text-[#0A0A0A] shadow-sm shadow-[#FACC15]/20"
                    : "border border-border bg-background text-muted-foreground hover:border-[#FACC15]/60 hover:text-foreground"
                }`}
              >
                {tool[language].shortLabel}
              </Link>
            );
          })}
        </nav>
      </div>

      {/* Interactive FAQ Accordion */}
      {faqs.length > 0 && (
        <div className="mt-10">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#FACC15]/12 text-[#CA8A04] ring-1 ring-[#FACC15]/25 dark:text-[#FACC15]">
              <HelpCircle className="h-4 w-4" />
            </span>
            <h2 className="text-lg font-extrabold tracking-tight text-foreground sm:text-xl">
              {faqHeading}
            </h2>
          </div>

          <div className="mt-5 grid gap-3 md:grid-cols-2">
            {faqs.map((faq, idx) => {
              const isOpen = openIndex === idx;
              return (
                <div
                  key={`${activeEsSlug ?? "home"}-${idx}`}
                  className="rounded-2xl border border-border bg-card transition-colors hover:border-[#FACC15]/45"
                >
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setOpenIndex(isOpen ? null : idx)}
                    className="flex w-full items-center justify-between gap-3 px-5 py-4 text-left"
                  >
                    <span className="text-sm font-bold text-foreground">
                      {faq.q}
                    </span>
                    <ChevronDown
                      className={`h-4 w-4 shrink-0 text-[#CA8A04] transition-transform duration-200 dark:text-[#FACC15] ${
                        isOpen ? "rotate-180" : ""
                      }`}
                    />
                  </button>
                  {isOpen && (
                    <div className="border-t border-border/60 px-5 pb-4 pt-3 text-xs leading-relaxed text-muted-foreground sm:text-sm">
                      {faq.a}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
