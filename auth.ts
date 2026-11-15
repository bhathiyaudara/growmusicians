import { AsyncLocalStorage } from "node:async_hooks";
import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";

declare module "next-auth" {
  interface Session { ownerId?: string }
}

// Only the server-side OAuth callback can provide an authenticated identity.
const soundCloudIdentity = new AsyncLocalStorage<{ id: string; name: string }>();

const { auth, handlers, signIn } = NextAuth({
  providers: [
    Credentials({
      id: "soundcloud",
      name: "SoundCloud",
      credentials: {},
      authorize: () => soundCloudIdentity.getStore() ?? null,
    }),
  ],
  pages: { signIn: "/" },
  session: { strategy: "jwt", maxAge: 365 * 24 * 60 * 60 },
  callbacks: {
    jwt({ token, account, user }) {
      if (account?.provider === "soundcloud" && user?.id) token.ownerId = user.id;
      return token;
    },
    session({ session, token }) {
      if (typeof token.ownerId === "string" && /^(?:soundcloud:users:\d+|user:[a-zA-Z0-9_-]+)$/.test(token.ownerId)) session.ownerId = token.ownerId;
      return session;
    },
  },
});

export { auth, handlers };

export function signInWithSoundCloud(id: string, name: string) {
  return soundCloudIdentity.run({ id, name }, () =>
    signIn("soundcloud", { redirectTo: "/", redirect: false }),
  );
}
