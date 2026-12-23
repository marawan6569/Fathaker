import { error } from "@sveltejs/kit";
import type { EntryGenerator, PageLoad } from "./$types";

// The private build passes only public station identities to prerendering.
declare const __STATIONS__: { id?: number; slug: string; name: string }[];
declare const __FATHAKER_CONTENT_SCHEMA__: string;
const stations = __STATIONS__;
export const entries: EntryGenerator = () =>
  stations.map(({ slug }) => ({ slug }));
export const load: PageLoad = ({ params }) => {
  const station = stations.find((s) => s.slug === params.slug);
  if (station) return { id: 0, ...station };
  // A station added after this build. The page finds it in the live catalog.
  if (__FATHAKER_CONTENT_SCHEMA__ === "v2") return { id: 0, name: "", slug: params.slug };
  error(404, "الإذاعة غير موجودة");
};
