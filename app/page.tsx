import { auth, signIn } from "../auth";
import Dashboard from "../components/dashboard";

export default async function Home() {
  if (process.env.APP_MODE !== "live") return <Dashboard />;
  const session = await auth();
  if (!session?.ownerId) {
    return <main className="login"><section className="panel standalone"><h1>Growmusicians Studio</h1><p>Sign in to your private SoundCloud scheduler.</p><form action={async () => { "use server"; await signIn("github", { redirectTo: "/" }); }}><button className="button primary">Sign in with GitHub</button></form></section></main>;
  }
  return <Dashboard live />;
}
