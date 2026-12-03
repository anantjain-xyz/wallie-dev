import { notFound } from "next/navigation";

import { InsightsKitShowcase } from "@/components/insights/insights-kit-showcase";
import { isProductionDeploy } from "@/env/deploy";

import { ThemeSync } from "./theme-sync";

type InsightsKitPageProps = {
  searchParams: Promise<{ theme?: string }>;
};

export default async function InsightsKitPage({ searchParams }: InsightsKitPageProps) {
  if (isProductionDeploy()) notFound();

  const { theme } = await searchParams;

  return (
    <div className="min-h-screen bg-sheet">
      <ThemeSync theme={theme === "dark" ? "dark" : theme === "light" ? "light" : null} />
      <InsightsKitShowcase />
    </div>
  );
}
