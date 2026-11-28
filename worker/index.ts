// OnDeck Worker: serves /api/* (static page is served by Cloudflare assets).
// Placeholder for now; the ESPN provider and /api/events come next.

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return Response.json({
        ok: true,
        time: new Date().toISOString(),
        kv: typeof env.LAST_GOOD !== "undefined",
      });
    }

    return Response.json({ error: "Not found" }, { status: 404 });
  },
} satisfies ExportedHandler<Env>;
