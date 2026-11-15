import { notFound } from "next/navigation";
import { auth } from "../../auth";
import Dashboard, { type View } from "../../components/dashboard";
import LoginForm from "../../components/login-form";

const sectionToView: Record<string, View> = {
  schedule: "Create schedule",
  calendar: "Calendar",
  campaigns: "Campaign results",
  "campaign-results": "Campaign results",
  "action-log": "Action log",
  accounts: "Accounts",
  settings: "Account settings",
  "super-admin": "Super admin",
  admin: "Super admin",
};

export default async function SectionPage({
  params,
  searchParams,
}: {
  params: Promise<{ section: string }>;
  searchParams: Promise<{ oauth?: string }>;
}) {
  const { section } = await params;
  const initialView = sectionToView[section.toLowerCase()];
  if (!initialView) notFound();

  if (process.env.APP_MODE !== "live") return <Dashboard initialView={initialView} />;
  const session = await auth();
  if (!session?.ownerId) {
    const { oauth } = await searchParams;
    return <LoginForm oauthError={oauth === "error"} />;
  }
  return <Dashboard live initialView={initialView} />;
}
