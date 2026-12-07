import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PDF_TOOLS } from "@/lib/tools";
import {
  buildPageJsonLd,
  buildPageMetadata,
  getToolSeoByEsSlug,
} from "@/lib/seo";
import { JsonLd } from "@/components/json-ld";
import { ToolPageClient } from "./tool-page-client";

export const dynamicParams = false;

export function generateStaticParams() {
  return PDF_TOOLS.map((tool) => ({ slug: tool.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const seo = getToolSeoByEsSlug(slug);
  if (!seo) return {};
  return buildPageMetadata(seo, "es");
}

export default async function ToolPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const seo = getToolSeoByEsSlug(slug);
  if (!seo) {
    notFound();
  }
  return (
    <>
      <JsonLd data={buildPageJsonLd(seo, "es")} />
      <ToolPageClient slug={slug} />
    </>
  );
}
