import type { ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";

/** A JSON-RPC error answer from the agent. */
export class AcpError extends Error {
	constructor(message: string, readonly code: number | undefined) { super(message); }
}

type Handlers = {
	onNotification(method: string, params: unknown): void;
	/** The agent asks this client for something; the answer is its JSON-RPC result. */
	onRequest(method: string, params: unknown): unknown;
	/** A handler threw: the stream can no longer be trusted. */
	onError(error: unknown): void;
};

type Pending = { resolve(value: unknown): void; reject(error: Error): void };

/**
 * One end of the Agent Client Protocol over a child's stdio: newline-delimited
 * JSON-RPC in both directions. The agent answers our requests, sends
 * notifications as a turn progresses, and makes requests of its own.
 */
export class AcpConnection {
	private readonly pending = new Map<number, Pending>();
	private nextId = 1;
	private closed = false;

	constructor(private readonly child: ChildProcess, private readonly handlers: Handlers) {
		if (child.stdout) createInterface({ input: child.stdout }).on("line", (line) => this.receive(line));
		child.stdin?.on("error", () => { /* the process is gone; `close` reports it */ });
	}

	request<T = unknown>(method: string, params: unknown): Promise<T> {
		if (this.closed) return Promise.reject(new AcpError("the connection is closed", undefined));
		const id = this.nextId++;
		return new Promise<T>((resolve, reject) => {
			this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
			this.send({ jsonrpc: "2.0", id, method, params });
		});
	}

	/** No answer will come for anything still outstanding. */
	close(reason: string): void {
		if (this.closed) return;
		this.closed = true;
		for (const { reject } of this.pending.values()) reject(new AcpError(reason, undefined));
		this.pending.clear();
	}

	private send(message: unknown): void {
		if (this.child.stdin?.writable) this.child.stdin.write(`${JSON.stringify(message)}\n`);
	}

	private receive(line: string): void {
		if (this.closed || !line.trim()) return;
		let message: { id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: { message?: unknown; code?: unknown } };
		// Anything that is not a JSON-RPC frame is a stray log line.
		try { message = JSON.parse(line) as typeof message; } catch { return; }
		if (message === null || typeof message !== "object") return;
		try {
			if (typeof message.method === "string") {
				if (message.id === undefined || message.id === null) { this.handlers.onNotification(message.method, message.params); return; }
				const id = message.id;
				Promise.resolve()
					.then(() => this.handlers.onRequest(message.method as string, message.params))
					.then(
						(result) => this.send({ jsonrpc: "2.0", id, result }),
						(error: unknown) => this.send({ jsonrpc: "2.0", id, error: { code: -32601, message: error instanceof Error ? error.message : "request failed" } }),
					);
				return;
			}
			if (typeof message.id !== "number") return;
			const waiting = this.pending.get(message.id);
			if (!waiting) return;
			this.pending.delete(message.id);
			if (message.error) waiting.reject(new AcpError(typeof message.error.message === "string" ? message.error.message : "the agent reported an error", typeof message.error.code === "number" ? message.error.code : undefined));
			else waiting.resolve(message.result);
		} catch (error) {
			this.handlers.onError(error);
		}
	}
}
