import type { Metadata } from "next";
import { Poppins } from "next/font/google";
import "./globals.css";

// Downloaded at build time and served from this app, with a system font while it loads.
const poppins = Poppins({ subsets: ["latin"], weight: ["400", "500", "600", "700"], display: "swap", variable: "--font-poppins" });

export const metadata: Metadata = {
  title: "Scheduler | Growmusicians",
  description: "Plan and review your SoundCloud reposts."
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en" className={poppins.variable}><body>{children}</body></html>;
}
