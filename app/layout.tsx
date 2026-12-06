import type { Metadata, Viewport } from "next";
import { JetBrains_Mono, Source_Sans_3 } from "next/font/google";
import { connection } from "next/server";
import "katex/dist/katex.min.css";
import "./globals.css";
import { AppShell, SidebarProvider } from "@/components/sidebar";
import { ActivityProvider } from "@/components/activity-dock";
import { ServerEventsProvider } from "@/components/server-events";
import { AppearanceProvider } from "@/components/settings/appearance";
import UpdateBanner from "@/components/update-banner";
import { PluginsProvider } from "@/components/plugins";
import { readThemeBoot } from "@/src/server";

// Chrome = JetBrains Mono, teaching prose = Source Sans 3, titles = CMU
// Serif (the bundled lh-cmu @font-face in globals.css — no CDN).
const ui = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains" });
const prose = Source_Sans_3({ subsets: ["latin"], variable: "--font-sans3" });

export const metadata: Metadata = {
	title: "Noema",
	description: "A personal learning system: curricula, teaching, practice, and a knowledge graph of what you know.",
	// Installable on a phone's home screen (Noema fork, 2026-12-06). The
	// manifest and icons are Noema's: Caddy serves them beside the engine
	// from the noema repo's assets/icons (lab's `icons`).
	manifest: "/manifest.webmanifest",
	appleWebApp: { capable: true, title: "Noema", statusBarStyle: "black-translucent" },
	icons: { apple: "/apple-touch-icon.png" },
	// Next writes only the unprefixed capable tag; iOS before 16.4 reads this one.
	other: { "apple-mobile-web-app-capable": "yes" },
};

/** viewport-fit=cover: the installed app draws under the status bar and
 *  around the home indicator, and the frame's lh-safe-* padding keeps the
 *  content clear of them. The browser's own bars take the active theme's
 *  background. */
export async function generateViewport(): Promise<Viewport> {
	await connection();
	return {
		width: "device-width",
		initialScale: 1,
		viewportFit: "cover",
		themeColor: readThemeBoot().vars["--background"],
	};
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
	// The theme is server-rendered — its class AND its color variables —
	// so no first frame ever shows the wrong theme. connection(): the
	// record and the theme files are per-machine disk state — without it a
	// prerendered route (settings) would bake the BUILD machine's record.
	await connection();
	const { appearance, theme, vars } = readThemeBoot();
	return (
		<html
			lang="en"
			className={`${theme.mode} ${ui.variable} ${prose.variable}`}
			style={vars as React.CSSProperties}
			suppressHydrationWarning
		>
			<body className="min-h-dvh antialiased">
			{/* The notification channel rides OUTSIDE everything: sidebar, dock,
				 and pages all subscribe as the polls retire (push S3, 2026-10-02). */}
			<ServerEventsProvider>
				<PluginsProvider>
					<AppearanceProvider initialAppearance={appearance} initialTheme={theme}>
						<SidebarProvider>
							<ActivityProvider>
								<AppShell>{children}</AppShell>
							</ActivityProvider>
						</SidebarProvider>
					</AppearanceProvider>
				</PluginsProvider>
			</ServerEventsProvider>
			{/* Auto-update banner (Wave C): fixed card, Electron-only pushes. */}
			<UpdateBanner />
		</body>
		</html>
	);
}
