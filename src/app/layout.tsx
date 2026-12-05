import type { Metadata, Viewport } from "next";
import "./globals.css";
import { Shell } from "@/components/nav";

export const metadata: Metadata = {
  title: "AdPipe Bench",
  description: "Benchmark OpenAI, Claude and Gemini across every stage of an AI ad-creation pipeline. Human judges only.",
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#0a0b0f" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="font-sans antialiased">
        <Shell>{children}</Shell>
      </body>
    </html>
  );
}
