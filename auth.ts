import NextAuth from "next-auth";
import GitHub from "next-auth/providers/github";

declare module "next-auth" {
  interface Session { ownerId?: string }
}

export const { auth, handlers, signIn, signOut } = NextAuth({
  providers: [GitHub],
  session: { strategy: "jwt" },
  callbacks: {
    signIn({ account }) {
      return Boolean(account?.providerAccountId && account.providerAccountId === process.env.OWNER_GITHUB_ID);
    },
    jwt({ token, account }) {
      if (account) token.ownerId = account.providerAccountId;
      return token;
    },
    session({ session, token }) {
      if (typeof token.ownerId === "string" && token.ownerId === process.env.OWNER_GITHUB_ID) session.ownerId = token.ownerId;
      return session;
    },
  },
});
