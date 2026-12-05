import { getCascadeOptions, listImages } from "@/app/actions/admin/hotspots";
import HotspotEditor from "./_components/HotspotEditor";

export const dynamic = "force-dynamic";

export default async function AdminHotspotPage() {
  const [images, options] = await Promise.all([listImages(), getCascadeOptions()]);

  return <HotspotEditor initialImages={images} initialOptions={options} />;
}
