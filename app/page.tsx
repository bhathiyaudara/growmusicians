import { auth } from "../auth";
import Dashboard from "../components/dashboard";
import LoginForm from "../components/login-form";

export default async function Home({ searchParams }: { searchParams: Promise<{ oauth?: string }> }) {
  if (process.env.APP_MODE !== "live") return <Dashboard />;
  const session = await auth();
  if (!session?.ownerId) {
    const { oauth } = await searchParams;
    return <LoginForm oauthError={oauth === "error"} />;
  }
  return <Dashboard live />;
}
