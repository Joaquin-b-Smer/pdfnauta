import type { Metadata } from "next";
import { HomePageClient } from "@/components/home-page-client";
import { JsonLd } from "@/components/json-ld";
import { HOME_SEO, buildPageJsonLd, buildPageMetadata } from "@/lib/seo";

export const metadata: Metadata = buildPageMetadata(HOME_SEO, "en");

export default function EnglishHomePage() {
  return (
    <>
      <JsonLd data={buildPageJsonLd(HOME_SEO, "en")} />
      <HomePageClient />
    </>
  );
}
