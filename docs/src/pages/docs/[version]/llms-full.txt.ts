import type { APIRoute, GetStaticPaths, InferGetStaticPropsType } from "astro";
import { llmsFor } from "@/lib/source";
import { versions } from "@/lib/versions";

export const getStaticPaths = (() =>
  versions.map((version) => ({
    params: { version: version.id },
    props: { version },
  }))) satisfies GetStaticPaths;

export const GET: APIRoute<InferGetStaticPropsType<typeof getStaticPaths>> = async ({ props: { version } }) =>
  new Response(await llmsFor(version).full(), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
