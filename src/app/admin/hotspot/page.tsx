import { listImages } from "@/app/actions/admin/hotspots";
import HotspotEditor from "./_components/HotspotEditor";

export const dynamic = "force-dynamic";

export default async function AdminHotspotPage() {
  const images = await listImages();

  return <HotspotEditor initialImages={images} />;
}
