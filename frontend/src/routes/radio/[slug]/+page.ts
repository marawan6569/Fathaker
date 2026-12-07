import { error } from "@sveltejs/kit";
import type { EntryGenerator, PageLoad } from "./$types";

// The private build passes only public station identities to prerendering.
declare const __STATIONS__: { slug: string; name: string }[];
const stations = __STATIONS__;
export const entries: EntryGenerator = () =>
  stations.map(({ slug }) => ({ slug }));
export const load: PageLoad = ({ params }) => {
  const station = stations.find((s) => s.slug === params.slug);
  if (!station) error(404, "الإذاعة غير موجودة");
  return station;
};
