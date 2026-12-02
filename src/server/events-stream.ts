/**
 * THE NOTIFICATION CHANNEL (push-architecture slice 1): GET /api/events is
 * an SSE response over the core event bus — one connection per open
 * window, held open until the view goes away, fed by every emitter
 * (turn lifecycle, job/chat stores, extraction registry).
 *
 * NOTIFY → FETCH (the architecture's whole trick): frames carry only the
 * event type + a tiny payload; consumers respond by fetching truth
 * (/api/chats/:id, /api/jobs, /api/activity). No payload versioning, no
 * replay protocol — a reconnect resyncs with one ordinary fetch per
 * consumer. This is a DESKTOP app talking to localhost: holding N≈1-3
 * connections costs one socket pair each and zero traffic while idle
 * (owner ruling 2026-10-02 — polling's cloud economics don't exist at
 * loopback; the poll lattice it left behind is what this replaces).
 *
 * Wire dialect mirrors the turn stream (pi/ui-stream.ts): text/event-stream,
 * no-cache/no-transform, X-Accel-Buffering off — plus a `: ping` comment
 * every 25s to keep any intermediary from idling the socket out (locally
 * unnecessary, harmless, and it makes dead-connection detection cheap).
 *
 * The DIFFERENCE from the turn stream is lifetime: a turn's stream ends at
 * settle ([DONE]); this channel ends when the CLIENT goes away — cancel()
 * is the only end, and it must leave the bus untouched for other windows.
 * The closure shape (teardown assigned in start, called in cancel) is the
 * ui-stream subscribe() pattern.
 *
 * THE ONE SERVER-SIDE END (2026-12-03): a stopping server. On SIGTERM/SIGINT
 * Next's `next start` closes its HTTP server and waits for every open
 * request; in production it never force-closes them. A window's channel
 * never ends by itself, so one open tab held a stop until the supervisor's
 * kill (systemd: 90 s, then SIGKILL, on every restart). The shutdown hook
 * (closeEventStreamsOnShutdown, installed from instrumentation.ts) ends
 * every open channel, so the graceful close finishes once real work does: a
 * turn's stream still ends at its own settle. The browser's EventSource
 * reconnects to the next server and resyncs with one fetch, as after any
 * dropped connection.
 */
import { subscribe, type ServerEvent } from "../core/events.ts";

interface LhChannelsGlobal {
	__lhEventChannels?: Set<() => void>;
	__lhEventChannelsShutdownHook?: true;
}

/** Every open window's "end it now", globalThis-backed like the bus: the
 *  route's bundle and instrumentation's must see one set. */
function channels(): Set<() => void> {
	const g = globalThis as typeof globalThis & LhChannelsGlobal;
	return (g.__lhEventChannels ??= new Set());
}

/** One window's subscription as an SSE Response. */
export function eventsResponse(): Response {
	const encoder = new TextEncoder();
	let teardown: (() => void) | undefined;
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			let closed = false;
			let heartbeat: ReturnType<typeof setInterval> | undefined;
			let unsubscribe: (() => void) | undefined;

			const stop = () => {
				if (closed) return;
				closed = true;
				channels().delete(end);
				unsubscribe?.();
				if (heartbeat) clearInterval(heartbeat);
			};
			// The server is stopping: finish the response, so the connection
			// stops holding the graceful close open.
			const end = () => {
				if (closed) return;
				stop();
				try {
					controller.close();
				} catch {
					// The reader already went away; nothing left to finish.
				}
			};
			channels().add(end);
			// Enqueue is the ONLY place the socket can reject us (the reader
			// died) — any failure routes through stop() so the listener and
			// the heartbeat never outlive the connection.
			const frame = (chunk: string) => {
				if (closed) return;
				try {
					controller.enqueue(encoder.encode(chunk));
				} catch {
					stop();
				}
			};

			// Attach FIRST, synchronously: no event can fall between
			// construction and subscription (single-threaded — the same
			// attach-then-replay law as ui-stream's subscribe()).
			unsubscribe = subscribe((event: ServerEvent) => {
				const { type, ...payload } = event;
				frame(`event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`);
			});
			heartbeat = setInterval(() => frame(": ping\n\n"), 25_000);
			// A first byte at once: the response's headers go out with the
			// first chunk, and EventSource reports the connection open only
			// then. Without it a window learnt it was connected at the first
			// event or ping (up to 25 s), and a channel a stopping server
			// ended before any byte arrived as "open, then gone", firing every
			// consumer's resync into the restart gap.
			frame(": connected\n\n");

			teardown = stop;
		},
		cancel() {
			// The view went away: drop the listener + timer. The bus keeps
			// serving every other window untouched.
			teardown?.();
		},
	});
	return new Response(stream, {
		headers: {
			"Content-Type": "text/event-stream",
			"Cache-Control": "no-cache, no-transform",
			"X-Accel-Buffering": "no",
			// A channel that ended takes its connection with it: left idle
			// for keep-alive, it would hold a stopping server's close for
			// the keep-alive timeout. A reconnect opens a fresh one anyway.
			Connection: "close",
		},
	});
}

/** End every open channel. Returns how many were open. */
export function closeEventStreams(): number {
	const open = [...channels()];
	for (const end of open) end();
	return open.length;
}

/** Install once per process (instrumentation.ts, server runtime only): on
 *  SIGTERM or SIGINT, end the channels. Exiting stays Next's: its own
 *  handlers run alongside this one and exit when the server has closed. */
export function closeEventStreamsOnShutdown(): void {
	const g = globalThis as typeof globalThis & LhChannelsGlobal;
	if (g.__lhEventChannelsShutdownHook) return;
	g.__lhEventChannelsShutdownHook = true;
	for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => void closeEventStreams());
}
