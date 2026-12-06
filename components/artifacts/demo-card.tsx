"use client";

import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { DownloadIcon } from "lucide-react";
import { Toggle } from "@/components/settings/controls";
import { InvertDiscIcon } from "@/components/artifacts/invert-disc";
import { ChatActionsContext } from "@/components/chat";
import { downloadFile, slugFilename } from "@/components/artifacts/download";
import { SavePictureButton, SendPictureButton } from "@/components/artifacts/save-picture";
import { DispatchCard } from "@/components/artifacts/dispatch-card";
import type { ArtifactPartProps, DemoResult } from "@/src/core";

/**
 * Demo artifact card (W6): while the part is input-available, a job activity
 * card (the chat view's jobs feed — the job-card idiom); when output-available, the demo
 * runs in a SANDBOXED iframe (sandbox="allow-scripts", no allow-same-origin →
 * no access to app storage/cookies/DOM).
 *
 * The bridge script (contracts.ts "Demo iframe bridge") is auto-injected into
 * every demo by buildDemoSrcDoc — never the model's job: ResizeObserver →
 * postMessage {type:"demo-resize",height} (parent sizes the iframe) and
 * window.onerror → {type:"demo-error",message} (error chip on the card, with
 * a "Send to teacher" button that feeds the error back into the lesson — the
 * fix loop).
 *
 * Bridge message handling is a pure function (reduceDemoBridgeState) so
 * tests cover it without a DOM.
 */

// ─── bridge injection + message handling (pure, testable) ───────────────────

/**
 * The demo's picture of itself (Noema fork, 2026-12-06), part of the bridge:
 * the parent asks {type:"demo-snapshot-request",id}; the demo answers
 * {type:"demo-snapshot",id,png} with a PNG data URL of its page as it stands
 * (slider positions, typed values, what its canvases show) at twice its size,
 * or {…,error}. The sandbox keeps the parent out of the demo's page, so only
 * the demo can draw it: a copy of the page, with each canvas swapped for an
 * image of what it shows and each control's live state written into its
 * attributes, drawn as an SVG foreignObject onto a canvas. Chromium allows
 * that in the sandbox; Safari refuses it (the error says so).
 */
export const DEMO_SNAPSHOT_SOURCE = `var snap=function(){return new Promise(function(done,fail){
var root=document.documentElement,body=document.body;
var w=Math.ceil(Math.max(root.scrollWidth,root.clientWidth));
var h=Math.ceil(Math.max(root.scrollHeight,body?body.scrollHeight:0,root.clientHeight));
var copy=root.cloneNode(true);
var fi=root.querySelectorAll("input,textarea,select"),ti=copy.querySelectorAll("input,textarea,select");
for(var j=0;j<fi.length&&j<ti.length;j++){var a=fi[j],b=ti[j];
if(a.type==="checkbox"||a.type==="radio"){if(a.checked)b.setAttribute("checked","");else b.removeAttribute("checked")}
else if(a.tagName==="TEXTAREA"){b.textContent=a.value}
else if(a.tagName==="SELECT"){for(var k=0;k<a.options.length&&k<b.options.length;k++){if(a.options[k].selected)b.options[k].setAttribute("selected","");else b.options[k].removeAttribute("selected")}}
else if(a.type!=="file"&&a.type!=="password"){b.setAttribute("value",a.value)}}
var keep=["display","box-sizing","width","height","margin","padding","border","border-radius","background","vertical-align","position","left","top","right","bottom","transform","float"];
var fc=root.querySelectorAll("canvas"),tc=copy.querySelectorAll("canvas");
for(var i=0;i<fc.length&&i<tc.length;i++){var c=fc[i],im=document.createElement("img"),cs=getComputedStyle(c);
try{im.src=c.toDataURL("image/png")}catch(e){}
im.setAttribute("style",keep.map(function(p){return p+":"+cs.getPropertyValue(p)}).join(";"));
tc[i].parentNode.replaceChild(im,tc[i])}
var sc=copy.querySelectorAll("script");for(var n=0;n<sc.length;n++)sc[n].parentNode.removeChild(sc[n]);
var svg='<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'" height="'+h+'"><foreignObject x="0" y="0" width="100%" height="100%">'+new XMLSerializer().serializeToString(copy)+'</foreignObject></svg>';
var scale=Math.min(2,8192/Math.max(w,h,1));
var pic=new Image();
pic.onload=function(){try{var cv=document.createElement("canvas");cv.width=Math.max(1,Math.round(w*scale));cv.height=Math.max(1,Math.round(h*scale));
var x=cv.getContext("2d");x.fillStyle="#fff";x.fillRect(0,0,cv.width,cv.height);x.drawImage(pic,0,0,cv.width,cv.height);done(cv.toDataURL("image/png"))}catch(e){fail(e)}};
pic.onerror=function(){fail(new Error("the page could not be drawn"))};
pic.src="data:image/svg+xml;charset=utf-8,"+encodeURIComponent(svg)})};
window.addEventListener("message",function(e){var d=e.data;if(e.source!==parent||!d||d.type!=="demo-snapshot-request")return;
snap().then(function(png){send({type:"demo-snapshot",id:d.id,png:png})},function(err){send({type:"demo-snapshot",id:d.id,error:String(err&&err.message||err)})})});`;

/** The longest PNG data URL a demo's answer may carry (a 2x page is a few MB). */
const MAX_SNAPSHOT_CHARS = 64 * 1024 * 1024;

/** A demo's answer to a snapshot request, checked; null for any other message.
 *  Pure. */
export function readDemoSnapshot(data: unknown): { id: string; png?: string; error?: string } | null {
	if (typeof data !== "object" || data === null) return null;
	const message = data as { type?: unknown; id?: unknown; png?: unknown; error?: unknown };
	if (message.type !== "demo-snapshot" || typeof message.id !== "string") return null;
	if (typeof message.png === "string" && message.png.startsWith("data:image/png;base64,") && message.png.length <= MAX_SNAPSHOT_CHARS) {
		return { id: message.id, png: message.png };
	}
	return { id: message.id, error: typeof message.error === "string" && message.error ? message.error : "no picture came back" };
}

/** The PNG inside a data URL. */
export function pngFromDataUrl(url: string): Blob {
	const binary = atob(url.slice(url.indexOf(",") + 1));
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return new Blob([bytes], { type: "image/png" });
}

export const DEMO_BRIDGE_SCRIPT = `<script>(function(){
var send=function(m){try{parent.postMessage(m,"*")}catch(e){}};
var post=function(){
var b=document.body;
if(!b){send({type:"demo-resize",height:document.documentElement.scrollHeight});return}
var h=Math.max(b.scrollHeight,b.getBoundingClientRect().height);
var cs=getComputedStyle(b);
h+=(parseFloat(cs.marginTop)||0)+(parseFloat(cs.marginBottom)||0);
send({type:"demo-resize",height:Math.ceil(h)})
};
if(typeof ResizeObserver!=="undefined"){new ResizeObserver(post).observe(document.documentElement)}
window.addEventListener("resize",post);
window.addEventListener("load",post);
window.addEventListener("error",function(e){send({type:"demo-error",message:e.message||String(e)})});
setTimeout(post,50);
setTimeout(post,400);
${DEMO_SNAPSHOT_SOURCE}
})();</script>`;

/** Inject the bridge before </body> (or at the end of a body-less document). */
export function buildDemoSrcDoc(html: string): string {
	if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, `${DEMO_BRIDGE_SCRIPT}</body>`);
	return `${html}${DEMO_BRIDGE_SCRIPT}`;
}

export interface DemoBridgeState {
	height: number | null;
	error: string | null;
}

export const INITIAL_DEMO_BRIDGE_STATE: DemoBridgeState = { height: null, error: null };

const MIN_HEIGHT = 80;
const MAX_HEIGHT = 2400;

/** Pure reducer over incoming postMessage data (contracts.ts DemoBridgeMessage). */
export function reduceDemoBridgeState(state: DemoBridgeState, data: unknown): DemoBridgeState {
	if (typeof data !== "object" || data === null) return state;
	const message = data as { type?: unknown; height?: unknown; message?: unknown };
	if (message.type === "demo-resize") {
		if (typeof message.height !== "number" || !Number.isFinite(message.height) || message.height <= 0) return state;
		const height = Math.min(Math.max(Math.round(message.height), MIN_HEIGHT), MAX_HEIGHT);
		return height === state.height ? state : { ...state, height };
	}
	if (message.type === "demo-error") {
		const text = typeof message.message === "string" && message.message.trim() ? message.message : "unknown error";
		return text === state.error ? state : { ...state, error: text };
	}
	return state;
}

// ─── the demo card ──────────────────────────────────────────────────────────

/** The demo tool-call box: the part's output is the dispatch ack — the box
 * is the DispatchCard (live status via the chat view's jobs feed). The demo
 * itself renders from the steer message via DemoOutputCard. */
export function DemoCard({ part }: ArtifactPartProps) {
	if (part.state !== "output-available") return null;
	return <DispatchCard toolCallId={part.toolCallId} kind="demo" />;
}

/** The demo artifact — exported: the steer card renders the delivered
 *  result. `messageId` + `initialInverted` carry the PERSISTED invert
 *  switch (details.ui.inverted via the artifact-ui route, owner 2026-10-07). */
export function DemoOutputCard({
	output,
	messageId,
	initialInverted = false,
}: {
	output: unknown;
	messageId?: string;
	initialInverted?: boolean;
}) {
	const result = output as DemoResult | undefined;
	if (!result || typeof result.html !== "string" || typeof result.title !== "string") {
		return (
			<div className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">
				Demo completed, but the result could not be displayed.
			</div>
		);
	}
	const failed = result.html.length === 0;
	if (failed) {
		return (
			<div className="rounded-xl border bg-card p-4 text-card-foreground" data-testid="demo-card-failed">
				<div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
					Interactive demo
					<span className="rounded bg-error/15 px-1.5 py-0.5 text-error">failed</span>
				</div>
				<p className="mt-2 text-sm text-muted-foreground">{result.notes ?? "The demo could not be built."}</p>
			</div>
		);
	}
	return (
		<DemoFrame title={result.title} html={result.html} messageId={messageId} initialInverted={initialInverted} />
	);
}

function DemoFrame({
	title,
	html,
	messageId,
	initialInverted = false,
}: {
	title: string;
	html: string;
	messageId?: string;
	initialInverted?: boolean;
}) {
	const actions = useContext(ChatActionsContext);
	const iframeRef = useRef<HTMLIFrameElement | null>(null);
	const [state, setState] = useState<DemoBridgeState>(INITIAL_DEMO_BRIDGE_STATE);
	// Brightness inversion (owner, 2026-10-07): the switch state PERSISTS on
	// the steer record (details.ui.inverted) — seeded here, written through
	// the silent artifact-ui route on toggle. Without a chat page (tests,
	// previews) the toggle stays local-only. The filter rides the iframe
	// element, which carries the card's white backing, so one filter flips
	// page + content together while hue-rotate(180deg) undoes invert's hue
	// flip.
	const [inverted, setInverted] = useState(initialInverted);
	const toggleInverted = (next: boolean) => {
		setInverted(next);
		if (!actions?.chatId || !messageId) return;
		void fetch(`/api/chats/${actions.chatId}/artifact-ui`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ input: { messageId, inverted: next } }),
		}).catch(() => {});
	};
	const srcDoc = useMemo(() => buildDemoSrcDoc(html), [html]);
	// Snapshot requests waiting for the demo's answer, by request id.
	const snapshots = useRef(new Map<string, { resolve: (png: string) => void; reject: (error: Error) => void }>());

	useEffect(() => {
		const waiting = snapshots.current;
		const onMessage = (event: MessageEvent) => {
			// Only messages from THIS demo's iframe (the sandbox gives it an
			// opaque origin; the window reference still matches).
			if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
			const snapshot = readDemoSnapshot(event.data);
			if (snapshot) {
				const request = waiting.get(snapshot.id);
				waiting.delete(snapshot.id);
				if (snapshot.png) request?.resolve(snapshot.png);
				else request?.reject(new Error(`The demo could not take its picture: ${snapshot.error}`));
				return;
			}
			setState((prev) => reduceDemoBridgeState(prev, event.data));
		};
		window.addEventListener("message", onMessage);
		return () => {
			window.removeEventListener("message", onMessage);
			for (const request of waiting.values()) request.reject(new Error("The demo closed."));
			waiting.clear();
		};
	}, []);

	/** The demo as it stands, as a PNG (the button inverts it when the switch is on). */
	const picture = async (): Promise<Blob> => {
		const frame = iframeRef.current?.contentWindow;
		if (!frame) throw new Error("The demo is not on screen.");
		const id = Math.random().toString(36).slice(2);
		const png = await new Promise<string>((resolve, reject) => {
			const timer = setTimeout(() => {
				if (snapshots.current.delete(id)) reject(new Error("The demo did not answer (an older or broken demo?)."));
			}, 8000);
			snapshots.current.set(id, {
				resolve: (value) => { clearTimeout(timer); resolve(value); },
				reject: (error) => { clearTimeout(timer); reject(error); },
			});
			frame.postMessage({ type: "demo-snapshot-request", id }, "*");
		});
		return pngFromDataUrl(png);
	};

	return (
		<div className="rounded-xl border bg-card p-4 text-card-foreground" data-testid="demo-card">
			{/* Caption header (owner, 2026-10-07): kind label + title in the
			   label's size/tracking (title normal-case, foreground) — the
			   figure card's grammar plus a name. Switch + download far right. */}
			<div className="flex items-center justify-between gap-2">
				<div className="flex min-w-0 items-baseline gap-2">
					<span className="shrink-0 text-xs font-medium uppercase tracking-wide text-muted-foreground">
						interactive demo
					</span>
					<span className="truncate text-xs font-medium tracking-wide text-foreground">{title}</span>
				</div>
				<div className="flex shrink-0 items-center gap-1.5">
					<Toggle
						checked={inverted}
						onChange={toggleInverted}
						label="Invert demo brightness"
						title="Invert colors"
						discIcon={<InvertDiscIcon className="size-3" />}
					/>
					{/* The demo as it stands, as a PNG (owner, 2026-12-06). */}
					<SavePictureButton what={title} label="Save demo as PNG to Pictures" testId="demo-save-png" picture={picture} inverted={inverted} />
					<SendPictureButton what={title} testId="demo-send" picture={picture} inverted={inverted} />
					<button
						type="button"
						aria-label="Download demo as HTML"
						title="Download as HTML"
						onClick={() => downloadFile(`${slugFilename(title)}.html`, html, "text/html")}
						data-testid="demo-download"
						className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<DownloadIcon className="size-3.5" />
					</button>
				</div>
			</div>
			{state.error && (
				<DemoErrorChip
					title={title}
					message={state.error}
					onSend={actions ? () => actions.sendText(`The demo "${title}" threw an error: ${state.error}`) : undefined}
				/>
			)}
			<iframe
				ref={iframeRef}
				title={title}
				// allow-scripts ONLY — no allow-same-origin: the demo can run code
				// but never touch the app's storage, cookies, or DOM.
				sandbox="allow-scripts"
				srcDoc={srcDoc}
				// scrolling OFF (owner, 2026-10-07): the bridge auto-sizes the
				// iframe to its content, so an internal scrollbar can only appear
				// before the first resize lands — and a scrollable iframe TRAPS
				// the wheel (session scrolling stalls over the demo). With
				// scrolling disabled the wheel chains straight to the session.
				scrolling="no"
				className="mt-2 w-full rounded-lg border bg-white"
				// content-box: the bridge reports the CONTENT height — with the
				// preflight's border-box the 2px border would eat into it and clip
				// the bottom of the demo (smoke finding, 2026-10-07).
				style={{
					height: state.height ?? 360,
					boxSizing: "content-box",
					filter: inverted ? "invert(1) hue-rotate(180deg)" : undefined,
				}}
				data-testid="demo-iframe"
			/>
		</div>
	);
}

export function DemoErrorChip({
	title,
	message,
	onSend,
}: {
	title: string;
	message: string;
	onSend?: () => void;
}) {
	return (
		<div
			className="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-error/10 px-3 py-2 text-sm text-error"
			data-testid="demo-error-chip"
		>
			<span className="font-medium">This demo threw an error</span>
			<span className="min-w-0 flex-1 truncate font-mono text-xs" title={message}>
				{message}
			</span>
			{onSend && (
				<button
					type="button"
					onClick={onSend}
					className="rounded-md border border-error/40 px-2 py-1 text-xs font-medium hover:bg-error/15"
					data-testid="demo-error-send"
				>
					Send to teacher
				</button>
			)}
		</div>
	);
}
