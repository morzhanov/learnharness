import type { Api, AssistantMessage, AssistantMessageEventStream, Model, ToolCall } from "@earendil-works/pi-ai";

export type TurnUsage = { input: number; output: number; cacheRead: number; cacheWrite: number };

function createOutput(model: Model<Api>): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "pending",
		timestamp: Date.now(),
	};
}

/** One assistant message being written to pi: text as it arrives, then either
 *  tool calls or the end of the reply. */
export class AssistantTurn {
	private readonly output: AssistantMessage;
	private started = false;
	/** The text block still receiving deltas, and its index. */
	private open: { block: { type: "text"; text: string }; contentIndex: number } | undefined;
	finished = false;

	constructor(private readonly stream: AssistantMessageEventStream, model: Model<Api>) {
		this.output = createOutput(model);
	}

	getMessage(): AssistantMessage { return this.output; }

	textDelta(delta: string): void {
		if (this.finished || !delta) return;
		this.start();
		if (!this.open) {
			const contentIndex = this.output.content.length;
			const block = { type: "text" as const, text: "" };
			this.output.content.push(block);
			this.open = { block, contentIndex };
			this.stream.push({ type: "text_start", contentIndex, partial: this.output });
		}
		this.open.block.text += delta;
		this.stream.push({ type: "text_delta", contentIndex: this.open.contentIndex, delta, partial: this.output });
	}

	endText(): void {
		if (this.finished || !this.open) return;
		const { block, contentIndex } = this.open;
		this.open = undefined;
		this.stream.push({ type: "text_end", contentIndex, content: block.text, partial: this.output });
	}

	/** A whole block at once, for a CLI that reports finished messages. */
	text(text: string): void {
		this.endText();
		this.textDelta(text);
		this.endText();
	}

	admit(calls: ToolCall[]): void {
		if (this.finished) return;
		this.start();
		this.endText();
		for (const call of calls) {
			const contentIndex = this.output.content.length;
			this.output.content.push(call);
			this.stream.push({ type: "toolcall_start", contentIndex, partial: this.output });
			this.stream.push({ type: "toolcall_end", contentIndex, toolCall: call, partial: this.output });
		}
		this.finish("toolUse");
	}

	complete(usage: TurnUsage, reason: "stop" | "length" = "stop"): void {
		if (this.finished) return;
		this.start();
		this.endText();
		Object.assign(this.output.usage, usage);
		this.output.usage.totalTokens = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
		this.finish(reason);
	}

	fail(message: string, reason: "aborted" | "error"): void {
		if (this.finished) return;
		this.finished = true;
		this.output.stopReason = reason;
		this.output.errorMessage = message;
		this.stream.push({ type: "error", reason, error: this.output });
		this.stream.end();
	}

	private start(): void {
		if (this.started) return;
		this.started = true;
		this.stream.push({ type: "start", partial: this.output });
	}

	private finish(reason: "stop" | "length" | "toolUse"): void {
		this.finished = true;
		this.output.stopReason = reason;
		this.stream.push({ type: "done", reason, message: this.output });
		this.stream.end();
	}
}
