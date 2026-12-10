import { PluginViewScreen } from "@/components/plugin-view";

/** A view owns the address below its own: whatever follows the view id is the
 * view's to read and to write (history.pushState), and opens the same view. */
export default async function PluginPage({ params }: { params: Promise<{ pluginId: string; viewId: string }> }) {
	const { pluginId, viewId } = await params;
	return <PluginViewScreen pluginId={pluginId} viewId={viewId} />;
}
