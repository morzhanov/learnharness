/**
 * LhMark — the app mark, inlined as JSX so it rides along with the components
 * (no network fetch, recolorable, crisp at any size).
 *
 * This fork runs as Noema, so the mark is Noema's: an N drawn as a path
 * through four nodes of a knowledge graph (the same drawing as the browser
 * icon in the noema repository's assets/icons/icon.svg, without its tile).
 * The stroke is the strong line ink (white in dark, the foreground in light);
 * the nodes keep their violet and are cut out of the line by a ring in the
 * background color. The viewBox is cropped to the drawing: sizing and padding
 * are the consumer's job.
 *
 * Replaces the "LH" wordmark text in the sidebar band (also the traffic-light
 * gutter's resident in the merged desktop chrome).
 */
export function LhMark({ className = "" }: { className?: string }) {
	return (
		<svg viewBox="90 90 332 332" className={className} aria-hidden="true">
			<path
				d="M152 368 V144 L360 368 V144"
				style={{ fill: "none", stroke: "var(--lh-line-strong)", strokeWidth: 36, strokeLinecap: "round", strokeLinejoin: "round" }}
			/>
			<g style={{ fill: "#a371f7", stroke: "var(--background)", strokeWidth: 14 }}>
				<circle cx="152" cy="368" r="44" />
				<circle cx="152" cy="144" r="44" />
				<circle cx="360" cy="368" r="44" />
				<circle cx="360" cy="144" r="44" />
			</g>
		</svg>
	);
}
