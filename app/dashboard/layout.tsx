import { redirect } from "next/navigation";
import { DashboardProGate } from "@/components/dashboard-pro-gate";
import { DashboardShell } from "@/components/dashboard-shell";
import { DashboardLayoutChrome } from "@/components/dashboard-layout-chrome";
import { ProcessingBanner } from "@/components/processing-banner";
import { AppQuickNote } from "@/components/quick-note/app-quick-note";
import { FinAiChat } from "@/components/fin-ai/fin-ai-chat";
import { UpgradeRedirectGuard } from "@/components/upgrade-redirect-guard";
import { StatementViewerHost } from "@/components/statement-viewer-host";
import { resilientAuth } from "@/lib/auth-resilient";
import { DataCacheProvider } from "@/components/data-cache-provider";
import { WarningNotice } from "@/components/warning-notice";
import { EditionProvider } from "@/components/edition/provider";

const CLERK_CONFIGURED = !!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  if (!CLERK_CONFIGURED) {
    redirect("/unauth1");
  }
  const { userId } = await resilientAuth();
  if (!userId) {
    redirect("/unauth1");
  }

  return (
    <DataCacheProvider userId={userId}>
      <DashboardShell>
        <DashboardProGate />
        <UpgradeRedirectGuard />
        <AppQuickNote />
        <EditionProvider key={userId}>
          <DashboardLayoutChrome sessionActive>{children}</DashboardLayoutChrome>
        </EditionProvider>
        <ProcessingBanner />
        <WarningNotice />
        <StatementViewerHost />
        <FinAiChat />
      </DashboardShell>
    </DataCacheProvider>
  );
}
