"use client";

import * as React from "react";
import Link from "next/link";
import { useTheme } from "next-themes";
import { Moon, Sun, Compass, Sparkles, Info, X, Menu } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LanguageToggle } from "@/components/language-toggle";
import { SupportPill } from "@/components/support-prompt";
import { useLanguage } from "@/context/language-context";
import { APP_VERSION } from "@/config/version";

export function Navbar() {
  const { resolvedTheme, setTheme } = useTheme();
  const { language, t } = useLanguage();
  const [mounted, setMounted] = React.useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = React.useState(false);

  const homeHref = language === "en" ? "/en" : "/";
  const joappsHref =
    language === "en" ? "https://joapps.com.ar/en" : "https://joapps.com.ar";

  React.useEffect(() => setMounted(true), []);

  const isDark = !mounted || resolvedTheme === "dark";

  return (
    <header className="sticky top-0 z-40 w-full border-b border-border/80 bg-background/85 backdrop-blur-md">
      <div className="mx-auto grid min-h-16 max-w-7xl grid-cols-[auto_1fr_auto] items-center gap-2 px-3 py-2 sm:gap-4 sm:px-6 md:grid-cols-[1fr_auto_1fr] lg:px-8">
        {/* Left: Clickable JoApps PNG logo -> joapps.com.ar */}
        <div className="justify-self-start">
          <a
            href={joappsHref}
            title={language === "en" ? "Back to JoApps" : "Volver a JoApps"}
            aria-label={language === "en" ? "Back to JoApps" : "Volver a JoApps"}
            className="group relative inline-flex shrink-0 items-center rounded-lg bg-zinc-950 px-2 py-1 transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FACC15] dark:bg-transparent dark:p-0"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/joapps-logo.png"
              alt="JoApps"
              width={1024}
              height={266}
              className="h-6 w-auto object-contain sm:h-8 md:h-9"
            />
            <span className="pointer-events-none absolute left-0 top-full z-50 mt-2 hidden whitespace-nowrap rounded-lg border border-border bg-card px-2.5 py-1 text-[11px] font-semibold text-foreground opacity-0 shadow-lg transition-opacity duration-150 group-hover:opacity-100 md:block">
              {language === "en" ? "Back to JoApps" : "Volver a JoApps"}
            </span>
          </a>
        </div>

        {/* Center: PDFNauta logo + V1.0 + by JoApps + subtitle */}
        <Link
          href={homeHref}
          onClick={() => setMobileMenuOpen(false)}
          className="group flex min-w-0 items-center justify-center gap-2 justify-self-center text-center focus:outline-none sm:gap-3"
        >
          <div className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#FACC15] text-[#0A0A0A] shadow-md shadow-[#FACC15]/20 transition-transform duration-200 group-hover:scale-105 sm:h-10 sm:w-10">
            <Compass className="h-4 w-4 stroke-[2.4] sm:h-5 sm:w-5" />
          </div>
          <div className="flex min-w-0 flex-col items-center leading-none">
            <div className="flex flex-wrap items-center justify-center gap-1 sm:gap-1.5">
              <span className="text-base font-extrabold tracking-tight text-foreground sm:text-xl">
                PDF<span className="text-[#EAB308] dark:text-[#FACC15]">Nauta</span>
              </span>
              <Badge variant="local" className="px-2 py-0.5 text-[10px] sm:px-2.5 sm:text-[11px]">
                {APP_VERSION}
              </Badge>
              <span className="hidden text-xs font-semibold text-muted-foreground sm:inline">
                by <span className="text-foreground">JoApps</span>
              </span>
            </div>
            <span className="mt-0.5 text-[10px] font-semibold text-muted-foreground sm:hidden">
              by <span className="text-foreground">JoApps</span>
            </span>
            <span className="mt-0.5 hidden text-[11px] text-muted-foreground sm:block">
              {t.navbar.tagline}
            </span>
          </div>
        </Link>

        {/* Right: Desktop controls */}
        <div className="hidden items-center gap-2.5 justify-self-end md:flex lg:gap-3">
          <Badge variant="beta" className="hidden whitespace-nowrap py-1 text-xs 2xl:inline-flex">
            <Sparkles className="h-3.5 w-3.5 shrink-0" />
            <span>{t.navbar.betaFull}</span>
          </Badge>

          <SupportPill lang={language} appName="PDFNauta" />

          <LanguageToggle />

          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={() => setTheme(isDark ? "light" : "dark")}
            aria-label={isDark ? t.navbar.switchToLight : t.navbar.switchToDark}
            title={isDark ? t.navbar.switchToLight : t.navbar.switchToDark}
            className="rounded-xl border-border/90"
          >
            {isDark ? (
              <Sun className="h-4 w-4 text-[#FACC15]" />
            ) : (
              <Moon className="h-4 w-4 text-zinc-700" />
            )}
          </Button>
        </div>

        {/* Right: Mobile compact menu button */}
        <div className="flex items-center justify-self-end md:hidden">
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={() => setMobileMenuOpen((v) => !v)}
            aria-expanded={mobileMenuOpen}
            aria-label={mobileMenuOpen ? t.navbar.closeMenuAria : t.navbar.menuAria}
            className="rounded-xl border-border/90"
          >
            {mobileMenuOpen ? (
              <X className="h-4 w-4" />
            ) : (
              <Menu className="h-4 w-4" />
            )}
          </Button>
        </div>
      </div>

      {/* Slim mobile bar with Donate */}
      <div className="flex items-center justify-between gap-2 border-t border-border/70 px-3 py-1.5 md:hidden">
        <span className="truncate text-[11px] font-medium text-muted-foreground">
          {language === "en" ? "100% free · No sign-up" : "100% gratis · Sin registro"}
        </span>
        <SupportPill lang={language} appName="PDFNauta" placement="mobile_header_pill" />
      </div>

      {/* Mobile collapsible dropdown menu */}
      {mobileMenuOpen && (
        <div className="border-t border-border/80 bg-background/95 px-4 py-4 backdrop-blur-md md:hidden">
          <div className="mx-auto flex max-w-7xl flex-col gap-3">
            <div className="flex items-center justify-between gap-2 px-1">
              <span className="text-[11px] text-muted-foreground">
                {t.navbar.tagline}
              </span>
              <Badge variant="beta" className="shrink-0 py-1 text-[11px]">
                <Sparkles className="h-3 w-3 shrink-0" />
                <span>{t.navbar.betaShort}</span>
              </Badge>
            </div>

            <Link
              href={homeHref}
              onClick={() => setMobileMenuOpen(false)}
              className="rounded-xl px-3 py-2 text-sm font-semibold text-foreground transition-colors hover:bg-secondary"
            >
              {t.navbar.allToolsLink}
            </Link>

            <SupportPill
              lang={language}
              appName="PDFNauta"
              variant="mobile"
              placement="mobile_menu_pill"
              onAfterClick={() => setMobileMenuOpen(false)}
            />

            <div className="flex items-center justify-between rounded-xl border border-border/70 bg-card/60 px-3 py-2.5">
              <span className="text-xs font-medium text-muted-foreground">
                {t.navbar.languageLabel}
              </span>
              <LanguageToggle />
            </div>

            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setTheme(isDark ? "light" : "dark");
                setMobileMenuOpen(false);
              }}
              className="w-full justify-center rounded-xl border-border/90"
            >
              {isDark ? (
                <>
                  <Sun className="h-4 w-4 text-[#FACC15]" />
                  {t.navbar.switchToLight}
                </>
              ) : (
                <>
                  <Moon className="h-4 w-4 text-zinc-700" />
                  {t.navbar.switchToDark}
                </>
              )}
            </Button>
          </div>
        </div>
      )}
    </header>
  );
}

export function BetaNoticeBanner() {
  const { t } = useLanguage();
  const [dismissed, setDismissed] = React.useState(false);

  if (dismissed) return null;

  return (
    <div className="border-b border-[#FACC15]/20 bg-[#FACC15]/[0.07] dark:bg-[#FACC15]/[0.05]">
      <div className="mx-auto flex max-w-7xl items-start justify-between gap-3 px-4 py-2.5 text-xs text-foreground/90 sm:items-center sm:px-6 lg:px-8">
        <div className="flex items-start gap-2.5 sm:items-center">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#CA8A04] dark:text-[#FACC15] sm:mt-0" />
          <p className="leading-relaxed">
            <strong className="font-semibold text-foreground">
              {t.betaBanner.title}
            </strong>{" "}
            {t.betaBanner.beforeLocal}{" "}
            <span className="font-medium text-emerald-700 dark:text-emerald-400">
              {t.betaBanner.localHighlight}
            </span>{" "}
            {t.betaBanner.middle}{" "}
            <strong className="font-semibold">{t.betaBanner.limit}</strong>{" "}
            {t.betaBanner.after}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label={t.betaBanner.dismissAria}
          className="rounded-lg p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
