import type { APIRoute } from "astro";
import { llmsFor } from "@/lib/source";

export const GET: APIRoute = async () =>
  new Response(await llmsFor().full(), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
