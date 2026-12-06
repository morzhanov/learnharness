/**
 * Two-finger pinch for the maps that zoom on the wheel (Noema fork,
 * 2026-12-06): the plan map and the session plan overlay. A phone has no
 * wheel, and their viewports are `touch-none`, so without this a pinch did
 * nothing at all. The tracker only measures; each map applies the factor
 * through its own zoom function, the same one its wheel uses.
 */
export interface PinchStep {
	/** The change in finger distance since the last step (>1 spreads). */
	factor: number;
	/** The midpoint between the fingers, in client coordinates. */
	x: number;
	y: number;
}

export class PinchTracker {
	private readonly points = new Map<number, { x: number; y: number }>();
	private last = 0;

	/** A touch went down. True once two are down: the caller stops panning. */
	down(e: { pointerId: number; pointerType: string; clientX: number; clientY: number }): boolean {
		if (e.pointerType !== "touch") return false;
		this.points.set(e.pointerId, { x: e.clientX, y: e.clientY });
		this.last = this.distance();
		return this.active;
	}

	/** A pointer moved: the step to apply while two fingers are down, else null. */
	move(e: { pointerId: number; clientX: number; clientY: number }): PinchStep | null {
		if (!this.points.has(e.pointerId)) return null;
		this.points.set(e.pointerId, { x: e.clientX, y: e.clientY });
		if (!this.active) return null;
		const distance = this.distance();
		const last = this.last;
		this.last = distance;
		const pair = this.pair();
		if (!last || !distance || !pair) return null;
		const [a, b] = pair;
		return { factor: distance / last, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
	}

	/** A pointer lifted or was cancelled. */
	up(e: { pointerId: number }): void {
		this.points.delete(e.pointerId);
		this.last = this.distance();
	}

	/** Two or more fingers are down. */
	get active(): boolean {
		return this.points.size >= 2;
	}

	/** The first two fingers down, if two are. */
	private pair(): [{ x: number; y: number }, { x: number; y: number }] | null {
		const [a, b] = [...this.points.values()];
		return a && b ? [a, b] : null;
	}

	private distance(): number {
		const pair = this.pair();
		return pair ? Math.hypot(pair[0].x - pair[1].x, pair[0].y - pair[1].y) : 0;
	}
}
