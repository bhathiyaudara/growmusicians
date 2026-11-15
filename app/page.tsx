import { auth } from "../auth";
import Dashboard from "../components/dashboard";

export default async function Home({ searchParams }: { searchParams: Promise<{ oauth?: string }> }) {
  if (process.env.APP_MODE !== "live") return <Dashboard />;
  const session = await auth();
  if (!session?.ownerId) {
    const { oauth } = await searchParams;
    return <main className="login"><section className="panel standalone">
      <h1>Growmusicians Studio</h1>
      <p>Sign up or sign in with your SoundCloud account.</p>
      <div className="login-actions"><a className="button primary" href="/auth/soundcloud/connect?intent=signin">Continue with SoundCloud</a></div>
      {oauth === "error" && <p className="feedback" role="alert">SoundCloud sign-in could not be completed. Please try again.</p>}
    </section></main>;
  }
  return <Dashboard live />;
}
