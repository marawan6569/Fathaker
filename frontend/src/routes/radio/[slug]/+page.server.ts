import { error } from "@sveltejs/kit";
import type { EntryGenerator, PageServerLoad } from "./$types";

// The private build passes only public station identities to prerendering.
const stations: { slug: string; name: string }[] = JSON.parse(
  process.env.FATHAKER_STATION_ENTRIES || "[]",
);
export const entries: EntryGenerator = () =>
  stations.map(({ slug }) => ({ slug }));
export const load: PageServerLoad = ({ params }) => {
  const station = stations.find((s) => s.slug === params.slug);
  if (!station) error(404, "الإذاعة غير موجودة");
  return station;
};
