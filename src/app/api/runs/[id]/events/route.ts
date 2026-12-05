import { ensureBooted } from "@/lib/boot";
import { runSnapshot } from "@/lib/pipeline/repo";
import { bus } from "@/lib/pipeline/runner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Server-Sent Events: pushes a fresh run snapshot whenever any node changes. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  ensureBooted();
  const { id } = await ctx.params;
  const enc = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream({
    start(controller) {
      let timer: ReturnType<typeof setTimeout> | null = null;
      let closed = false;
      const send = () => {
        timer = null;
        if (closed) return;
        try {
          const snap = runSnapshot(id);
          controller.enqueue(enc.encode(`event: snapshot\ndata: ${JSON.stringify(snap)}\n\n`));
        } catch {
          /* ignore */
        }
      };
      const onChange = () => {
        if (!timer) timer = setTimeout(send, 120);
      };
      bus.on(`run:${id}`, onChange);
      const ping = setInterval(() => {
        try {
          controller.enqueue(enc.encode(`: ping\n\n`));
        } catch {
          /* closed */
        }
      }, 15000);
      cleanup = () => {
        closed = true;
        clearInterval(ping);
        if (timer) clearTimeout(timer);
        bus.off(`run:${id}`, onChange);
      };
      req.signal.addEventListener("abort", () => {
        cleanup();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      });
      send();
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" },
  });
}
