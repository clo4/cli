import type { APIRoute } from "astro";
import { llmsFor } from "@/lib/source";

export const GET: APIRoute = () =>
  new Response(llmsFor().index(), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
