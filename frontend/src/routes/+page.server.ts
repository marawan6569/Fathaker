import type { PageServerLoad } from "./$types";
export const load: PageServerLoad = () => {
  const stations: { name: string; slug: string }[] = JSON.parse(process.env.FATHAKER_STATION_ENTRIES || "[]");
  return { featured: stations.slice(0, 3) };
};
