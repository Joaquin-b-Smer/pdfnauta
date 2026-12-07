import type { Metadata } from "next";
import { notFound } from "next/navigation";
import {
  TOOL_SEO_LIST,
  buildPageJsonLd,
  buildPageMetadata,
  getToolSeoByEnSlug,
} from "@/lib/seo";
import { JsonLd } from "@/components/json-ld";
import { ToolPageClient } from "@/app/herramientas/[slug]/tool-page-client";

export const dynamicParams = false;

export function generateStaticParams() {
  return TOOL_SEO_LIST.map((tool) => ({ slug: tool.enSlug! }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const seo = getToolSeoByEnSlug(slug);
  if (!seo) return {};
  return buildPageMetadata(seo, "en");
}

export default async function EnglishToolPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const seo = getToolSeoByEnSlug(slug);
  if (!seo || !seo.esSlug) {
    notFound();
  }
  return (
    <>
      <JsonLd data={buildPageJsonLd(seo, "en")} />
      <ToolPageClient slug={seo.esSlug} />
    </>
  );
}
