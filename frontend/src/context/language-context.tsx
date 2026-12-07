"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import es from "@/locales/es.json";
import en from "@/locales/en.json";
import { getLocalizedPathForLanguage } from "@/lib/seo";

export type Language = "es" | "en";
export type Translations = typeof es;

const STORAGE_KEY = "pdfnauta-lang";

const DICTIONARIES: Record<Language, Translations> = {
  es,
  en,
};

interface LanguageContextValue {
  language: Language;
  setLanguage: (lang: Language) => void;
  t: Translations;
}

const LanguageContext = React.createContext<LanguageContextValue | undefined>(
  undefined
);

function detectLangFromPathname(pathname: string | null): Language {
  if (pathname && (pathname === "/en" || pathname.startsWith("/en/"))) {
    return "en";
  }
  return "es";
}

export function LanguageProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const pathLang = detectLangFromPathname(pathname);
  const [language, setLanguageState] = React.useState<Language>(pathLang);

  React.useEffect(() => {
    setLanguageState(pathLang);
    if (typeof document !== "undefined") {
      document.documentElement.lang = pathLang;
    }
    try {
      window.localStorage.setItem(STORAGE_KEY, pathLang);
    } catch {
      // ignore storage errors
    }
  }, [pathLang]);

  const setLanguage = React.useCallback(
    (next: Language) => {
      setLanguageState(next);
      if (typeof document !== "undefined") {
        document.documentElement.lang = next;
      }
      try {
        window.localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // ignore storage errors
      }
      if (pathname) {
        const nextPath = getLocalizedPathForLanguage(pathname, next);
        if (nextPath !== pathname) {
          router.push(nextPath);
        }
      }
    },
    [pathname, router]
  );

  const value = React.useMemo<LanguageContextValue>(
    () => ({
      language,
      setLanguage,
      t: DICTIONARIES[language],
    }),
    [language, setLanguage]
  );

  return (
    <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>
  );
}

export function useLanguage(): LanguageContextValue {
  const ctx = React.useContext(LanguageContext);
  if (!ctx) {
    throw new Error("useLanguage must be used within LanguageProvider");
  }
  return ctx;
}
